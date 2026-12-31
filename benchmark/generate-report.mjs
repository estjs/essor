/**
 * Generate simplified krausest/js-framework-benchmark reports (JSON, Markdown, interactive HTML)
 * and 2x PNG comparison images from raw webdriver-ts/results JSON files.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import { join, resolve } from 'node:path';
import process from 'node:process';
import { parseArgs } from 'node:util';
import { chromium } from '@playwright/test';
import {
  CPU_BENCHMARKS,
  DISPLAY_NAMES,
  MEM_BENCHMARKS,
  SIZE_BENCHMARKS,
  computeColor,
  detectChrome,
  formatNum,
  normalizeFrameworks,
} from './shared.mjs';

const root = resolve(import.meta.dirname, '..');
const { values } = parseArgs({
  options: {
    'upstream': { type: 'string', default: join(root, '.cache/js-framework-benchmark') },
    'results-dir': { type: 'string' },
    'output': { type: 'string', default: join(import.meta.dirname, 'results') },
    'frameworks': { type: 'string' },
    'chrome-binary': { type: 'string' },
    'no-images': { type: 'boolean' },
    'help': { type: 'boolean', short: 'h' },
  },
});

if (values.help) {
  process.stdout.write(`Usage: node benchmark/generate-report.mjs [options]
  --upstream PATH      js-framework-benchmark checkout (default .cache/js-framework-benchmark)
  --results-dir PATH   Raw webdriver-ts/results directory (default <upstream>/webdriver-ts/results)
  --output PATH        Output directory (default benchmark/results)
  --frameworks LIST    Optional comma-separated keyed framework directory names to include
  --chrome-binary PATH Chrome/Chromium binary for rendering PNG images
  --no-images          Skip PNG screenshot generation
  --help, -h           Show this help
`);
  process.exit(0);
}

const upstream = resolve(values.upstream);
const rawResultsDir = resolve(values['results-dir'] || join(upstream, 'webdriver-ts/results'));
const outputDir = resolve(values.output);
const chromeBinary = detectChrome(values['chrome-binary']);

const CSS = `
  * { box-sizing: border-box; }
  body { margin: 0; background: #f8fafc; color: #0f172a; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif; line-height: 1.4; }
  body.snapshot { background: #fff; }
  .page { max-width: 1080px; margin: 0 auto; padding: 24px 26px 28px; }
  .header { display: flex; justify-content: space-between; align-items: flex-end; gap: 16px; margin-bottom: 18px; border-bottom: 1px solid #e2e8f0; padding-bottom: 14px; }
  .header h1 { margin: 0; font-size: 22px; font-weight: 800; letter-spacing: -0.02em; }
  .sub { margin: 4px 0 0; font-size: 13px; color: #475569; }
  .meta { text-align: right; font-size: 11.5px; color: #64748b; line-height: 1.5; }
  .card { background: #fff; border: 1px solid #e2e8f0; border-radius: 12px; padding: 16px 18px; margin-bottom: 16px; }
  .card h2 { margin: 0 0 12px; font-size: 15px; font-weight: 700; }
  .note { font-size: 11.5px; color: #64748b; font-weight: 400; margin-left: 6px; }
  .controls { display: flex; gap: 12px; margin-bottom: 14px; flex-wrap: wrap; }
  .toggle { display: inline-flex; border: 1px solid #cbd5e1; border-radius: 8px; overflow: hidden; background: #fff; }
  .toggle button { border: 0; background: transparent; padding: 6px 12px; font-size: 12.5px; font-weight: 600; color: #475569; cursor: pointer; }
  .toggle button.active { background: #0f172a; color: #fff; }
  .view[hidden] { display: none; }
  table.results { width: 100%; border-collapse: collapse; font-size: 12.5px; table-layout: fixed; }
  table.results th, table.results td { border: 1px solid #e2e8f0; padding: 7px 6px; vertical-align: middle; }
  table.results thead th { background: #f8fafc; text-align: center; }
  table.results thead th.corner { width: 220px; text-align: left; font-size: 12px; color: #475569; }
  table.results thead th.essor-head { background: #dbeafe; border-top: 3px solid #2563eb; }
  .fw-name { font-size: 13px; font-weight: 700; }
  .fw-ver { font-size: 10.5px; font-weight: 500; color: #64748b; margin-top: 1px; }
  table.results th.name { text-align: left; background: #fff; font-weight: 600; padding: 7px 10px; }
  table.results .desc { font-size: 10.5px; font-weight: 400; color: #64748b; margin-top: 1px; }
  table.results td.num { text-align: center; font-variant-numeric: tabular-nums; }
  table.results .val { font-weight: 700; }
  table.results .dev, table.results .factor { font-size: 10.5px; color: rgba(15,23,42,0.74); }
  table.results tr.geom-row th.name { background: #f8fafc; font-weight: 700; }
  table.results th.geom { text-align: center; font-size: 13.5px; font-weight: 800; font-variant-numeric: tabular-nums; }
  .essor-col { box-shadow: inset 2px 0 0 #2563eb, inset -2px 0 0 #2563eb; }
  .section-row td { background: #f1f5f9; font-weight: 700; font-size: 12px; color: #334155; padding: 6px 10px; text-align: left; }
  .two-col { display: grid; grid-template-columns: 1fr 1fr; gap: 16px; margin-bottom: 16px; }
  .legend { display: flex; align-items: center; gap: 10px; font-size: 11px; color: #64748b; margin-top: 10px; }
  .legend-bar { width: 120px; height: 10px; border-radius: 99px; background: linear-gradient(90deg, rgb(99,191,124), rgb(255,236,132) 33%, rgb(249,105,108)); border: 1px solid rgba(15,23,42,0.1); }
  .footer { font-size: 11px; color: #64748b; display: flex; justify-content: space-between; margin-top: 4px; }
`;

const model = buildModel();
fs.mkdirSync(outputDir, { recursive: true });
writeOutputs(model);
if (!values['no-images']) await captureImages(model);

function buildModel() {
  const { frameworks: rawFrameworks, byBenchmark } = loadRawResults();
  if (rawFrameworks.length === 0) {
    throw new Error(`No keyed benchmark results found in ${rawResultsDir}`);
  }
  const weights = CPU_BENCHMARKS.map((b) => b.weight);
  const initial = computeSection(
    CPU_BENCHMARKS,
    rawFrameworks,
    byBenchmark,
    'total',
    'mean',
    weights,
  );
  const frameworks = rawFrameworks
    .map((fw, i) => ({
      fw,
      score: Number.isFinite(initial.geomMean[i].value) ? initial.geomMean[i].value : Infinity,
    }))
    .sort((a, b) => a.score - b.score)
    .map((x) => x.fw);

  const firstRun = byBenchmark.get('01_run1k');
  const cpuIterations = firstRun ? ([...firstRun.values()][0]?.total?.values?.length ?? 0) : 0;

  return {
    env: {
      generatedAt: new Date().toISOString(),
      upstreamCommit: readGitCommit(),
      chromeVersion: readChromeVersion(),
      cpu: `${os.cpus()[0]?.model?.trim() || 'Unknown'} (${os.cpus().length} cores)`,
      memory: `${(os.totalmem() / 1024 ** 3).toFixed(0)} GB`,
      os: `${os.type()} ${os.release()} (${os.arch()})`,
      nodeVersion: process.version,
      cpuIterations,
    },
    frameworks,
    cpu: {
      total: pairSections(CPU_BENCHMARKS, frameworks, byBenchmark, 'total', weights),
      script: pairSections(CPU_BENCHMARKS, frameworks, byBenchmark, 'script', weights),
      paint: pairSections(CPU_BENCHMARKS, frameworks, byBenchmark, 'paint', weights),
    },
    mem: pairSections(MEM_BENCHMARKS, frameworks, byBenchmark, 'DEFAULT'),
    size: pairSections(SIZE_BENCHMARKS, frameworks, byBenchmark, 'DEFAULT'),
  };
}

function pairSections(benchmarks, frameworks, byBenchmark, metricKey, weights = null) {
  return {
    mean: computeSection(benchmarks, frameworks, byBenchmark, metricKey, 'mean', weights),
    median: computeSection(benchmarks, frameworks, byBenchmark, metricKey, 'median', weights),
  };
}

function loadRawResults() {
  if (!fs.existsSync(rawResultsDir)) {
    throw new Error(`Results directory not found: ${rawResultsDir}`);
  }
  const metaByName = loadUpstreamMeta();
  const allowed = values.frameworks
    ? new Set(normalizeFrameworks(values.frameworks).map((f) => f.replace(/^keyed\//, '')))
    : null;
  const frameworks = new Map();
  const byBenchmark = new Map();

  for (const file of fs.readdirSync(rawResultsDir).filter((f) => f.endsWith('.json'))) {
    const raw = JSON.parse(fs.readFileSync(join(rawResultsDir, file), 'utf8'));
    if (!raw.keyed) continue;
    const meta = metaByName.get(raw.framework);
    const dir =
      meta?.dir?.replace(/^keyed\//, '') ||
      raw.framework.replace(/-keyed$/, '').replace(/-v[\d.].*$/, '');
    if (allowed && !allowed.has(dir)) continue;

    const version = raw.framework.match(/-v(\d[^ ]*?)(?:-keyed)?$/)?.[1];
    const displayName = DISPLAY_NAMES[dir] || dir;
    frameworks.set(raw.framework, {
      id: raw.framework,
      dir,
      displayName,
      version: version ? `v${version}` : '',
      label: version ? `${displayName} v${version}` : displayName,
      isEssor: dir === 'essor-keyed',
    });
    if (!byBenchmark.has(raw.benchmark)) byBenchmark.set(raw.benchmark, new Map());
    byBenchmark.get(raw.benchmark).set(raw.framework, raw.values);
  }
  return { frameworks: [...frameworks.values()], byBenchmark };
}

function loadUpstreamMeta() {
  const map = new Map();
  const resultsTs = join(upstream, 'webdriver-ts-results/src/results.ts');
  if (!fs.existsSync(resultsTs)) return map;
  const match = fs
    .readFileSync(resultsTs, 'utf8')
    .match(/export const frameworks = (\[[\s\S]*?\]);/);
  if (!match) return map;
  for (const item of JSON.parse(match[1])) map.set(item.name, item);
  return map;
}

function computeSection(benchmarks, frameworks, byBenchmark, metricKey, statKey, weights = null) {
  const rows = benchmarks.map((bench) => {
    const entries = byBenchmark.get(bench.id);
    const stats = frameworks.map((fw) => {
      const entry = entries?.get(fw.id)?.[metricKey];
      if (!entry || !Number.isFinite(entry[statKey])) return null;
      const count = Array.isArray(entry.values) ? entry.values.length : 1;
      const ci =
        count > 0 && Number.isFinite(entry.stddev)
          ? (1.959964 * entry.stddev) / Math.sqrt(count)
          : 0;
      return {
        value: entry[statKey],
        ci,
        count,
        mean: entry.mean,
        median: entry.median,
        stddev: entry.stddev ?? 0,
      };
    });
    const valid = stats
      .filter(Boolean)
      .map((s) => s.value)
      .filter((v) => v > 0);
    const min = valid.length > 0 ? Math.min(...valid) : Number.NaN;
    const cells = stats.map((s) => {
      if (!s || !Number.isFinite(min)) return null;
      const factor = s.value / min;
      return { ...s, factor, color: computeColor(factor) };
    });
    return { bench, min, cells };
  });

  const weightList = weights || benchmarks.map(() => 1);
  const weightSum = weightList.reduce((a, b) => a + b, 0);
  const geomMean = frameworks.map((_, idx) => {
    let seen = false;
    let logSum = 0;
    for (const [r, row] of rows.entries()) {
      const factor = row.cells[idx]?.factor;
      if (factor > 0 && Number.isFinite(factor)) {
        seen = true;
        logSum += weightList[r] * Math.log(factor);
      }
    }
    const value = seen && weightSum > 0 ? Math.exp(logSum / weightSum) : Number.NaN;
    return { value, color: computeColor(value) };
  });

  return { rows, geomMean };
}

function readChromeVersion() {
  if (!chromeBinary) return 'Unknown';
  try {
    return execFileSync(chromeBinary, ['--version'], { encoding: 'utf8' }).trim();
  } catch {
    return 'Unknown';
  }
}

function readGitCommit() {
  try {
    return execFileSync('git', ['rev-parse', '--short', 'HEAD'], {
      cwd: upstream,
      encoding: 'utf8',
    }).trim();
  } catch {
    return 'unknown';
  }
}

function esc(text) {
  return String(text)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

function writeOutputs(data) {
  const files = [
    ['results.json', `${JSON.stringify(data, null, 2)}\n`],
    ['REPORT.md', renderMarkdown(data)],
    ['report.html', renderInteractiveHtml(data)],
  ];
  for (const [name, content] of files) {
    const outPath = join(outputDir, name);
    fs.writeFileSync(outPath, content);
    process.stdout.write(`Wrote ${outPath}\n`);
  }
}

async function captureImages(data) {
  const browser = await chromium.launch({
    headless: true,
    ...(chromeBinary ? { executablePath: chromeBinary } : {}),
  });
  try {
    const page = await browser.newPage({
      viewport: { width: 1020, height: 800 },
      deviceScaleFactor: 2,
    });
    const views = [
      ['benchmark-summary.png', 1020, renderSummaryHtml(data)],
      ['benchmark-table.png', 1040, renderTableSnapshotHtml(data)],
      ['benchmark-chart.png', 1000, renderChartSnapshotHtml(data)],
    ];
    for (const [file, width, html] of views) {
      await page.setViewportSize({ width, height: 800 });
      await page.setContent(html, { waitUntil: 'load' });
      const outPath = join(outputDir, file);
      await page.screenshot({ path: outPath, fullPage: true });
      process.stdout.write(`Wrote ${outPath}\n`);
    }
  } finally {
    await browser.close();
  }
}

function wrapPage({ title, subtitle, env, body, snapshot = false, maxWidth = 1040, script = '' }) {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${esc(title)}</title>
  <style>${CSS} .page { max-width: ${maxWidth}px; }</style>
</head>
<body${snapshot ? ' class="snapshot"' : ''}>
  <div class="page">
    <div class="header">
      <div>
        <h1>${esc(title)}</h1>
        <p class="sub">${subtitle}</p>
      </div>
      <div class="meta">
        <div>${esc(env.chromeVersion)} · ${env.cpuIterations} CPU runs</div>
        <div>${esc(env.cpu)} · ${esc(env.memory)}</div>
      </div>
    </div>
    ${body}
  </div>
  ${script ? `<script>${script}</script>` : ''}
</body>
</html>`;
}

function renderLegend(note = '') {
  return `<div class="legend">
    <span>1.00× (fastest)</span><span class="legend-bar"></span><span>≥ 4.00×</span>
    ${note ? `<span style="margin-left:auto">${esc(note)}</span>` : ''}
  </div>`;
}

function renderHeaderCells(frameworks) {
  return frameworks
    .map(
      (fw) => `<th class="${fw.isEssor ? 'essor-head' : ''}">
        <div class="fw-name">${esc(fw.displayName)}</div>
        ${fw.version ? `<div class="fw-ver">${esc(fw.version)}</div>` : ''}
      </th>`,
    )
    .join('');
}

function renderRows(
  section,
  frameworks,
  { decimals = 1, showCI = false, gmLabel = 'geometric mean' } = {},
) {
  const rows = section.rows
    .map(({ bench, cells }) => {
      const tds = cells
        .map((c, i) => {
          const cls = `num${frameworks[i].isEssor ? ' essor-col' : ''}`;
          if (!c) return `<td class="${cls}">—</td>`;
          const ci =
            showCI && Number.isFinite(c.ci)
              ? ` <span class="dev">± ${formatNum(c.ci, 1)}</span>`
              : '';
          return `<td class="${cls}" style="background:${c.color}"><span class="val">${formatNum(c.value, decimals)}</span>${ci}<br/><span class="factor">(${c.factor.toFixed(2)})</span></td>`;
        })
        .join('');
      return `<tr><th class="name">${esc(bench.label)}<div class="desc">${esc(bench.description)}</div></th>${tds}</tr>`;
    })
    .join('');
  const gm = section.geomMean
    .map(
      (g, i) =>
        `<th class="geom${frameworks[i].isEssor ? ' essor-col' : ''}" style="background:${g.color}">${Number.isFinite(g.value) ? g.value.toFixed(2) : '—'}</th>`,
    )
    .join('');
  return `${rows}<tr class="geom-row"><th class="name">${esc(gmLabel)}</th>${gm}</tr>`;
}

function renderTable(corner, section, frameworks, opts) {
  return `<table class="results">
    <thead><tr><th class="corner">${esc(corner)}</th>${renderHeaderCells(frameworks)}</tr></thead>
    <tbody>${renderRows(section, frameworks, opts)}</tbody>
  </table>`;
}

function renderGeomChart(frameworks, geomMean, title, width = 920) {
  const rowH = 38;
  const labelW = 168;
  const valueW = 88;
  const barW = width - labelW - valueW - 24;
  const height = 42 + frameworks.length * rowH + 14;
  const maxVal =
    Math.max(1.2, ...geomMean.map((g) => (Number.isFinite(g.value) ? g.value : 0))) * 1.08;
  const bars = frameworks
    .map((fw, i) => {
      const g = geomMean[i];
      const y = 42 + i * rowH;
      const w = Math.max(4, ((Number.isFinite(g.value) ? g.value : 0) / maxVal) * barW);
      return `${fw.isEssor ? `<rect x="0" y="${y - 2}" width="${width}" height="${rowH - 4}" rx="6" fill="#eff6ff" />` : ''}
        <text x="${labelW - 12}" y="${y + 19}" text-anchor="end" font-size="13.5" font-weight="${fw.isEssor ? 700 : 600}" fill="${fw.isEssor ? '#1d4ed8' : '#0f172a'}">${esc(fw.displayName)}${fw.version ? ` <tspan font-size="11" font-weight="400" fill="#64748b">${esc(fw.version)}</tspan>` : ''}</text>
        <rect x="${labelW}" y="${y + 5}" width="${barW}" height="20" rx="5" fill="#f1f5f9" />
        <rect x="${labelW}" y="${y + 5}" width="${w.toFixed(1)}" height="20" rx="5" fill="${g.color}" stroke="${fw.isEssor ? '#1d4ed8' : 'rgba(15,23,42,0.08)'}" stroke-width="${fw.isEssor ? 1.8 : 1}" />
        <text x="${labelW + w + 8}" y="${y + 20}" font-size="13" font-weight="${fw.isEssor ? 700 : 600}" fill="#0f172a">${Number.isFinite(g.value) ? `${g.value.toFixed(2)}×` : '—'}</text>`;
    })
    .join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="100%" style="display:block">
    <text x="4" y="22" font-size="15" font-weight="700" fill="#0f172a">${esc(title)}</text>
    <text x="${width - 4}" y="22" text-anchor="end" font-size="11.5" fill="#64748b">Weighted geometric mean vs fastest (1.00×)</text>
    ${bars}
  </svg>`;
}

function renderMiniBar(frameworks, row, title, unit) {
  const width = 448;
  const rowH = 29;
  const labelW = 104;
  const valueW = 76;
  const barW = width - labelW - valueW - 14;
  const height = 34 + frameworks.length * rowH + 8;
  const maxVal = Math.max(0.1, ...row.cells.map((c) => c?.value || 0)) * 1.1;
  const bars = frameworks
    .map((fw, i) => {
      const c = row.cells[i];
      const y = 34 + i * rowH;
      const w = Math.max(3, ((c?.value || 0) / maxVal) * barW);
      return `${fw.isEssor ? `<rect x="0" y="${y - 1}" width="${width}" height="${rowH - 4}" rx="5" fill="#eff6ff" />` : ''}
        <text x="${labelW - 8}" y="${y + 16}" text-anchor="end" font-size="12" font-weight="${fw.isEssor ? 700 : 500}" fill="${fw.isEssor ? '#1d4ed8' : '#1e293b'}">${esc(fw.displayName)}</text>
        <rect x="${labelW}" y="${y + 4}" width="${barW}" height="15" rx="4" fill="#f1f5f9" />
        <rect x="${labelW}" y="${y + 4}" width="${w.toFixed(1)}" height="15" rx="4" fill="${fw.isEssor ? '#2563eb' : c?.color || '#cbd5e1'}" stroke="rgba(15,23,42,0.08)" stroke-width="0.8" />
        <text x="${labelW + w + 6}" y="${y + 16}" font-size="11.5" font-weight="${fw.isEssor ? 700 : 500}" fill="#0f172a">${c ? `${formatNum(c.value, unit === 'MB' ? 2 : 1)} ${unit}` : '—'}</text>`;
    })
    .join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="100%" style="display:block">
    <text x="2" y="18" font-size="13.5" font-weight="700" fill="#0f172a">${esc(title)}</text>
    <text x="${width - 2}" y="18" text-anchor="end" font-size="10.5" fill="#64748b">lower is better</text>
    ${bars}
  </svg>`;
}

function renderOpsGrid(frameworks, cpuSection) {
  const cols = 3;
  const cardW = 296;
  const gap = 16;
  const rowH = 21;
  const pad = 14;
  const labelW = 72;
  const valueW = 52;
  const cardH = 38 + frameworks.length * rowH + 8;
  const totalW = cols * cardW + (cols - 1) * gap;
  const totalH = Math.ceil(cpuSection.rows.length / cols) * (cardH + gap) - gap;
  const cards = cpuSection.rows
    .map((row, idx) => {
      const x = (idx % cols) * (cardW + gap);
      const y = Math.floor(idx / cols) * (cardH + gap);
      const maxVal = Math.max(0.1, ...row.cells.map((c) => c?.value || 0)) * 1.12;
      const barW = cardW - pad * 2 - labelW - valueW;
      const bars = frameworks
        .map((fw, i) => {
          const c = row.cells[i];
          const by = 34 + i * rowH;
          const w = Math.max(2, ((c?.value || 0) / maxVal) * barW);
          return `<text x="${pad + labelW - 6}" y="${by + 11}" text-anchor="end" font-size="10.5" font-weight="${fw.isEssor ? 700 : 500}" fill="${fw.isEssor ? '#1d4ed8' : '#334155'}">${esc(fw.displayName)}</text>
            <rect x="${pad + labelW}" y="${by + 1}" width="${barW}" height="12" rx="3" fill="#f1f5f9" />
            <rect x="${pad + labelW}" y="${by + 1}" width="${w.toFixed(1)}" height="12" rx="3" fill="${c?.color || '#cbd5e1'}" stroke="${fw.isEssor ? '#1d4ed8' : 'rgba(15,23,42,0.08)'}" stroke-width="${fw.isEssor ? 1.2 : 0.6}" />
            <text x="${pad + labelW + w + 5}" y="${by + 11}" font-size="10.2" font-weight="${fw.isEssor ? 700 : 500}" fill="#0f172a">${c ? formatNum(c.value, 1) : '—'}</text>`;
        })
        .join('');
      return `<g transform="translate(${x},${y})"><rect width="${cardW}" height="${cardH}" rx="10" fill="#fff" stroke="#e2e8f0" />
        <text x="${pad}" y="22" font-size="12" font-weight="700" fill="#0f172a">${esc(row.bench.label)}</text>
        <text x="${cardW - pad}" y="22" text-anchor="end" font-size="10" fill="#64748b">ms</text>${bars}</g>`;
    })
    .join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${totalW} ${totalH}" width="100%" style="display:block">${cards}</svg>`;
}

/** Pre-render all 6 metric/stat views from the same Node renderers so report.html duplicates zero logic. */
function renderInteractiveHtml(data) {
  const { env, frameworks, cpu, mem, size } = data;
  const views = [];
  for (const metric of ['total', 'script', 'paint']) {
    for (const stat of ['mean', 'median']) {
      const hidden = metric === 'total' && stat === 'mean' ? '' : ' hidden';
      const cpuSec = cpu[metric][stat];
      views.push(`<section class="view" data-metric="${metric}" data-stat="${stat}"${hidden}>
        <div class="card">${renderGeomChart(frameworks, cpuSec.geomMean, `Slowdown Geometric Mean (${metric} · ${stat})`, 980)}</div>
        <div class="card"><h2>Duration in milliseconds <span class="note">(lower is better)</span></h2>${renderTable('Name (ms)', cpuSec, frameworks, { decimals: 1, showCI: stat === 'mean', gmLabel: 'slowdown geometric mean' })}${renderLegend('Blue border highlights local Essor build')}</div>
        <div class="card"><h2>Memory allocation in MBs <span class="note">(lower is better)</span></h2>${renderTable('Name (MB)', mem[stat], frameworks, { decimals: 2 })}</div>
        <div class="card"><h2>Startup / Size metrics <span class="note">(KB / ms · lower is better)</span></h2>${renderTable('Name', size[stat], frameworks, { decimals: 1 })}</div>
        <div class="card"><h2>CPU Operations Breakdown <span class="note">(ms · lower is better)</span></h2>${renderOpsGrid(frameworks, cpuSec)}</div>
      </section>`);
    }
  }
  const controls = `<div class="controls">
    <div class="toggle" data-key="stat">
      <button data-val="mean" class="active">Mean ± 95% CI</button>
      <button data-val="median">Median</button>
    </div>
    <div class="toggle" data-key="metric">
      <button data-val="total" class="active">Total Duration</button>
      <button data-val="script">Script</button>
      <button data-val="paint">Render</button>
    </div>
  </div>`;
  const script = `const s={stat:'mean',metric:'total'};const u=()=>document.querySelectorAll('.view').forEach(el=>{el.hidden=!(el.dataset.stat===s.stat&&el.dataset.metric===s.metric)});document.querySelectorAll('.toggle').forEach(g=>g.addEventListener('click',e=>{const b=e.target.closest('button');if(!b)return;s[g.dataset.key]=b.dataset.val;g.querySelectorAll('button').forEach(x=>x.classList.toggle('active',x===b));u()}));`;
  const footer = `<div class="footer"><span>Scoring &amp; color scale match krausest/js-framework-benchmark.</span><span>Generated ${esc(env.generatedAt.slice(0, 19).replace('T', ' '))} UTC</span></div>`;
  return wrapPage({
    title: 'JS Framework Benchmark — Keyed Popular Frameworks',
    subtitle: `Powered by <strong>krausest/js-framework-benchmark</strong> (<code>${esc(env.upstreamCommit)}</code>) · Essor vs mainstream frameworks`,
    env,
    maxWidth: 1080,
    body: controls + views.join('') + footer,
    script,
  });
}

