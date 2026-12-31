import path from 'node:path';
import process from 'node:process';

export type ExampleName = 'todo-mvc' | 'async-ssr' | 'transition' | 'hmr';

export type ExampleApp = {
  name: ExampleName;
  port: number;
  kind: 'client' | 'ssr';
  directory: string;
};

const examplesRoot = path.resolve(process.cwd(), 'examples');
const portOffset = Number(process.env.E2E_PORT_OFFSET || 0);
const examplePort = (port: number) => port + (Number.isFinite(portOffset) ? portOffset : 0);

export const EXAMPLE_APPS: readonly ExampleApp[] = [
  {
    name: 'todo-mvc',
    port: examplePort(4301),
    kind: 'client',
    directory: path.join(examplesRoot, 'todo-mvc'),
  },
  {
    name: 'async-ssr',
    port: examplePort(4302),
    kind: 'ssr',
    directory: path.join(examplesRoot, 'async-ssr'),
  },
  {
    name: 'transition',
    port: examplePort(4303),
    kind: 'client',
    directory: path.join(examplesRoot, 'transition'),
  },
  {
    name: 'hmr',
    port: examplePort(4304),
    kind: 'client',
    directory: path.join(examplesRoot, 'hmr'),
  },
];

export const E2E_READY_PORT = examplePort(4399);

export function getExample(name: ExampleName): ExampleApp {
  const app = EXAMPLE_APPS.find((candidate) => candidate.name === name);
  if (!app) throw new Error(`Unknown example: ${name}`);
  return app;
}

export function getExamplePort(name: ExampleName): number {
  return getExample(name).port;
}

export function getExampleUrl(name: ExampleName): string {
  return `http://127.0.0.1:${getExample(name).port}`;
}

export function getSelectedExamples(): ExampleApp[] {
  const raw = process.env.E2E_EXAMPLES?.trim();
  if (!raw) return [...EXAMPLE_APPS];
  const requested = new Set(
    raw
      .split(',')
      .map((value) => value.trim())
      .filter(Boolean),
  );
  return EXAMPLE_APPS.filter((app) => requested.has(app.name));
}
