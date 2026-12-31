/** Shared constants and helpers for the upstream js-framework-benchmark runner and reporter. */
import fs from 'node:fs';
import process from 'node:process';

export const UPSTREAM_REPO = 'https://github.com/krausest/js-framework-benchmark.git';
export const UPSTREAM_COMMIT = 'fa510a76ffe066af1d30f3e75fa51d3fcbc14009';
export const DEFAULT_FRAMEWORKS = [
  'vanillajs',
  'solid',
  'svelte',
  'vue',
  'preact-hooks',
  'react-hooks',
];

// Official benchmark metadata and CPU weights from krausest/js-framework-benchmark (webdriver-ts-results/src/Common.ts).
export const CPU_BENCHMARKS = [
  {
    id: '01_run1k',
    label: 'create rows',
    description: 'creating 1,000 rows.',
    weight: 0.64280248137063,
  },
  {
    id: '02_replace1k',
    label: 'replace all rows',
    description: 'updating all 1,000 rows.',
    weight: 0.5607178150466176,
  },
  {
    id: '03_update10th1k_x16',
    label: 'partial update',
    description: 'updating every 10th row for 1,000 rows (4x CPU slowdown).',
    weight: 0.5643800750716564,
  },
  {
    id: '04_select1k',
    label: 'select row',
    description: 'highlighting a selected row (4x CPU slowdown).',
    weight: 0.1925635870170522,
  },
  {
    id: '05_swap1k',
    label: 'swap rows',
    description: 'swap 2 rows for table with 1,000 rows (4x CPU slowdown).',
    weight: 0.13200612879341714,
  },
  {
    id: '06_remove-one-1k',
    label: 'remove row',
    description: 'removing one row (2x CPU slowdown).',
    weight: 0.5277091212292658,
  },
  {
    id: '07_create10k',
    label: 'create many rows',
    description: 'creating 10,000 rows.',
    weight: 0.5644449600965534,
  },
  {
    id: '08_create1k-after1k_x2',
    label: 'append rows to large table',
    description: 'appending 1,000 rows to a table of 1,000 rows.',
    weight: 0.5508359820582848,
  },
  {
    id: '09_clear1k_x8',
    label: 'clear rows',
    description: 'clearing a table with 1,000 rows (4x CPU slowdown).',
    weight: 0.4225836631419211,
  },
];

export const MEM_BENCHMARKS = [
  { id: '21_ready-memory', label: 'ready memory', description: 'Memory usage after page load.' },
  {
    id: '22_run-memory',
    label: 'run memory',
    description: 'Memory usage after adding 1,000 rows.',
  },
  {
    id: '25_run-clear-memory',
    label: 'creating/clearing 1k rows (5 cycles)',
    description: 'Memory usage after creating and clearing 1,000 rows 5 times.',
  },
];

export const SIZE_BENCHMARKS = [
  {
    id: '41_size-uncompressed',
    label: 'uncompressed size',
    description: 'Uncompressed size of implementation files.',
  },
  {
    id: '42_size-compressed',
    label: 'compressed size',
    description: 'Brotli compressed size of implementation files.',
  },
  { id: '43_first-paint', label: 'first paint', description: 'First paint duration.' },
];

export const ALL_RUNNABLE_BENCHMARKS = [
  ...CPU_BENCHMARKS.map((b) => b.id),
  ...MEM_BENCHMARKS.map((b) => b.id),
  '40_sizes',
];

export const DISPLAY_NAMES = {
  'vanillajs': 'VanillaJS',
  'essor-keyed': 'Essor',
  'solid': 'Solid',
  'svelte': 'Svelte',
  'vue': 'Vue',
  'preact-hooks': 'Preact',
  'preact-signals': 'Preact Signals',
  'react-hooks': 'React',
  'angular-cf-signals-nozone': 'Angular',
  'angular-cf-signals': 'Angular',
  'marko': 'Marko',
};

const CHROME_CANDIDATES = [
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
  '/snap/bin/chromium',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
];

export function detectChrome(explicitPath) {
  const candidates = [explicitPath, process.env.CHROME_BIN, ...CHROME_CANDIDATES].filter(Boolean);
  return candidates.find((p) => fs.existsSync(p));
}

export function normalizeFrameworks(input, { includeEssor = false } = {}) {
  const list = new Set(includeEssor ? ['keyed/essor-keyed'] : []);
  const items = Array.isArray(input) ? input : String(input || '').split(',');
  for (const item of items) {
    const name = item.trim().replace(/^keyed\//, '');
    if (!name) continue;
    if (!/^[\w-][\w.-]*$/.test(name)) {
      throw new Error(`Invalid keyed framework: ${item}`);
    }
    list.add(`keyed/${name}`);
  }
  return [...list];
}

/** Official krausest/js-framework-benchmark color scale: green (1.0) -> yellow (2.0) -> red (>=4.0). */
export function computeColor(factor) {
  if (!Number.isFinite(factor)) return '#ffffff';
  if (factor < 2) {
    const a = Math.max(0, factor - 1);
    return rgb(99 + a * 156, 191 + a * 45, 124 + a * 8);
  }
  const a = Math.min((factor - 2) / 2, 1);
  return rgb(255 - a * 6, 236 - a * 131, 132 - a * 24);
}

function rgb(r, g, b) {
  return `rgb(${r.toFixed(0)}, ${g.toFixed(0)}, ${b.toFixed(0)})`;
}

export function formatNum(value, decimals = 1) {
  if (!Number.isFinite(value)) return '—';
  return value.toLocaleString('en-US', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
}

/** Return frameworks that do not yet have a result file for the given benchmark ID. */
export function findMissingFrameworks(resultsDir, frameworks, benchId) {
  if (!fs.existsSync(resultsDir)) return frameworks;
  const files = fs.readdirSync(resultsDir);
  const marker = benchId === '40_sizes' ? '41_size-uncompressed' : benchId;
  return frameworks.filter((fw) => {
    const dir = fw.replace(/^keyed\//, '');
    return !files.some(
      (file) => (file.startsWith(`${dir}-`) || file.startsWith(`${dir}_`)) && file.includes(marker),
    );
  });
}
