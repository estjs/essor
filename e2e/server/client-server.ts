import { spawnService, waitForUrl } from './process';
import { type ExampleApp, getExampleUrl } from './manifest';
import type { ChildProcess } from 'node:child_process';

/** Start client-only example servers separately from SSR. */
export async function startClientService(apps: ExampleApp[]): Promise<ChildProcess[]> {
  const children: ChildProcess[] = [];
  for (const app of apps.filter((candidate) => candidate.kind === 'client')) {
    const args =
      process.env.E2E_USE_PREBUILT === '1'
        ? [
            'exec',
            'vite',
            'preview',
            '--host',
            '127.0.0.1',
            '--port',
            String(app.port),
            '--strictPort',
          ]
        : ['exec', 'vite', '--host', '127.0.0.1', '--port', String(app.port), '--strictPort'];
    const child = spawnService('pnpm', args, { cwd: app.directory, name: `client:${app.name}` });
    children.push(child);
    await waitForUrl(getExampleUrl(app.name));
  }
  return children;
}
