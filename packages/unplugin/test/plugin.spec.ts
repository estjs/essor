// @vitest-environment node
import { afterEach, describe, expect, it } from 'vitest';
import essorBabelPlugin from 'babel-plugin-essor';
import { createCompileFilter, needsEssorTransform, normalizeModuleId } from '../src/filter';
import { unpluginFactory } from '../src/index';
import type { Options } from '../src/types';

const source = `
  import { createApp } from 'essor'
  function Card() { return <article>card</article> }
  function App() { return <Card /> }
  createApp(App, '#app')
`;

function plugin(options: Options = {}, framework = 'vite') {
  return unpluginFactory(options, { framework } as never) as any;
}

function transform(
  code = source,
  id = '/workspace/App.tsx',
  options: Options = {},
  framework = 'vite',
) {
  const current = process.env.NODE_ENV;
  delete process.env.NODE_ENV;
  try {
    return plugin(options, framework).transform(code, id) as any;
  } finally {
    if (current === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = current;
  }
}

describe('unplugin factory', () => {
  it('exposes the plugin lifecycle for a supported framework', () => {
    const result = plugin();

    expect(result.name).toBe('unplugin-essor');
    expect(result.resolveId('__virtual_essor_hmr_runtime__')).toBe(
      '\0__virtual_essor_hmr_runtime__',
    );
    expect(result.resolveId('unrelated')).toBeNull();
    expect(result.load('\0__virtual_essor_hmr_runtime__')).toEqual(
      expect.objectContaining({
        code: expect.stringContaining('export function hmrAccept'),
      }),
    );
    expect(result.load('unrelated')).toBeNull();
  });

  it('transforms TSX and returns source-map metadata in client mode', () => {
    const result = transform(source, '/workspace/App.tsx', { hmr: false });

    expect(result.code).toContain('template');
    expect(result.code).not.toContain('__virtual_essor_hmr_runtime__');
    expect(result.map).toEqual(
      expect.objectContaining({
        sources: [expect.stringContaining('App.tsx')],
      }),
    );
    expect(result.meta).toEqual({ ssr: false });
  });

  it('enables development HMR and selects the hot API for each bundler', () => {
    const vite = transform(source, '/workspace/App.tsx', { hmr: true }, 'vite').code;
    const webpack = transform(source, '/workspace/App.tsx', { hmr: true }, 'webpack').code;
    const rollup = transform(source, '/workspace/App.tsx', { hmr: true }, 'rollup').code;

    expect(vite).toContain('if (import.meta.hot)');
    expect(vite).toContain('import.meta.hot.accept()');
    expect(vite).toContain('__$hmrAccept$__("vite", import.meta.hot');
    expect(webpack).toContain('if (import.meta.webpackHot)');
    expect(webpack).toContain('__$hmrAccept$__("webpack5", import.meta.webpackHot');
    expect(rollup).toContain('__$hmrAccept$__("rollup", import.meta.hot');
    expect(rollup).not.toContain('import.meta.webpackHot');
  });

  it('does not emit HMR in production or when explicitly disabled', () => {
    const previous = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    try {
      expect(
        plugin({ hmr: true }, 'vite').transform(source, '/workspace/App.tsx').code,
      ).not.toContain('__virtual_essor_hmr_runtime__');
    } finally {
      if (previous === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = previous;
    }

    expect(transform(source, '/workspace/App.tsx', { hmr: false }).code).not.toContain(
      '__virtual_essor_hmr_runtime__',
    );
  });

  it('uses Vite command state instead of NODE_ENV', () => {
    const vite = plugin({ hmr: true }, 'vite');
    vite.vite.configResolved({ command: 'serve' });
    expect(vite.transform(source, '/workspace/App.tsx').code).toContain('import.meta.hot');

    vite.vite.configResolved({ command: 'build' });
    expect(vite.transform(source, '/workspace/App.tsx').code).not.toContain(
      '__virtual_essor_hmr_runtime__',
    );
  });

  it('skips unsupported files, excluded directories, and configured exclusions', () => {
    const configured = plugin({
      include: '**/*.tsx',
      exclude: '**/ignored/**',
    });

    expect(configured.transform(source, '/workspace/App.css')).toBeUndefined();
    expect(configured.transform(source, '/workspace/node_modules/App.tsx')).toBeUndefined();
    expect(configured.transform(source, '/workspace/dist/App.tsx')).toBeUndefined();
    expect(configured.transform(source, '/workspace/ignored/App.tsx')).toBeUndefined();
    expect(configured.transform(source, '/workspace/App.ts')).toBeUndefined();
  });

  it('marks server transforms and maps legacy modes to server or hydrate', () => {
    const server = transform(source, '/workspace/App.tsx', { mode: 'server' });
    const ssg = transform(source, '/workspace/App.tsx', { mode: 'ssg' });
    const ssr = transform(source, '/workspace/App.tsx', { mode: 'ssr' });

    expect(server.meta).toEqual({ ssr: true });
    expect(server.code).not.toContain('__virtual_essor_hmr_runtime__');
    expect(ssg.meta).toEqual({ ssr: true });
    expect(ssr.meta).toEqual({ ssr: false });
  });

  it('forces SSR output when the transform hook receives ssr true', () => {
    const result = plugin({ hmr: true }).transform(source, '/workspace/App.tsx', { ssr: true });

    expect(result.meta).toEqual({ ssr: true });
    expect(result.code).not.toContain('__virtual_essor_hmr_runtime__');
  });

  it('uses Vite environment consumer when the host no longer passes ssr', () => {
    const current = process.env.NODE_ENV;
    delete process.env.NODE_ENV;
    try {
      const result = plugin({ hmr: true }).transform.call(
        { environment: { config: { consumer: 'server' } } },
        source,
        '/workspace/App.tsx',
      );

      expect(result.meta).toEqual({ ssr: true });
      expect(result.code).not.toContain('__virtual_essor_hmr_runtime__');
    } finally {
      if (current === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = current;
    }
  });

  it('deduplicates concurrent cache misses and stores the compiler output', async () => {
    let reads = 0;
    let writes = 0;
    const values = new Map<string, any>();
    const cache = {
      get: (key: string) => {
        reads++;
        return values.get(key);
      },
      set: (key: string, value: any) => {
        writes++;
        values.set(key, value);
      },
    };
    const cached = plugin({ hmr: false, cache });
    const [first, second] = await Promise.all([
      cached.transform(source, '/workspace/App.tsx'),
      cached.transform(source, '/workspace/App.tsx'),
    ]);

    expect(first).toEqual(second);
    expect(reads).toBe(1);
    expect(writes).toBe(1);

    const third = await cached.transform(source, '/workspace/App.tsx');
    expect(third).toEqual(first);
    expect(reads).toBe(2);
    expect(writes).toBe(1);
  });

  it('passes signalPrefix and compiler options through to Babel', () => {
    const result = transform(
      `function App() { const $state = 1; const _$state = 2; return <div>{$state}{_$state}</div> }`,
      '/workspace/Custom.tsx',
      { hmr: false, signalPrefix: '_' },
    );

    expect(result.code).toContain('function App');
    expect(result.code).toContain('_shallowSignal$(2)');
    expect(result.code).toContain('() => $state');
    expect(result.code).not.toContain('() => $state.value');
  });

  it('configures JSX preservation for Vite and Rolldown', () => {
    const vite = plugin({}, 'vite');
    expect(vite.vite.config.call({ meta: {} })).toEqual({
      esbuild: { jsx: 'preserve' },
    });
    expect(vite.vite.config.call({ meta: { rolldownVersion: '1' } })).toEqual({
      oxc: { jsx: 'preserve' },
    });

    const rolldown = plugin({}, 'rolldown');
    const options: Record<string, unknown> = {};
    rolldown.rolldown.options(options);
    expect(options).toEqual({ transform: { jsx: 'preserve' } });
  });

  it('respects webpack/rspack production mode hooks and env-based bundler detection', () => {
    const wp = plugin({ hmr: true }, 'webpack');
    wp.webpack({ options: { mode: 'production' } });
    expect(wp.transform(source, '/workspace/App.tsx').code).not.toContain(
      '__virtual_essor_hmr_runtime__',
    );

    const rs = plugin({ hmr: true }, 'rspack');
    rs.rspack({ options: { mode: 'production' } });
    expect(rs.transform(source, '/workspace/App.tsx').code).not.toContain(
      '__virtual_essor_hmr_runtime__',
    );

    const saved = {
      NODE_ENV: process.env.NODE_ENV,
      VITE: process.env.VITE,
      VITEST: process.env.VITEST,
      WEBPACK_VERSION: process.env.WEBPACK_VERSION,
      RSPACK: process.env.RSPACK,
    };
    try {
      delete process.env.NODE_ENV;
      delete process.env.VITE;
      delete process.env.VITEST;
      delete process.env.WEBPACK_VERSION;
      delete process.env.RSPACK;

      const standard = unpluginFactory({ hmr: true }, {} as never) as any;
      expect(standard.transform(source, '/workspace/App.tsx').code).toContain(
        '__$hmrAccept$__("standard"',
      );

      process.env.WEBPACK_VERSION = '5';
      const envWp = unpluginFactory({ hmr: true }, {} as never) as any;
      expect(envWp.transform(source, '/workspace/App.tsx').code).toContain(
        '__$hmrAccept$__("webpack5"',
      );

      delete process.env.WEBPACK_VERSION;
      process.env.RSPACK = '1';
      const envRs = unpluginFactory({ hmr: true }, {} as never) as any;
      expect(envRs.transform(source, '/workspace/App.tsx').code).toContain(
        '__$hmrAccept$__("rspack"',
      );
    } finally {
      for (const [k, v] of Object.entries(saved)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  });
});

describe('unplugin compiler filter', () => {
  it('normalizes absolute and query-bearing ids to stable POSIX paths', () => {
    expect(normalizeModuleId('/workspace/src/App.tsx?vue&type=script', '/workspace')).toBe(
      'src/App.tsx',
    );
    expect(normalizeModuleId('C:\\workspace\\src\\App.tsx', 'C:\\workspace')).toBe('src/App.tsx');
  });

  it('skips dependencies unless compileDeps opts them in via string or RegExp', () => {
    const filter = createCompileFilter({ root: '/workspace' });
    expect(filter('/workspace/node_modules/pkg/App.tsx')).toBeUndefined();
    const opted = createCompileFilter({ root: '/workspace', compileDeps: ['pkg', /^@ui\//] });
    expect(opted('/workspace/node_modules/pkg/App.tsx')).toEqual({
      id: 'node_modules/pkg/App.tsx',
      dependency: true,
    });
    expect(opted('/workspace/node_modules/@ui/btn/index.tsx')).toEqual({
      id: 'node_modules/@ui/btn/index.tsx',
      dependency: true,
    });
  });

  it('matches root-relative glob and RegExp filters without requiring a Vite runtime', () => {
    const filter = createCompileFilter({
      root: '/workspace',
      include: 'src/**/*.tsx',
      exclude: 'src/ignored/**',
    });
    expect(filter('/workspace/src/App.tsx')).toEqual({ id: 'src/App.tsx', dependency: false });
    expect(filter('/workspace/src/ignored/App.tsx')).toBeUndefined();
    expect(filter('/workspace/test/App.tsx')).toBeUndefined();

    const regexFilter = createCompileFilter({
      root: '/workspace',
      include: /src\/.*\.tsx$/g,
    });
    expect(regexFilter('/workspace/src/A.tsx')).toEqual({ id: 'src/A.tsx', dependency: false });
    expect(regexFilter('/workspace/src/B.tsx')).toEqual({ id: 'src/B.tsx', dependency: false });
  });

  it('detects JSX and signal source without parsing unrelated files', () => {
    expect(needsEssorTransform('const $count = 1')).toBe(true);
    expect(needsEssorTransform('const value = 1')).toBe(false);
    expect(needsEssorTransform('const value = <div />')).toBe(true);
    expect(needsEssorTransform('const re = /^foo$/')).toBe(false);
    expect(needsEssorTransform('const price = "$10"')).toBe(false);
  });
});

describe('unplugin persistent compiler cache', () => {
  const originalVersion = essorBabelPlugin.version;

  afterEach(() => {
    essorBabelPlugin.version = originalVersion;
  });

  it('uses a new cache key when the Babel compiler version changes', async () => {
    const values = new Map<string, unknown>();
    const keys: string[] = [];
    const cache = {
      get(key: string) {
        keys.push(key);
        return values.get(key) as never;
      },
      set(key: string, value: unknown) {
        values.set(key, value);
      },
    };
    const cachedPlugin = unpluginFactory({ hmr: false, cache }, {
      framework: 'rollup',
    } as never) as any;
    const code = 'export const App = () => <main>cache</main>;';

    essorBabelPlugin.version = 'compiler-v1';
    await cachedPlugin.transform(code, '/workspace/src/App.tsx');
    essorBabelPlugin.version = 'compiler-v2';
    await cachedPlugin.transform(code, '/workspace/src/App.tsx');

    expect(keys).toHaveLength(2);
    expect(keys[0]).not.toBe(keys[1]);
    expect(values.size).toBe(2);
  });
});
