import { type ChildProcess, spawn } from 'node:child_process';
import process from 'node:process';

export function spawnService(
  command: string,
  args: string[],
  options: { cwd: string; name: string; env?: NodeJS.ProcessEnv },
): ChildProcess {
  const child = spawn(command, args, {
    cwd: options.cwd,
    env: { ...process.env, ...options.env, E2E: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout?.on('data', (chunk) => process.stdout.write(`[${options.name}] ${chunk}`));
  child.stderr?.on('data', (chunk) => process.stderr.write(`[${options.name}] ${chunk}`));
  child.on('exit', (code, signal) => {
    if (code && code !== 0) {
      process.stderr.write(
        `[${options.name}] exited with code ${code}${signal ? ` (${signal})` : ''}\n`,
      );
    }
  });
  return child;
}

export async function waitForUrl(url: string, timeoutMs = 60_000): Promise<void> {
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    try {
      const response = await fetch(url);
      if (response.ok) return;
    } catch {
      // The service is still starting.
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`Timed out waiting for ${url}`);
}

export function stopServices(children: ChildProcess[]): void {
  for (const child of children) {
    if (!child.killed) child.kill('SIGTERM');
  }
}
