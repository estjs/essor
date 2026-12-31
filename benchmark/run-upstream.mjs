/**
 * Build the local keyed Essor fixture, run krausest/js-framework-benchmark
 * against popular mainstream keyed frameworks, and generate simplified reports/PNGs.
 */
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import process from 'node:process';
import { setTimeout as delay } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import {
  ALL_RUNNABLE_BENCHMARKS,
  DEFAULT_FRAMEWORKS,
  UPSTREAM_COMMIT,
  UPSTREAM_REPO,
  detectChrome,
  findMissingFrameworks,
  normalizeFrameworks,
} from './shared.mjs';

const root = resolve(import.meta.dirname, '..');
const { values } = parseArgs({
  options: {
    'commit': { type: 'string', default: UPSTREAM_COMMIT },
    'dir': { type: 'string', default: join(root, '.cache/js-framework-benchmark') },
    'frameworks': { type: 'string', default: DEFAULT_FRAMEWORKS.join(',') },
    'chrome-binary': { type: 'string' },
    'count': { type: 'string' },
    'runner': { type: 'string', default: 'puppeteer' },
    'output': { type: 'string', default: join(import.meta.dirname, 'results') },
    'benchmark': { type: 'string' },
    'resume': { type: 'boolean' },
    'skip-install': { type: 'boolean' },
    'skip-build': { type: 'boolean' },
    'skip-keyed': { type: 'boolean' },
    'dry-run': { type: 'boolean' },
    'help': { type: 'boolean', short: 'h' },
  },
});

if (values.help) {
  process.stdout.write(`Usage: node benchmark/run-upstream.mjs [options]
  --commit SHA         Upstream commit (default ${UPSTREAM_COMMIT})
  --dir PATH           Dedicated checkout (default .cache/js-framework-benchmark)
  --frameworks LIST    Comma-separated keyed names (default ${DEFAULT_FRAMEWORKS.join(',')}). Always includes essor-keyed.
  --chrome-binary PATH Chrome/Chromium executable path (auto-detected if omitted)
  --count N            Override iteration count (default: official 15 CPU runs)
  --runner NAME        Upstream runner: puppeteer or playwright (default puppeteer)
  --output PATH        Directory for simplified report & PNGs (default benchmark/results)
  --benchmark LIST     Comma-separated upstream benchmark ID filters (e.g. 01_run1k,40_sizes)
  --resume             Keep existing webdriver-ts/results and run only missing pairs
  --skip-install       Reuse installed upstream and framework node_modules
  --skip-build         Skip rebuilding workspace packages and frameworks
  --skip-keyed         Skip isKeyed check (useful when resuming verified frameworks)
  --dry-run            Print the execution plan without modifying files
  --help, -h           Show this help
`);
  process.exit(0);
}

const dryRun = Boolean(values['dry-run']);
const upstream = resolve(values.dir);
const driver = join(upstream, 'webdriver-ts');
const outputDir = resolve(values.output);
const chromeBinary = detectChrome(values['chrome-binary']);
const frameworks = normalizeFrameworks(values.frameworks, { includeEssor: true });
const count = parseCount(values.count);

if (!['puppeteer', 'playwright'].includes(values.runner)) {
  throw new Error(`Invalid --runner value: ${values.runner}`);
}
if (!chromeBinary && !dryRun) {
  throw new Error(
    'Chrome/Chromium binary not found. Pass --chrome-binary <path> or set CHROME_BIN.',
  );
}

const benchFilters = values.benchmark
  ? values.benchmark
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
  : [];
const selectedBenchmarks =
  benchFilters.length > 0
    ? ALL_RUNNABLE_BENCHMARKS.filter((id) => benchFilters.some((f) => id.includes(f)))
    : ALL_RUNNABLE_BENCHMARKS;

process.stdout.write(`Frameworks: ${frameworks.join(', ')}\n`);
process.stdout.write(`Chrome: ${chromeBinary || '<auto-detect>'}\n`);

prepareUpstream(values.commit);
if (!values['skip-build']) {
  run(root, 'pnpm', 'run', 'build');
  installEssor();
  buildFrameworks();
}
if (!values['skip-install'] || !fs.existsSync(join(driver, 'dist/benchmarkRunner.js'))) {
  // Upstream root pins eslint@10 alongside eslint-plugin-react@7 which triggers a peer conflict.
  run(upstream, 'npm', 'ci', '--ignore-scripts', '--legacy-peer-deps', '--no-audit', '--no-fund');
  run(upstream, 'npm', 'run', 'install-local');
}
await executeBenchmarks();

function parseCount(raw) {
  if (raw === undefined) return undefined;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1) throw new Error(`Invalid --count value: ${raw}`);
  return n;
}

function run(cwd, command, ...args) {
  process.stdout.write(`[${relative(root, cwd) || '.'}] ${command} ${args.join(' ')}\n`);
  if (!dryRun) execFileSync(command, args, { cwd, stdio: 'inherit' });
}

function prepareUpstream(commit) {
  if (!fs.existsSync(join(upstream, '.git'))) {
    run(root, 'git', 'clone', '--no-checkout', '--depth=1', UPSTREAM_REPO, upstream);
  }
  const hasCommit =
    !dryRun &&
    spawnSync('git', ['cat-file', '-e', commit], { cwd: upstream, stdio: 'ignore' }).status === 0;
  if (!hasCommit) run(upstream, 'git', 'fetch', '--depth=1', 'origin', commit);
  const head =
    !dryRun &&
    spawnSync('git', ['rev-parse', 'HEAD'], { cwd: upstream, encoding: 'utf8' }).stdout?.trim();
  if (head !== commit) run(upstream, 'git', 'checkout', '--detach', commit);
}

