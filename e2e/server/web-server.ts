import { type Server, createServer } from 'node:http';
import process from 'node:process';
import { E2E_READY_PORT, getSelectedExamples } from './manifest';
import { startClientService } from './client-server';
import { startSsrService } from './ssr-server';
import { stopServices } from './process';

const selected = getSelectedExamples();
const children = [...(await startClientService(selected)), ...(await startSsrService(selected))];
let readyServer: Server | undefined;

function shutdown(code = 0): never {
  readyServer?.close();
  stopServices(children);
  process.exit(code);
}

process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));

readyServer = createServer((_request, response) => {
  response.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
  response.end('ready');
});

await new Promise<void>((resolve, reject) => {
  readyServer!.once('error', reject);
  readyServer!.listen(E2E_READY_PORT, '127.0.0.1', resolve);
});
process.stdout.write(`[e2e] ready on http://127.0.0.1:${E2E_READY_PORT}/ready\n`);
await new Promise(() => {});
