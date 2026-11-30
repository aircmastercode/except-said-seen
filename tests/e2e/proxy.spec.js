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

  // The studio has moved to the app's own origin, so the app in its frame is same-origin with
  // it: cookies, logins and storage behave as they do in a tab of their own.
  const here = new URL(page.url());
  expect(here.origin).toBe(`http://app.localhost:${expectApp.config.port}`);
  expect(here.pathname).toBe('/__expect__/studio/');
  expect(await page.locator('.app-frame').getAttribute('src')).toBe('/');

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

  // A cookie the app sets is sent back on its next page load. (In a frame on another site the
  // browser would withhold it, and anything behind a login would stop working.)
  await expect(shop.getByTestId('build-version')).toHaveText('v1.4.2');
  await shop.getByTestId('switch-build').click();
  await expect(shop.getByTestId('build-version')).toHaveText('v1.4.3');

  const id = /#\/s\/([\w-]+)/.exec(page.url())[1];
  const analysis = await stopAndAnalyze(expectApp, id);
  const checks = checksOf(analysis);
  expect(checks.map((c) => c.status)).toEqual(['mismatch', 'match']);
  expect(checks[1].verdict.seen).toContain('"NOPE" is not a valid coupon code');
  expect(analysis.observations.failedRequests[0]).toMatchObject({ method: 'GET', url: '/api/coupons/NOPE', status: 404 });

  // The report and the exported test name the app's own address, not the proxy's.
  expect(analysis.steps[0].text).toBe(`Open ${target}`);
  const spec = await expectApp.api(`/api/sessions/${id}/test.spec.ts`);
  expect(spec).toContain(`const BASE = process.env.EXPECT_BASE_URL ?? 'http://localhost:${expectApp.config.shopPort}';`);
  expect(spec).not.toContain('app.localhost');

  // Leaving the recording goes back to the studio's own origin.
  await page.getByRole('link', { name: 'New recording' }).click();
  await expect(page.getByTestId('run-demo')).toBeVisible();
  expect(new URL(page.url()).origin).toBe(expectApp.url);
});

test('a finished proxied recording can be re-run from the report', async ({ page, expectApp }) => {
  const target = `http://localhost:${expectApp.config.shopPort}/`;
  await page.goto(expectApp.url);
  await page.getByTestId('target-url').fill(target);
  await page.getByTestId('record-url').click();
  await expect(page.locator('.session')).toHaveAttribute('data-mode', 'recording');
  const shop = page.frameLocator('.app-frame');
  await shop.getByTestId('add-samosa').click();
  await shop.getByTestId('add-samosa').click();
  await page.locator('.say-input').fill('the cart count should be 2');
  await page.locator('.say-input').press('Enter');
  await expect(page.locator('.timeline .entry.say .check.mismatch')).toBeVisible();
  await page.getByRole('button', { name: 'Stop and build the report' }).click();
  await expect(page.locator('.session')).toHaveAttribute('data-mode', 'review');

  // Open the report from the studio's own origin, as someone coming back to it later would.
  const id = /#\/s\/([\w-]+)/.exec(page.url())[1];
  await page.goto(`${expectApp.url}/#/s/${id}`);
  await expect(page.locator('.report-head h1')).toHaveText('"Cart count" badge shows 1 instead of 2');

  await page.getByRole('button', { name: 'Re-run this recording' }).click();
  await expect(page.locator('.session')).toHaveAttribute('data-mode', 'recording');
  await expect(page.locator('.session')).toHaveAttribute('data-mode', 'review', { timeout: 60_000 });
  await expect(page.locator('.compare-headline')).toHaveText('0 of 1 mismatches fixed, 1 still failing.');
  await expect(page.locator('.steps > li')).toHaveCount(3);
});
