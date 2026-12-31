// @vitest-environment node
import { readFile } from 'node:fs/promises';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { build as buildWithEsbuild } from 'esbuild';
import { createServer as createViteServer } from 'vite';
import webpack from 'webpack';
import { rollup } from 'rollup';
import unplugin from '../src/index';
import vitePlugin from '../src/vite';
import farmPlugin from '../src/farm';

const testDir = dirname(fileURLToPath(import.meta.url));
const fixture = resolve(testDir, 'fixtures/entry.tsx');

describe('bundler integrations', () => {
  it('transforms a real TSX entry through the public Rollup adapter', async () => {
    const bundle = await rollup({
      input: fixture,
      external: ['essor'],
      plugins: [unplugin.rollup({ hmr: false })],
    });

    try {
      const generated = await bundle.generate({ format: 'es' });
      const code = generated.output[0].code;

      expect(code).toContain('createApp');
      expect(code).toContain('template');
      expect(code).toContain('Welcome');
      expect(code).not.toContain('return <main>');
    } finally {
      await bundle.close();
    }
  });

  it('bundles a real TSX entry with component HMR through the public Rollup adapter', async () => {
    const bundle = await rollup({
      input: fixture,
      external: ['essor'],
      plugins: [unplugin.rollup({ hmr: true })],
    });

    try {
      const generated = await bundle.generate({ format: 'es' });
      const code = generated.output[0].code;

      expect(code).toContain('createHMRComponent');
      expect(code).toContain('hmrAccept');
      expect(code).toContain('Welcome');
      expect(code).not.toContain('return <main>');
    } finally {
      await bundle.close();
    }
  });

  it('bundles a real TSX entry through the public esbuild adapter', async () => {
    const result = await buildWithEsbuild({
      entryPoints: [fixture],
      bundle: true,
      write: false,
      format: 'esm',
      external: ['essor'],
      plugins: [unplugin.esbuild({ hmr: true })],
    });
    const code = result.outputFiles[0]?.text ?? '';

    expect(code).toContain('createApp');
    expect(code).toContain('template');
    expect(code).toContain('createHMRComponent');
    expect(code).toContain('__virtual_essor_hmr_runtime__');
    expect(code).toContain('Welcome');
    expect(code).not.toContain('return <main>');
  });

  it('transforms a real TSX entry through the Farm adapter executor', async () => {
    const source = await readFile(fixture, 'utf8');
    const adapter = farmPlugin({ hmr: false }) as any;
    const transformed = await adapter.transform.executor(
      {
        content: source,
        moduleType: 'tsx',
        resolvedPath: fixture,
        query: [],
      },
      {
        addWatchFile() {},
        emitFile() {},
        getWatchFiles() {
          return [];
        },
        error(error: Error) {
          throw error;
        },
        warn() {},
      },
    );

    expect(transformed.content).toContain('createApp');
    expect(transformed.content).toContain('template');
    expect(transformed.content).toContain('Welcome');
    expect(transformed.content).not.toContain('return <main>');
  });

  it('builds a real TSX entry through the Webpack 5 HMR adapter', async () => {
    const previousNodeEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = 'development';
    const outputPath = mkdtempSync(resolve(tmpdir(), 'essor-webpack-hmr-'));

    try {
      const compiler = webpack({
        mode: 'development',
        context: testDir,
        entry: fixture,
        devtool: false,
        experiments: { outputModule: true },
        module: { rules: [{ test: /\.tsx$/, type: 'javascript/esm' }] },
        output: {
          path: outputPath,
          filename: 'bundle.js',
          library: { type: 'module' },
        },
        externals: { essor: 'essor' },
        plugins: [new webpack.HotModuleReplacementPlugin(), unplugin.webpack({ hmr: true })],
      });

      try {
        await new Promise<void>((resolveBuild, rejectBuild) => {
          compiler.run((error, stats) => {
            if (error) return rejectBuild(error);
            if (stats?.hasErrors()) return rejectBuild(new Error(stats.toString({ errors: true })));
            resolveBuild();
          });
        });

        const code = await readFile(resolve(outputPath, 'bundle.js'), 'utf8');
        expect(code).toContain('createHMRComponent');
        expect(code).toContain('hmrAccept');
        expect(code).toContain('Welcome');
        expect(code).not.toContain('return <main>');
      } finally {
        await new Promise<void>((resolveClose) => compiler.close(() => resolveClose()));
      }
    } finally {
      rmSync(outputPath, { recursive: true, force: true });
      if (previousNodeEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = previousNodeEnv;
    }
  });

  it('serves and HMR-transforms a real TSX module through Vite', async () => {
    const server = await createViteServer({
      configFile: false,
      root: testDir,
      plugins: [vitePlugin({ hmr: true })],
      server: { middlewareMode: true },
      appType: 'custom',
    });

    try {
      const transformed = await server.transformRequest('/fixtures/entry.tsx');
      expect(transformed?.code).toContain('createHMRComponent');
      expect(transformed?.code).toContain('__virtual_essor_hmr_runtime__');
      expect(transformed?.code).toContain('Welcome');
      expect(transformed?.code).not.toContain('return <main>');
    } finally {
      await server.close();
    }
  });

  it('can transform the fixture directly while preserving its source identity', async () => {
    const source = await readFile(fixture, 'utf8');
    const plugin = unplugin.raw({ hmr: false }, { framework: 'rollup' }) as any;
    const result = await plugin.transform.call({}, source, fixture);

    expect(result.map.sources).toEqual([expect.stringContaining('entry.tsx')]);
    expect(result.meta).toEqual({ ssr: false });
  });
});
