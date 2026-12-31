import { execFileSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { build } from 'vite';
import rootPackage from '../../package.json';

interface SignalsApi {
  signal<T>(value: T): { value: T };
  computed<T>(getter: () => T): { readonly value: T };
  effect(fn: () => unknown): () => unknown;
  stop(runner: () => unknown): void;
  watch<T>(source: () => T, callback: (value: T, oldValue: T | undefined) => void): () => void;
  effectScope(detached?: boolean): { run<T>(fn: () => T): T | undefined; stop(): void };
}
type Workload = (api: SignalsApi, operations: number, seed: number) => number;

const root = path.resolve(import.meta.dirname, '../..');
const args = new Map<string, string>();
for (let index = 2; index < process.argv.length; index++) {
  const key = process.argv[index];
  if (key === '--') continue;
  if (!key?.startsWith('--')) continue;
  args.set(key, process.argv[++index] ?? '');
}
const operations = Number(args.get('--operations') ?? 20_000);
const pairs = Number(args.get('--pairs') ?? 9);
const warmups = Number(args.get('--warmup') ?? 2);
const seed = Number(args.get('--seed') ?? 1);
const requestedBaseline = args.get('--baseline') || process.env.ESSOR_BENCH_BASELINE;

if (!Number.isSafeInteger(operations) || operations < 1)
  throw new Error('--operations must be positive');
if (!Number.isSafeInteger(pairs) || pairs < 3) throw new Error('--pairs must be at least 3');
if (!Number.isSafeInteger(warmups) || warmups < 0) throw new Error('--warmup must be non-negative');
if (!Number.isSafeInteger(seed)) throw new Error('--seed must be an integer');

const workloads: Record<string, Workload> = {
  'computed/effect': (api, count, initial) => {
    const source = api.signal(initial);
    const doubled = api.computed(() => source.value * 2);
    let observed = initial * 2;
    const runner = api.effect(() => {
      observed = doubled.value;
    });
    const started = performance.now();
    for (let index = 1; index <= count; index++) source.value = initial + index;
    const elapsed = performance.now() - started;
    api.stop(runner);
    if (observed !== (initial + count) * 2) throw new Error('computed/effect workload failed');
    return elapsed;
  },
  'watch': (api, count, initial) => {
    const source = api.signal(initial);
    let observed = initial;
    const stop = api.watch(
      () => source.value,
      (value) => {
        observed = value;
      },
    );
    const started = performance.now();
    for (let index = 1; index <= count; index++) source.value = initial + index;
    const elapsed = performance.now() - started;
    stop();
    if (observed !== initial + count) throw new Error('watch workload failed');
    return elapsed;
  },
  'ownership': (api, count, initial) => {
    const started = performance.now();
    for (let index = 0; index < count; index++) {
      const scope = api.effectScope(true);
      scope.run(() => {
        const source = api.signal(initial + index);
        api.effect(() => source.value);
      });
      scope.stop();
    }
    return performance.now() - started;
  },
};

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[middle - 1] + sorted[middle]) / 2 : sorted[middle];
}

function spread(values: number[], center: number): number {
  return median(values.map((value) => Math.abs(value / center - 1))) * 100;
}

async function bundle(sourceRoot: string): Promise<string> {
  const result = await build({
    configFile: false,
    logLevel: 'silent',
    root: sourceRoot,
    resolve: {
      alias: {
        '@estjs/shared': path.join(sourceRoot, 'packages/shared/src/index.ts'),
      },
    },
    define: { __DEV__: 'false' },
    build: {
      write: false,
      minify: false,
      target: 'node22',
      lib: {
        entry: path.join(sourceRoot, 'packages/signals/src/index.ts'),
        formats: ['es'],
      },
    },
  });
  const output = Array.isArray(result) ? result[0] : result;
  if (!('output' in output)) throw new Error(`Vite produced unexpected output for ${sourceRoot}`);
  const chunk = output.output.find((item) => item.type === 'chunk');
  if (!chunk) throw new Error(`Vite produced no Signals bundle for ${sourceRoot}`);
  return chunk.code;
}

async function loadBundle(code: string, instance: number): Promise<SignalsApi> {
  const source = `${code}\nexport const __benchmarkInstance = ${instance};`;
  return (await import(
    `data:text/javascript;base64,${Buffer.from(source).toString('base64')}`
  )) as SignalsApi;
}

async function main(): Promise<void> {
  const temporaryRoot = await mkdtemp(path.join(tmpdir(), 'essor-signals-bench-'));
  try {
    const baselineLabel = requestedBaseline
      ? execFileSync('git', ['rev-parse', '--verify', `${requestedBaseline}^{commit}`], {
          cwd: root,
          encoding: 'utf8',
        }).trim()
      : 'working-tree';

    let baselineCode: string;
    if (requestedBaseline) {
      const archive = execFileSync(
        'git',
        ['archive', '--format=tar', baselineLabel, 'packages/signals/src', 'packages/shared/src'],
        { cwd: root, maxBuffer: 64 * 1024 * 1024 },
      );
      execFileSync('tar', ['-xf', '-', '-C', temporaryRoot], { input: archive });
      baselineCode = await bundle(temporaryRoot);
    } else {
      baselineCode = await bundle(root);
    }
    const currentCode = await bundle(root);
    const [baseline, currentA, currentB] = await Promise.all([
      loadBundle(baselineCode, 0),
      loadBundle(currentCode, 1),
      loadBundle(currentCode, 2),
    ]);

    process.stdout.write(
      `${JSON.stringify(
        {
          package: rootPackage.name,
          version: rootPackage.version,
          node: process.version,
          platform: process.platform,
          arch: process.arch,
          seed,
          operations,
          pairs,
          warmups,
          baseline: baselineLabel,
        },
        null,
        2,
      )}\n`,
    );

    for (const [name, run] of Object.entries(workloads)) {
      for (let index = 0; index < warmups; index++) {
        run(currentA, operations, seed);
        run(currentB, operations, seed);
        run(baseline, operations, seed);
      }
      const aaRatios: number[] = [];
      const abRatios: number[] = [];
      for (let index = 0; index < pairs; index++) {
        const firstA =
          index % 2 === 0 ? run(currentA, operations, seed) : run(currentB, operations, seed);
        const secondA =
          index % 2 === 0 ? run(currentB, operations, seed) : run(currentA, operations, seed);
        aaRatios.push(firstA / secondA);
        const baselineFirst = index % 2 === 0;
        const baselineTime = baselineFirst
          ? run(baseline, operations, seed)
          : run(currentA, operations, seed);
        const currentTime = baselineFirst
          ? run(currentA, operations, seed)
          : run(baseline, operations, seed);
        abRatios.push(baselineTime / currentTime);
      }
      const aaMedian = median(aaRatios);
      const abMedian = median(abRatios);
      process.stdout.write(
        `${name}: current/current ${aaMedian.toFixed(3)}x, A/A MAD ${spread(aaRatios, aaMedian).toFixed(2)}%; baseline/current ${abMedian.toFixed(3)}x, paired MAD ${spread(abRatios, abMedian).toFixed(2)}%\n`,
      );
    }
  } finally {
    await rm(temporaryRoot, { recursive: true, force: true });
  }
}

await main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
