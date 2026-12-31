// @vitest-environment node
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { transform } from 'esbuild';
import { rollup } from 'rollup';
import unplugin, { unpluginFactory } from '../src/index';
import type { Options } from '../src/types';

const fixtures = import.meta.glob('./fixtures/*.tsx');
const snapshotFixtures = Object.fromEntries(
  Object.entries(fixtures).filter(([path]) => !path.endsWith('/entry.tsx')),
);

const entryId = '/virtual/fixtures/basic.tsx';
const fixtureCode = `
  import { createApp } from 'essor'

  function Foo() {
    return <div>Foo</div>
  }

  function App() {
    return <Foo />
  }

  createApp(App, '#root')
`;

function transformFixture({
  nodeEnv,
  options,
  framework = 'rollup',
  command,
  code = fixtureCode,
  id = entryId,
}: {
  nodeEnv?: string;
  options?: Options;
  framework?: string;
  command?: 'build' | 'serve';
  code?: string;
  id?: string;
}) {
  const previousNodeEnv = process.env.NODE_ENV;
  if (nodeEnv === undefined) delete process.env.NODE_ENV;
  else process.env.NODE_ENV = nodeEnv;

  try {
    const plugin = unpluginFactory(options, { framework } as never) as any;
    if (framework === 'vite' && command) {
      plugin.vite?.configResolved?.({ command });
    }
    const result = plugin.transform?.call({}, code, id);
    if (!result) return '';
    return typeof result === 'string' ? result : result.code;
  } finally {
    if (previousNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previousNodeEnv;
  }
}

describe('unplugin hmr mode', () => {
  it('enables hmr by default in development and disables it in production or when false', () => {
    const dev = transformFixture({ nodeEnv: 'development' });
    expect(dev).toContain('__virtual_essor_hmr_runtime__');
    expect(dev).toContain('createHMRComponent');
    expect(dev).toContain('__hmrId');

    const prod = transformFixture({ nodeEnv: 'production' });
    expect(prod).not.toContain('__virtual_essor_hmr_runtime__');
    expect(prod).not.toContain('createHMRComponent');
    expect(prod).not.toContain('__hmrId');

    const disabled = transformFixture({ nodeEnv: 'development', options: { hmr: false } });
    expect(disabled).not.toContain('__virtual_essor_hmr_runtime__');
    expect(disabled).not.toContain('createHMRComponent');
    expect(disabled).not.toContain('__hmrId');
  });

  it('uses vite command to override NODE_ENV for serve and build', () => {
    const serve = transformFixture({ nodeEnv: 'production', framework: 'vite', command: 'serve' });
    expect(serve).toContain('__virtual_essor_hmr_runtime__');
    expect(serve).toContain('createHMRComponent');
    expect(serve).toContain('__hmrId');

    const build = transformFixture({
      nodeEnv: 'development',
      framework: 'vite',
      command: 'build',
      options: { hmr: true },
    });
    expect(build).not.toContain('__virtual_essor_hmr_runtime__');
    expect(build).not.toContain('createHMRComponent');
    expect(build).not.toContain('__hmrId');
  });
});

describe('hMR - Rollup Platform', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('should work with rollup', async () => {
    for (const path of Object.keys(snapshotFixtures)) {
      const entry = join(__dirname, path);
      const bundle = await rollup({
        input: entry,
        plugins: [
          unplugin.rollup({ hmr: true }),
          {
            name: 'esbuild-transform',
            async transform(code, id) {
              if (id.endsWith('.tsx') || id.endsWith('.ts')) {
                const result = await transform(code, { loader: 'tsx' });
                return result.code;
              }
            },
          },
        ],
        external: ['essor'],
      });

      const { output } = await bundle.generate({ format: 'es', exports: 'auto' });
      const code = output[0].code;
      expect(code).toContain('createHMRComponent');
      expect(code).toContain('hmrAccept');
      expect(code).toContain('__hmrId');
      expect(code).toContain('__signature');
    }
  });
});

const inlineId = join(__dirname, 'fixtures/inline-hot-global.tsx');

describe('hMR hot-global expression per bundler', () => {
  it.each([
    ['vite', 'import.meta.hot', 'import.meta.webpackHot'],
    ['rollup', 'import.meta.hot', 'import.meta.webpackHot'],
    ['esbuild', 'import.meta.hot', 'import.meta.webpackHot'],
  ])('%s uses %s', (framework, expected, forbidden) => {
    const code = transformFixture({
      nodeEnv: 'development',
      framework,
      command: framework === 'vite' ? 'serve' : undefined,
      options: { hmr: true },
      id: inlineId,
    });
    expect(code).toContain(expected);
    expect(code).not.toContain(forbidden);
  });

  it.each([
    ['rspack', 'rspack'],
    ['webpack', 'webpack5'],
  ])('%s uses import.meta.webpackHot', (framework, bundlerLabel) => {
    const code = transformFixture({
      nodeEnv: 'development',
      framework,
      options: { hmr: true },
      id: inlineId,
    });
    expect(code).toContain('if (import.meta.webpackHot)');
    expect(code).toContain(`__$hmrAccept$__("${bundlerLabel}", import.meta.webpackHot`);
    expect(code).not.toContain('if (import.meta.hot)');
  });
});
