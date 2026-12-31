import { afterEach, vi } from 'vitest';
import { setupConsoleMatchers } from 'vitest-plugin-console';

// Define as a runtime global (not Vite `define`) so production-env tests can stub __DEV__ = false.
(globalThis as { __DEV__?: boolean }).__DEV__ = true;

setupConsoleMatchers({
  trackError: false,
  failOnUnasserted: false,
  silent: true,
});

afterEach(() => {
  vi.restoreAllMocks();
});
