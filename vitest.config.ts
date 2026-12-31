import path from 'node:path';
import { defineConfig } from 'vitest/config';

const root = import.meta.dirname;

export default defineConfig({
  define: {
    __BROWSER__: JSON.stringify(true),
    __VERSION__: JSON.stringify('0.0.0'),
  },

  test: {
    coverage: {
      provider: 'v8',
      reporter: ['text', 'json', 'html'],
      include: ['packages/*/src/**'],
      exclude: [
        '**/scripts/**',
        '**/benchmark/**',
        '**/playground/**',
        '**/examples/**',
        '**/*.d.ts',
        '**/node_modules/**',
        '**/e2e/**',
        '**/dist/**',
      ],
      thresholds: {
        statements: 95,
        branches: 90,
        functions: 98.5,
        lines: 97,
      },
    },
    globals: true,
    environment: 'jsdom',
    watch: false,
    include: ['packages/*/test/**/*.spec.ts'],
    exclude: ['**/node_modules/**', '**/dist/**', '**/e2e/**', '**/.cache/**'],
    setupFiles: [path.resolve(root, 'test/setup.ts')],
    execArgv: ['--expose-gc'],
  },
});
