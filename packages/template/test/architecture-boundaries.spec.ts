// @vitest-environment node
import { resolve } from 'node:path';
import { build } from 'vite';
import { ESLint } from 'eslint';
import * as template from '../src/index';

async function bundleEntry(options: { entry: string; virtualCode?: string; external: string[] }) {
  const entryPath = options.virtualCode
    ? resolve(process.cwd(), 'packages/template', options.entry)
    : options.entry;
  const result = await build({
    configFile: false,
    logLevel: 'silent',
    plugins: options.virtualCode
      ? [
          {
            name: 'virtual-boundary-entry',
            resolveId(id) {
              if (id === entryPath) return entryPath;
            },
            load(id) {
              if (id === entryPath) return options.virtualCode;
            },
          },
        ]
      : [],
    build: {
      write: false,
      minify: false,
      lib: {
        entry: entryPath,
        formats: ['es'],
      },
      rolldownOptions: {
        external: options.external,
      },
    },
  });
  const output = Array.isArray(result) ? result[0] : result;
  if (!('output' in output)) throw new Error('Unexpected Vite build result');
  const chunk = output.output.find((item) => item.type === 'chunk');
  if (!chunk) throw new Error('Vite build returned no JS chunk');
  return chunk;
}

const eslint = new ESLint({ cwd: process.cwd(), cache: false });

async function restrictedImportMessages(source: string, filePath: string) {
  const [result] = await eslint.lintText(source, { filePath });
  return result.messages.filter((message) => message.ruleId === 'no-restricted-imports');
}

describe('template client/server dependency boundary', () => {
  it.each([
    ['package import', "import '@estjs/server';"],
    ['essor server entry', "import 'essor/server';"],
    ['template server entry', "import '@estjs/template/server';"],
    ['top-level relative server path', "import './server/render.js';"],
    ['nested relative server path', "import '../../server/src/render.js';"],
    ['Node built-in', "import 'node:async_hooks';"],
  ])(
    'rejects a %s from client source',
    async (_label, source) => {
      const messages = await restrictedImportMessages(
        source,
        'packages/template/src/components/BoundaryFixture.ts',
      );

      expect(messages).toHaveLength(1);
    },
    30_000,
  );

  it('allows client-to-client imports', async () => {
    const messages = await restrictedImportMessages(
      "import './render.js';",
      'packages/template/src/components/BoundaryFixture.ts',
    );

    expect(messages).toHaveLength(0);
  });

  it.each(['packages/template/src/server.ts', 'packages/template/src/server/render.ts'])(
    'does not apply the client restriction to %s',
    async (filePath) => {
      const messages = await restrictedImportMessages("import 'node:stream';", filePath);

      expect(messages).toHaveLength(0);
    },
  );

  it('rejects client DOM imports from future template server modules', async () => {
    const messages = await restrictedImportMessages(
      "import '../hydration.js';",
      'packages/template/src/server/render.ts',
    );

    expect(messages).toHaveLength(1);
  });

  it('allows shared and Node imports from template server modules', async () => {
    const messages = await restrictedImportMessages(
      "import '@estjs/shared'; import 'node:stream';",
      'packages/template/src/server/render.ts',
    );

    expect(messages).toHaveLength(0);
  });

  it('tree-shakes hydration out of a client-only public entry', async () => {
    const indexEntry = resolve(process.cwd(), 'packages/template/src/index.ts');
    const chunk = await bundleEntry({
      entry: 'client-entry.ts',
      virtualCode: `import { createApp } from ${JSON.stringify(indexEntry)}; export { createApp };`,
      external: ['@estjs/shared', '@estjs/signals'],
    });

    expect(
      chunk.moduleIds.some((input) => /(?:^|\/)src\/hydration\/(?!bridge\.ts$).+\.ts$/.test(input)),
    ).toBe(false);
    expect(chunk.code).not.toContain('beginHydration');
    expect(chunk.code).not.toContain('HYDRATION_RANGE_START_PREFIX');
    expect(chunk.code).not.toContain('Symbol.for');
  });

  it('keeps client DOM and hydration modules out of the server entry bundle', async () => {
    const chunk = await bundleEntry({
      entry: resolve(process.cwd(), 'packages/template/src/server/index.ts'),
      external: ['@estjs/shared', '@estjs/signals', 'csstype'],
    });

    expect(
      chunk.moduleIds.some((input) =>
        /(?:^|\/)src\/(?:app|dom|insert|component|hydration(?:\/.+)?)\.ts$/.test(input),
      ),
    ).toBe(false);
    expect(chunk.imports).not.toContain('node:async_hooks');
  });

  it('does not expose internal scope-management, hydration lifecycle, or teleport helpers publicly', () => {
    const exports = template as Record<string, unknown>;
    expect(exports.createScope).toBeUndefined();
    expect(exports.disposeScope).toBeUndefined();
    expect(exports.setActiveScopeProvider).toBeUndefined();
    expect(exports.setHydrationKeyProvider).toBeUndefined();
    expect(exports.createSSRApp).toBeUndefined();
    expect(exports.isHydrating).toBeUndefined();
    expect(exports.beginHydration).toBeUndefined();
    expect(exports.endHydration).toBeUndefined();
    expect(exports.consumeTeleportAnchor).toBeUndefined();
    expect(exports.consumeTeleportBlock).toBeUndefined();
  });
});
