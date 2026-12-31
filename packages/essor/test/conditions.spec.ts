// @vitest-environment node
import { spawnSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const entryCheck = `
  import * as esm from 'essor';
  import * as server from 'essor/server';
  import { createRequire } from 'node:module';
  const required = createRequire(import.meta.url)('essor');
  const requiredServer = createRequire(import.meta.url)('essor/server');
  if (esm.signal !== required.signal || server.signal !== requiredServer.signal) process.exit(1);
  if (server.signal !== esm.signal || typeof server.renderToString !== 'function') process.exit(2);
  console.log(JSON.stringify({ entry: import.meta.resolve('essor'), server: import.meta.resolve('essor/server') }));
`;

function runEntryCheck(conditions: string[] = []): { entry: string; server: string } {
  const result = spawnSync(
    process.execPath,
    [...conditions, '--input-type=module', '--eval', entryCheck],
    { cwd: packageRoot, encoding: 'utf8' },
  );
  if (result.status !== 0) {
    throw new Error(result.stderr || `Entry check exited with ${result.status}`);
  }
  return JSON.parse(result.stdout.trim()) as { entry: string; server: string };
}

describe('essor package conditions', () => {
  it('resolves default and development builds while sharing one runtime per condition', () => {
    const production = runEntryCheck();
    const development = runEntryCheck(['--conditions=development']);

    expect(production.entry).toMatch(/\/dist\/essor\.js$/);
    expect(production.server).toMatch(/\/dist\/server\.js$/);
    expect(development.entry).toMatch(/\/dist\/essor\.dev\.js$/);
    expect(development.server).toMatch(/\/dist\/server\.dev\.js$/);
  });
});
