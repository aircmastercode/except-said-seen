// Recording an app EXPECT does not own: it is served through the proxy on app.localhost
// (same port as the studio) with the recorder injected.

import { test, expect, stopAndAnalyze, checksOf } from './fixtures.js';

test('an app on another origin is recorded through the proxy', async ({ page, expectApp }) => {
  // The demo shop also runs as a separate, uninstrumented app on its own port.
  const target = `http://localhost:${expectApp.config.shopPort}/`;
  const plain = await (await fetch(target)).text();
  expect(plain).not.toContain('__expect__');

  await page.goto(expectApp.url);
  await page.getByTestId('target-url').fill(target);
  await page.getByTestId('record-url').click();
  await expect(page.locator('.session')).toHaveAttribute('data-mode', 'recording');

  // The frame is on its own origin, served by the proxy.
  const frameSrc = await page.locator('.app-frame').getAttribute('src');
  expect(frameSrc).toBe(`http://app.localhost:${expectApp.config.port}/`);
  const shop = page.frameLocator('.app-frame');
  await shop.getByTestId('add-filter-coffee').click();
  await shop.getByTestId('add-filter-coffee').click();
  await expect(page.locator('.timeline .entry.step')).toHaveCount(3);

  await page.locator('.say-input').fill('cart count should be two');
  await page.locator('.say-input').press('Enter');
  await expect(page.locator('.timeline .entry.say .check.mismatch')).toBeVisible();

  // Requests the proxied app makes are seen too.
  await shop.getByTestId('cart-button').click();
  await shop.getByTestId('coupon').fill('NOPE');
  await shop.getByTestId('apply-coupon').click();
  await page.locator('.say-input').fill('I should see an error');
  await page.locator('.say-input').press('Enter');
  await expect(page.locator('.timeline .entry.say').nth(1).locator('.check.match')).toBeVisible();

  const id = /#\/s\/([\w-]+)/.exec(page.url())[1];
  const analysis = await stopAndAnalyze(expectApp, id);
  const checks = checksOf(analysis);
  expect(checks.map((c) => c.status)).toEqual(['mismatch', 'match']);
  expect(checks[1].verdict.seen).toContain('"NOPE" is not a valid coupon code');
  expect(analysis.observations.failedRequests[0]).toMatchObject({ method: 'GET', url: '/api/coupons/NOPE', status: 404 });
});
