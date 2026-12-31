import { type ConsoleMessage, type Page, test as base, expect } from '@playwright/test';
import { type ExampleName, getExamplePort, getExampleUrl } from './server/manifest';

type ConsoleAssertionOptions = {
  ignorePatterns?: RegExp[];
};

type TestFixtures = {
  examplePage: (name: ExampleName, path?: string) => Promise<void>;
  assertNoConsoleErrors: (options?: ConsoleAssertionOptions) => Promise<void>;
};

export async function waitForPageReady(page: Page) {
  await page.waitForLoadState('domcontentloaded');
  await expect(page.locator('[data-test="example-root"]')).toBeVisible();
}

/**
 * Tag the first server-rendered match of `selector` with an expando before
 * client hydration runs; call `expectHydrated` after load to prove DOM reuse.
 */
export async function markServerRenderedNode(page: Page, selector: string) {
  await page.addInitScript((sel: string) => {
    const mark = () => {
      const el = document.querySelector(sel);
      if (el) {
        (el as unknown as Record<string, boolean>).__ssr_reused = true;
        return true;
      }
      return false;
    };
    if (!mark()) {
      const observer = new MutationObserver(() => {
        if (mark()) observer.disconnect();
      });
      observer.observe(document, { childList: true, subtree: true });
    }
  }, selector);
}

export async function expectHydrated(page: Page, selector: string) {
  const isReused = await page.evaluate((sel: string) => {
    const el = document.querySelector(sel);
    return el ? (el as unknown as Record<string, boolean>).__ssr_reused === true : false;
  }, selector);
  expect(isReused).toBe(true);
}

export const test = base.extend<TestFixtures>({
  examplePage: async ({ page }, use) => {
    await use(async (name, path = '') => {
      await page.goto(`${getExampleUrl(name)}${path}`);
      await waitForPageReady(page);
    });
  },

  assertNoConsoleErrors: async ({ page }, use) => {
    const issues: string[] = [];

    const onConsole = (message: ConsoleMessage) => {
      if (message.type() === 'error') {
        issues.push(`[console:${message.type()}] ${message.text()}`);
      }
    };
    const onPageError = (error: Error) => {
      issues.push(`[pageerror] ${error.message}`);
    };

    page.on('console', onConsole);
    page.on('pageerror', onPageError);

    // eslint-disable-next-line require-await
    await use(async ({ ignorePatterns = [] } = {}) => {
      const unexpected = issues.filter(
        (issue) => !ignorePatterns.some((pattern) => pattern.test(issue)),
      );
      expect(unexpected).toEqual([]);
    });

    page.off('console', onConsole);
    page.off('pageerror', onPageError);
  },
});

export { expect, getExamplePort, getExampleUrl, type Page };
