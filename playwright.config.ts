import process from 'node:process';
import { defineConfig, devices } from '@playwright/test';
import { E2E_READY_PORT } from './e2e/server/manifest';

export default defineConfig({
  testDir: 'e2e',
  testMatch: /\.spec\.ts$/,
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 1,
  workers: process.env.CI ? 1 : undefined,
  reporter: 'dot',
  use: {
    trace: 'on-first-retry',
    navigationTimeout: 30_000,
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
    },
    {
      name: 'mobile-chrome',
      use: { ...devices['Pixel 5'] },
      testIgnore: /hmr.*\.spec\.ts/,
    },
  ],
  webServer: {
    command: 'pnpm exec tsx e2e/server/web-server.ts',
    url: `http://127.0.0.1:${E2E_READY_PORT}/ready`,
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
  },
});