function renderSummaryHtml(data) {
  const { env, frameworks, cpu, mem, size } = data;
  const body = `
    <div class="card" style="padding:14px 18px 10px">${renderGeomChart(frameworks, cpu.total.mean.geomMean, 'Slowdown Geometric Mean (Lower is Better)')}</div>
    <div class="card" style="padding:14px 16px">
      <table class="results">
        <thead><tr><th class="corner">Benchmark</th>${renderHeaderCells(frameworks)}</tr></thead>
        <tbody>
          <tr class="section-row"><td colspan="${frameworks.length + 1}">Duration in milliseconds (mean ± 95% CI · lower is better)</td></tr>
          ${renderRows(cpu.total.mean, frameworks, { decimals: 1, showCI: true, gmLabel: 'slowdown geometric mean' })}
          <tr class="section-row"><td colspan="${frameworks.length + 1}">Memory allocation in MBs (lower is better)</td></tr>
          ${renderRows(mem.mean, frameworks, { decimals: 2 })}
          <tr class="section-row"><td colspan="${frameworks.length + 1}">Bundle size &amp; first paint (KB / ms · lower is better)</td></tr>
          ${renderRows(size.mean, frameworks, { decimals: 1 })}
        </tbody>
      </table>
      ${renderLegend('Blue border highlights local Essor build')}
    </div>`;
  return wrapPage({
    title: 'Essor vs Popular Keyed Frameworks',
    subtitle: `krausest/js-framework-benchmark (<code>${esc(env.upstreamCommit)}</code>) · Total Duration, Memory &amp; Size`,
    env,
    maxWidth: 1000,
    snapshot: true,
    body,
  });
}

