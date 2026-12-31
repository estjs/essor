import { createReadStream, existsSync, readFileSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { createServer } from 'node:http';

const __dirname = dirname(fileURLToPath(import.meta.url));
const isProduction = process.env.NODE_ENV === 'production';
const distDir = process.env.DIST_DIR || 'dist';
const clientDir = resolve(__dirname, distDir, 'client');
const serverEntry = resolve(__dirname, distDir, 'server/entry-server.js');

function getPortArg() {
  const rawArg = process.argv.find((arg) => arg.startsWith('--port='));
  if (rawArg) {
    const value = Number(rawArg.split('=')[1]);
    if (!Number.isNaN(value)) return value;
  }

  const index = process.argv.findIndex((arg) => arg === '--port' || arg === '-p');
  if (index >= 0) {
    const value = Number(process.argv[index + 1]);
    if (!Number.isNaN(value)) return value;
  }

  return null;
}

const port = getPortArg() || Number(process.env.PORT) || 3021;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.map': 'application/json; charset=utf-8',
};

function send(res, status, type, body) {
  res.writeHead(status, { 'Content-Type': type });
  res.end(body);
}

/**
 * Serialize page data for the client. `<` is escaped so user content can
 * never break out of the inline <script> block.
 */
function serializeData(data) {
  const json = JSON.stringify(data).replaceAll('<', '\\u003C');
  return `<script>window.__ASYNC_SSR_DATA__ = ${json};</script>`;
}

function renderDocument(template, html, data) {
  return template
    .replace('<!--ssr-outlet-->', html)
    .replace('<!--ssr-data-->', serializeData(data));
}

// --- Vite (development only) -------------------------------------------------

let vite;
if (!isProduction) {
  const { createServer: createViteServer } = await import('vite');
  vite = await createViteServer({
    // Dedicated HMR websocket port: the default (24678) is taken by the
    // todo-server example when both dev servers run side by side (e2e).
    // Keep the websocket ON under E2E too — `hmr: false` still injects the
    // Vite client, which then fails to connect and floods console.error.
    server: { middlewareMode: true, hmr: { port: 24680 } },
    appType: 'custom',
  });
}

// --- Static file serving (production only) -----------------------------------

function tryServeStatic(req, res) {
  const urlPath = decodeURIComponent((req.url || '/').split('?')[0]);
  if (urlPath === '/' || urlPath.endsWith('/')) return false;

  const filePath = join(clientDir, urlPath);
  // Guard against path traversal outside the client output dir.
  const relativePath = relative(clientDir, filePath);
  if (isAbsolute(relativePath) || relativePath === '..' || relativePath.startsWith(`..${sep}`)) {
    return false;
  }
  if (!existsSync(filePath) || !statSync(filePath).isFile()) return false;

  const type = MIME[extname(filePath)] || 'application/octet-stream';
  res.writeHead(200, { 'Content-Type': type });
  createReadStream(filePath).pipe(res);
  return true;
}

function waitForDrain(res, signal) {
  if (signal.aborted || res.destroyed || res.writableEnded) return Promise.resolve(false);
  return new Promise((resolve, reject) => {
    const cleanup = () => {
      res.off('drain', onDrain);
      res.off('close', onClose);
      res.off('error', onError);
      signal.removeEventListener('abort', onAbort);
    };
    const finish = (value, error) => {
      cleanup();
      if (error) reject(error);
      else resolve(value);
    };
    const onDrain = () => finish(true);
    const onClose = () => finish(false);
    const onError = (error) => finish(false, error);
    const onAbort = () => finish(false);
    res.once('drain', onDrain);
    res.once('close', onClose);
    res.once('error', onError);
    signal.addEventListener('abort', onAbort, { once: true });
    if (signal.aborted || res.destroyed || res.writableEnded) onAbort();
  });
}

// --- Async SSR request handler -------------------------------------------------

async function handleRequest(req, res) {
  try {
    const url = req.url || '/';
    let template;
    let render;
    let renderStream;

    if (!isProduction) {
      // Dev: read the raw template, let Vite transform it (HMR client, etc.),
      // then compile the server entry on the fly.
      template = readFileSync(resolve(__dirname, 'index.html'), 'utf-8');
      template = await vite.transformIndexHtml(url, template);
      ({ render, renderStream } = await vite.ssrLoadModule('/src/entry-server.tsx'));
    } else {
      template = readFileSync(resolve(clientDir, 'index.html'), 'utf-8');
      ({ render, renderStream } = await import(serverEntry));
    }

    if (new URL(url, 'http://essor.local').pathname === '/stream') {
      const controller = new AbortController();
      const abort = () => {
        if (!res.writableEnded) controller.abort();
      };
      req.once('aborted', abort);
      res.once('close', abort);
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
        'Transfer-Encoding': 'chunked',
      });
      try {
        for await (const chunk of renderStream(controller.signal)) {
          if (!res.write(chunk) && !(await waitForDrain(res, controller.signal))) return;
        }
        res.end();
        console.log(`[SSR] streamed      ${url}`);
      } finally {
        req.off('aborted', abort);
        res.off('close', abort);
      }
      return;
    }

    // The whole tree is awaited before anything is sent — TTFB equals the
    // slowest data dependency. Errors reject BEFORE headers are written, so
    // the 500 status below stays fully controllable.
    const { html, data } = await render();
    const templateHtml = renderDocument(template, html, data);

    console.log(`[SSR] rendered      ${url}`);
    send(res, 200, 'text/html; charset=utf-8', templateHtml);
  } catch (error) {
    if (!isProduction && vite) vite.ssrFixStacktrace(error);
    console.error(`SSR error: ${error.stack || error.message}`);
    if (!res.headersSent && !res.writableEnded) {
      send(res, 500, 'text/plain; charset=utf-8', error.stack || error.message);
    } else if (!res.writableEnded) {
      res.end();
    }
  }
}

const server = createServer((req, res) => {
  if (!isProduction) {
    // Vite middleware serves /src, /@vite, /node_modules deps, then falls
    // through to our SSR handler for the document request.
    vite.middlewares(req, res, () => handleRequest(req, res));
    return;
  }

  if (tryServeStatic(req, res)) return;
  handleRequest(req, res);
});

server.listen(port, () => {
  console.log(`✨ Async SSR server running at http://localhost:${port}`);
  console.log(`📦 Mode: ${isProduction ? 'production' : 'development'}`);
});
