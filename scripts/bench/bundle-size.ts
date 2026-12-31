import { access, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import { build } from 'vite';
import essorBabelPlugin from '../../packages/babel-plugin/src/index';

const requireFromCompiler = createRequire(
  path.resolve(import.meta.dirname, '../../packages/babel-plugin/package.json'),
);
const { transformSync } = requireFromCompiler('@babel/core') as typeof import('@babel/core');

const root = path.resolve(import.meta.dirname, '../..');
const packageEntry = path.join(root, 'packages/essor/dist/essor.js');
const signalsEntry = path.join(root, 'packages/signals/dist/signals.js');
const baselinePath = path.join(import.meta.dirname, 'bundle-size.json');
const requiredPackages = [
  'shared',
  'signals',
  'template',
  'essor',
  'babel-plugin',
  'unplugin',
] as const;

const fixtures = {
  'counter': `
    import { createApp } from 'essor';
    const App = () => {
      let $count = 0;
      return <button onClick={() => $count++}>{$count}</button>;
    };
    createApp(App, document.body);
  `,
  'todo': `
    import { createApp, shallowSignal } from 'essor';
    const items = shallowSignal(['write', 'test', 'ship']);
    const App = () => <ul>{items.value.map((item, index) => <li key={index}>{item}</li>)}</ul>;
    createApp(App, document.body);
  `,
  'signal-only': `
    import { createApp } from 'essor';
    const $count = 0;
    const App = () => <output>{$count}</output>;
    createApp(App, document.body);
  `,
} as const;

type FixtureName = keyof typeof fixtures;
type MeasureName = FixtureName | 'signals';
type Baseline = { gzipBytes?: Partial<Record<MeasureName, number>> };

async function assertBuildExists(): Promise<void> {
  const missing: string[] = [];
  for (const packageName of requiredPackages) {
    try {
      await access(path.join(root, 'packages', packageName, 'dist'));
    } catch {
      missing.push(packageName);
    }
  }
  if (missing.length > 0) {
    throw new Error(`Missing build output for: ${missing.join(', ')}. Run pnpm build first.`);
  }
}

async function bundleGzipBytes(options: {
  entry: string;
  virtualCode?: string;
  alias: Record<string, string>;
}): Promise<number> {
  const entryPath = options.virtualCode ? path.resolve(root, options.entry) : options.entry;
  const result = await build({
    configFile: false,
    logLevel: 'silent',
    root,
    resolve: { alias: options.alias },
    plugins: options.virtualCode
      ? [
          {
            name: 'virtual-bundle-size-entry',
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
      minify: true,
      target: 'es2022',
      rolldownOptions: {
        input: entryPath,
        preserveEntrySignatures: options.virtualCode ? false : 'strict',
        output: { format: 'es', comments: false },
      },
    },
  });
  const output = Array.isArray(result) ? result[0] : result;
  if (!('output' in output)) {
    throw new Error(`Bundler returned unexpected output for ${options.entry}`);
  }
  const chunk = output.output.find((item) => item.type === 'chunk');
  if (!chunk) throw new Error(`Bundler returned no output for ${options.entry}`);
  return gzipSync(Buffer.from(chunk.code, 'utf8'), { level: 9 }).byteLength;
}

function measureFixture(name: FixtureName, source: string): Promise<number> {
  const compiled = transformSync(source, {
    filename: `${name}.tsx`,
    configFile: false,
    babelrc: false,
    sourceMaps: false,
    plugins: [[essorBabelPlugin as any, { mode: 'client', hmr: false }]],
  });
  if (!compiled?.code) throw new Error(`Compiler returned no code for ${name}`);

  return bundleGzipBytes({
    entry: `${name}.js`,
    virtualCode: compiled.code,
    alias: { essor: packageEntry },
  });
}

function measureSignalsEntry(): Promise<number> {
  return bundleGzipBytes({
    entry: signalsEntry,
    alias: { '@estjs/shared': path.join(root, 'packages/shared/dist/shared.js') },
  });
}

async function measure(): Promise<Record<MeasureName, number>> {
  const sizes = {} as Record<MeasureName, number>;
  sizes.signals = await measureSignalsEntry();
  for (const [name, source] of Object.entries(fixtures)) {
    sizes[name as FixtureName] = await measureFixture(name as FixtureName, source);
  }
  return sizes;
}

async function main(): Promise<void> {
  await assertBuildExists();
  const sizes = await measure();
  if (process.argv.includes('--write-baseline')) {
    await writeFile(baselinePath, `${JSON.stringify({ gzipBytes: sizes }, null, 2)}\n`);
    process.stdout.write(`Wrote ${path.relative(root, baselinePath)}.\n`);
    return;
  }

  let baseline: Baseline;
  try {
    baseline = JSON.parse(await readFile(baselinePath, 'utf8')) as Baseline;
  } catch (error) {
    throw new Error(`Unable to read bundle-size baseline ${baselinePath}: ${String(error)}`);
  }
  if (!baseline.gzipBytes) throw new Error(`Invalid bundle-size baseline: ${baselinePath}`);

  let failed = false;
  for (const name of Object.keys(sizes) as MeasureName[]) {
    const previous = baseline.gzipBytes[name];
    if (typeof previous !== 'number' || previous <= 0) {
      throw new Error(`Missing positive baseline size for ${name}`);
    }
    const current = sizes[name];
    const limit = Math.ceil(previous * 1.03);
    const growth = ((current - previous) / previous) * 100;
    const status = current <= limit ? 'PASS' : 'FAIL';
    process.stdout.write(
      `${status} ${name === 'signals' ? 'signals.js' : name}: ${current} B gzip (baseline ${previous} B, ${growth.toFixed(1)}%, limit ${limit} B)\n`,
    );
    if (current > limit) failed = true;
  }
  if (failed) process.exitCode = 1;
}

await main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