function renderTableSnapshotHtml(data) {
  const { env, frameworks, cpu, mem, size } = data;
  const body = `
    <div class="card"><h2>Duration in milliseconds <span class="note">(mean ± 95% CI · factor vs fastest)</span></h2>${renderTable('Name', cpu.total.mean, frameworks, { decimals: 1, showCI: true, gmLabel: 'slowdown geometric mean' })}</div>
    <div class="card"><h2>Memory allocation in MBs</h2>${renderTable('Name', mem.mean, frameworks, { decimals: 2 })}</div>
    <div class="card"><h2>Startup / Size metrics <span class="note">(KB / ms)</span></h2>${renderTable('Name', size.mean, frameworks, { decimals: 1 })}</div>`;
  return wrapPage({
    title: 'JS Framework Benchmark — Keyed Results Table',
    subtitle: `Official scoring &amp; color scale from krausest/js-framework-benchmark (<code>${esc(env.upstreamCommit)}</code>)`,
    env,
    maxWidth: 1020,
    snapshot: true,
    body,
  });
}

function renderChartSnapshotHtml(data) {
  const { env, frameworks, cpu, mem, size } = data;
  const runMem = mem.mean.rows.find((r) => r.bench.id === '22_run-memory');
  const brotli = size.mean.rows.find((r) => r.bench.id === '42_size-compressed');
  const body = `
    <div class="card">${renderGeomChart(frameworks, cpu.total.mean.geomMean, 'Slowdown Geometric Mean (Lower is Better)')}</div>
    <div class="two-col">
      ${runMem ? `<div class="card" style="margin-bottom:0">${renderMiniBar(frameworks, runMem, 'Run Memory (1,000 rows)', 'MB')}</div>` : ''}
      ${brotli ? `<div class="card" style="margin-bottom:0">${renderMiniBar(frameworks, brotli, 'Brotli Bundle Size', 'KB')}</div>` : ''}
    </div>
    <div class="card"><h2>CPU Operations Breakdown <span class="note">(ms, lower is better)</span></h2>${renderOpsGrid(frameworks, cpu.total.mean)}</div>`;
  return wrapPage({
    title: 'JS Framework Benchmark — Visual Comparison',
    subtitle: `Essor vs popular keyed frameworks · krausest/js-framework-benchmark (<code>${esc(env.upstreamCommit)}</code>)`,
    env,
    maxWidth: 980,
    snapshot: true,
    body,
  });
}

