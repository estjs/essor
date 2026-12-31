import { spawnService, waitForUrl } from './process';
import { type ExampleApp, getExampleUrl } from './manifest';
import type { ChildProcess } from 'node:child_process';

/** Start the Node SSR example server separately from client-only Vite services. */
export async function startSsrService(apps: ExampleApp[]): Promise<ChildProcess[]> {
  const children: ChildProcess[] = [];
  for (const app of apps.filter((candidate) => candidate.kind === 'ssr')) {
    const child = spawnService('node', ['server.js', '--port', String(app.port)], {
      cwd: app.directory,
      name: `ssr:${app.name}`,
      env: process.env.E2E_USE_PREBUILT === '1' ? { NODE_ENV: 'production' } : undefined,
    });
    children.push(child);
    await waitForUrl(getExampleUrl(app.name));
  }
  return children;
}