function installEssor() {
  const source = join(import.meta.dirname, 'essor');
  const target = join(upstream, 'frameworks/keyed/essor-keyed');
  const temp = dryRun ? '<tmp>' : fs.mkdtempSync(join(tmpdir(), 'essor-bench-'));
  try {
    const pkg = JSON.parse(fs.readFileSync(join(source, 'package.json'), 'utf8'));
    for (const folder of ['shared', 'signals', 'template', 'essor', 'babel-plugin', 'unplugin']) {
      const dir = join(root, 'packages', folder);
      const { name } = JSON.parse(fs.readFileSync(join(dir, 'package.json'), 'utf8'));
      const tarball = join(temp, `${folder}.tgz`);
      run(dir, 'pnpm', 'pack', '--out', tarball);
      const deps =
        folder === 'unplugin' || folder === 'babel-plugin' ? pkg.devDependencies : pkg.dependencies;
      deps[name] = `file:${tarball}`;
    }
    process.stdout.write(`Copy benchmark/essor to ${target} with local tarballs\n`);
    if (!dryRun) {
      fs.mkdirSync(target, { recursive: true });
      for (const entry of ['src', 'index.html', 'vite.config.ts']) {
        fs.cpSync(join(source, entry), join(target, entry), { recursive: true });
      }
      fs.writeFileSync(join(target, 'package.json'), `${JSON.stringify(pkg, null, 2)}\n`);
    }
    run(target, 'npm', 'install', '--no-audit', '--no-fund');
  } finally {
    if (!dryRun) fs.rmSync(temp, { recursive: true, force: true });
  }
}

function buildFrameworks() {
  for (const fw of frameworks) {
    const dir = join(upstream, 'frameworks', fw);
    if (
      fw !== 'keyed/essor-keyed' &&
      (!values['skip-install'] || !fs.existsSync(join(dir, 'node_modules')))
    ) {
      run(dir, 'npm', 'ci', '--no-audit', '--no-fund');
    }
    run(dir, 'npm', 'run', 'build-prod');
  }
}

async function executeBenchmarks() {
  const resultsDir = join(driver, 'results');
  if (!dryRun && !values.resume && fs.existsSync(resultsDir)) {
    fs.renameSync(resultsDir, `${resultsDir}-${Date.now()}`);
  }

  process.stdout.write('[server] node --import tsx index.ts\n');
  const server =
    !dryRun &&
    spawn(process.execPath, ['--import', 'tsx', 'index.ts'], {
      cwd: join(upstream, 'server'),
      stdio: 'inherit',
    });
  const chromeArgs = chromeBinary ? ['--chromeBinary', chromeBinary] : [];
  const countArgs = count ? ['--count', String(count)] : [];

  try {
    if (server) await waitForServer(server);

    if (!values['skip-keyed']) {
      for (const fw of frameworks) {
        run(driver, 'npm', 'run', 'isKeyed', '--', '--headless', ...chromeArgs, fw);
      }
    }

    if (values.resume) {
      for (const benchId of selectedBenchmarks) {
        const missing = dryRun
          ? frameworks
          : findMissingFrameworks(resultsDir, frameworks, benchId);
        if (missing.length === 0) {
          process.stdout.write(`SKIP completed: ${benchId}\n`);
          continue;
        }
        // Upstream yargs requires --framework to follow --benchmark.
        run(
          driver,
          process.execPath,
          'dist/benchmarkRunner.js',
          '--headless',
          '--runner',
          values.runner,
          ...chromeArgs,
          ...countArgs,
          '--benchmark',
          benchId,
          '--framework',
          ...missing,
        );
      }
    } else {
      const filterArgs = benchFilters.flatMap((b) => ['--benchmark', b]);
      run(
        driver,
        process.execPath,
        'dist/benchmarkRunner.js',
        '--headless',
        '--runner',
        values.runner,
        ...chromeArgs,
        ...countArgs,
        ...filterArgs,
        '--framework',
        ...frameworks,
      );
    }

    run(driver, 'npm', 'run', 'results');
    run(
      root,
      process.execPath,
      join(import.meta.dirname, 'generate-report.mjs'),
      '--upstream',
      upstream,
      '--output',
      outputDir,
      '--frameworks',
      frameworks.join(','),
      ...(chromeBinary ? ['--chrome-binary', chromeBinary] : []),
    );
    process.stdout.write(
      `Upstream report: ${join(upstream, 'webdriver-ts-results/dist/index.html')}\n`,
    );
    process.stdout.write(`Simplified report: ${join(outputDir, 'report.html')}\n`);
  } finally {
    if (server) server.kill();
  }
}

async function waitForServer(server) {
  const url = 'http://localhost:8080/ls';
  for (let i = 0; i < 100 && server.exitCode === null; i++) {
    const response = await fetch(url).catch(() => null);
    if (response?.ok) {
      const entries = await response.json();
      for (const name of frameworks) {
        if (!entries.some((f) => `${f.type}/${f.directory}` === name)) {
          throw new Error(`Missing ${name} at ${url}`);
        }
      }
      return;
    }
    await delay(100);
  }
  throw new Error(`Upstream server failed to start at ${url}`);
}