function renderMarkdown({ env, frameworks, cpu, mem, size }) {
  const header = `| Benchmark | ${frameworks.map((f) => f.label).join(' | ')} |`;
  const sep = `| --- | ${frameworks.map(() => '---:').join(' | ')} |`;
  const section = (data, decimals, showCI, gmLabel = 'geometric mean') => {
    const lines = data.rows.map(({ bench, cells }) => {
      const cols = cells.map((c) => {
        if (!c) return '—';
        const ci = showCI && Number.isFinite(c.ci) ? ` ± ${formatNum(c.ci, 1)}` : '';
        return `${formatNum(c.value, decimals)}${ci} (${c.factor.toFixed(2)})`;
      });
      return `| ${bench.label} | ${cols.join(' | ')} |`;
    });
    const gm = data.geomMean.map((g) =>
      Number.isFinite(g.value) ? `**${g.value.toFixed(2)}**` : '—',
    );
    return [header, sep, ...lines, `| **${gmLabel}** | ${gm.join(' | ')} |`].join('\n');
  };
  return `# JS Framework Benchmark — Keyed Popular Frameworks

- Upstream: \`krausest/js-framework-benchmark@${env.upstreamCommit}\`
- Browser: ${env.chromeVersion}
- CPU / Memory: ${env.cpu} · ${env.memory}
- OS / Node: ${env.os} · ${env.nodeVersion}
- Iterations: ${env.cpuIterations} CPU runs (official weights, lower is better)
- Generated: ${env.generatedAt}

![Benchmark Summary](./benchmark-summary.png)

## Duration in milliseconds (mean ± 95% CI, factor vs fastest)

${section(cpu.total.mean, 1, true, 'slowdown geometric mean')}

## Memory allocation in MBs (factor vs fastest)

${section(mem.mean, 2, false)}

## Size & First Paint (KB / ms, factor vs fastest)

${section(size.mean, 1, false)}
`;
}
