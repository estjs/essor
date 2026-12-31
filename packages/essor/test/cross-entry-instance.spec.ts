import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// Cross-entry shared-instance regression.
//
// `provide`/`inject` scope and the reactive scheduler are module-level state in
// @estjs/template / @estjs/signals. The client `essor` entry re-exports them and
// the `essor/server` shim reaches the same packages; pnpm dedupes both to one
// copy, so `provide` (essor) and `renderToStringAsync` (essor/server) share one
// scope. If either entry inlined a private runtime copy, `inject` would read a
// different scope than `provide` wrote. Tests run against the BUILT entries.

const here = dirname(fileURLToPath(import.meta.url));
const clientEntry = join(here, '../dist/essor.js');
const serverEntry = join(here, '../dist/server.js');
const built = existsSync(clientEntry) && existsSync(serverEntry);

// These suites exercise BUILT artifacts on purpose (dist/ + server/ shims).
// In CI the build always runs before tests, so missing artifacts there mean
// the pipeline order broke — fail loudly instead of silently skipping.
// Locally, a missing build only degrades coverage: warn and skip so editing
// src/ stays testable without a rebuild (unit tests resolve src via alias).
function requireBuiltArtifacts(label: string, ok: boolean): void {
  if (ok) return;
  if (process.env.CI) {
    it('requires built artifacts in CI', () => {
      expect(
        ok,
        `${label}: dist artifacts missing — CI must run \`pnpm run build\` before tests`,
      ).toBe(true);
    });
  } else {
    console.warn(`[cross-entry-instance] ${label} SKIPPED: run \`pnpm run build\` to enable`);
  }
}

requireBuiltArtifacts('essor ESM cross-entry suite', built);

type ClientModule = typeof import('../src/index');
type ServerModule = typeof import('../src/server');

const loadClient = async (): Promise<ClientModule> =>
  (await import(clientEntry)) as unknown as ClientModule;
const loadServer = async (): Promise<ServerModule> =>
  (await import(serverEntry)) as unknown as ServerModule;

describe.skipIf(!built)(
  'essor: provide/inject across the client (essor) / SSR (essor/server) boundary',
  () => {
    it('provide() (from essor) is visible to inject() under renderToStringAsync (from essor/server)', async () => {
      const { provide, inject } = await loadClient();
      const { renderToStringAsync, unsafeHTML } = await loadServer();
      const key = Symbol('page-data');

      // Bare component strings are escaped by default (XSS hardening);
      // hand-written raw HTML must opt in via unsafeHTML().
      const Child = () => unsafeHTML(`<i>${inject(key, 'MISSING')}</i>`);
      const html = await renderToStringAsync(() => {
        provide(key, 'SHARED');
        return Child();
      });

      expect(html).toBe('<i>SHARED</i>');
    });

    it('resolves a nested provide/inject hierarchy', async () => {
      const { provide, inject } = await loadClient();
      const { renderToStringAsync, unsafeHTML } = await loadServer();
      const themeKey = Symbol('theme');
      const userKey = Symbol('user');

      const Deep = () =>
        unsafeHTML(`<p>${inject(themeKey, 'no-theme')}:${inject(userKey, 'no-user')}</p>`);
      const Middle = () => {
        provide(userKey, 'alice');
        return Deep();
      };
      const Root = () => {
        provide(themeKey, 'dark');
        return Middle();
      };

      expect(await renderToStringAsync(Root)).toBe('<p>dark:alice</p>');
    });

    it('falls back to the default when no value is provided', async () => {
      const { inject } = await loadClient();
      const { renderToStringAsync, unsafeHTML } = await loadServer();
      const key = Symbol('missing');
      expect(await renderToStringAsync(() => unsafeHTML(`<i>${inject(key, 'DEFAULT')}</i>`))).toBe(
        '<i>DEFAULT</i>',
      );
    });

    it('isolates scope between sequential renders (no leak across pages)', async () => {
      const { provide, inject } = await loadClient();
      const { renderToStringAsync, unsafeHTML } = await loadServer();
      const key = Symbol('isolated');

      const Reader = () => unsafeHTML(`<i>${inject(key, 'none')}</i>`);
      const WithProvider = () => {
        provide(key, 'provided');
        return Reader();
      };

      expect(await renderToStringAsync(WithProvider)).toBe('<i>provided</i>');
      expect(await renderToStringAsync(Reader)).toBe('<i>none</i>');
    });

    it('reads a signal created via essor during SSR from essor/server (shared reactivity)', async () => {
      const { signal } = await loadClient();
      const { renderToStringAsync, unsafeHTML } = await loadServer();
      const count = signal(41);
      expect(await renderToStringAsync(() => unsafeHTML(`<b>${count.value + 1}</b>`))).toBe(
        '<b>42</b>',
      );
    });

    it('shares the signals instance between essor and essor/server', async () => {
      const client = await loadClient();
      const server = (await loadServer()) as Record<string, unknown>;
      expect(server.signal).toBe(client.signal);
      expect(server.isSignal).toBe(client.isSignal);
      expect(typeof server.renderToStringAsync).toBe('function');
    });

    it('uses request-scoped hydration keys from the shared client runtime', async () => {
      const { getHydrationKey } = await loadClient();
      const { renderToStringAsync, unsafeHTML } = await loadServer();
      const Page = () => unsafeHTML(`<i>${getHydrationKey()}:${getHydrationKey()}</i>`);

      const first = await renderToStringAsync(Page);
      const second = await renderToStringAsync(Page);

      expect(first).toBe('<i>0:1</i>');
      expect(second).toBe(first);
    });
  },
);
