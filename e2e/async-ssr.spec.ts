import { expect, expectHydrated, getExampleUrl, markServerRenderedNode, test } from './fixtures';

test.describe('async-ssr (renderToStringAsync + streaming + hydration)', () => {
  test('raw SSR HTML contains resolved data and never the Suspense fallback', async ({ page }) => {
    const response = await page.request.get(getExampleUrl('async-ssr'));
    expect(response.ok()).toBe(true);

    const html = await response.text();
    expect(html).toContain('Fetch data on the server');
    expect(html).toContain('Provide it after an await');
    expect(html).toContain('Hydrate the same markup on the client');
    expect(html).toContain('data-test="ssr-item"');
    expect(html).not.toContain('Loading…');
    expect(html).not.toContain('data-test="fallback"');
    expect(html).toContain('window.__ASYNC_SSR_DATA__');
  });

  test('renders readable HTML when JavaScript is disabled (no-JS baseline)', async ({
    browser,
  }) => {
    const context = await browser.newContext({ javaScriptEnabled: false });
    const page = await context.newPage();
    try {
      await page.goto(getExampleUrl('async-ssr'));
      await expect(page.locator('[data-test="example-root"]')).toBeVisible();
      await expect(page.locator('[data-test="ssr-item"]')).toHaveCount(3);
      await expect(page.locator('[data-test="counter"]')).toHaveText('0');
    } finally {
      await context.close();
    }
  });

  test('hydrates in place, reuses server DOM nodes, and stays interactive', async ({
    page,
    examplePage,
    assertNoConsoleErrors,
  }) => {
    await markServerRenderedNode(page, 'h1');
    await markServerRenderedNode(page, '[data-test="ssr-item"]');

    await examplePage('async-ssr');
    await expectHydrated(page, 'h1');
    await expectHydrated(page, '[data-test="ssr-item"]');

    await expect(page.locator('[data-test="ssr-item"]')).toHaveCount(3);
    await expect(page.locator('[data-test="counter"]')).toHaveText('0');

    await page.locator('[data-test="increment"]').click();
    await expect(page.locator('[data-test="counter"]')).toHaveText('1');
    await page.locator('[data-test="increment"]').click();
    await expect(page.locator('[data-test="counter"]')).toHaveText('2');

    await assertNoConsoleErrors();
  });

  test('streaming SSR replaces a Suspense boundary in the real browser', async ({ page }) => {
    const url = `${getExampleUrl('async-ssr')}/stream`;
    await page.goto(url, { waitUntil: 'commit' });

    await expect(page.locator('[data-test="stream-fallback"]')).toHaveText(
      'Loading streamed boundary',
    );
    await expect(page.locator('[data-test="stream-content"]')).toHaveText(
      'Streamed boundary content',
      { timeout: 10_000 },
    );
    await expect(page.locator('[data-test="stream-fallback"]')).toHaveCount(0);
  });
});
