// The studio, as someone opening it for the first time would use it.

import { test, expect } from './fixtures.js';

test('the main screen works with no keys set', async ({ page, expectApp }) => {
  await page.goto(expectApp.url);
  await expect(page.locator('h1')).toContainText('Said');
  await expect(page.locator('h1')).toContainText('Seen');
  await expect(page.getByTestId('run-demo')).toBeVisible();
  // Optional integrations say so instead of failing.
  await expect(page.locator('.status-list')).toContainText('Wispr Flow API');
  await expect(page.locator('.status-list .state', { hasText: 'key not set' })).toHaveCount(2);
  // The demo shop's source was X-rayed at start-up.
  await expect(page.locator('.xray-card')).toContainText('Tapri demo shop');
});

test('the guided demo records, judges and reports - then a re-run on the fixed build goes green', async ({ page, expectApp }) => {
  // The shop under test throws on purpose (that is one of its bugs); the studio itself must not.
  const studioErrors = [];
  page.on('pageerror', (e) => { if (!/reading 'id'/.test(e.message)) studioErrors.push(e.message); });

  await page.goto(expectApp.url);
  await page.getByTestId('run-demo').click();

  // While it runs: the shop is in the frame and expectations appear in the timeline.
  await expect(page.locator('.session')).toHaveAttribute('data-mode', 'recording');
  await expect(page.frameLocator('.app-frame').getByTestId('cart-count')).toBeVisible();
  await expect(page.locator('.timeline .entry.say').first()).toBeVisible({ timeout: 30_000 });

  // When it finishes it stops itself and shows the report.
  await expect(page.locator('.session')).toHaveAttribute('data-mode', 'review', { timeout: 90_000 });
  await expect(page.locator('.report-head h1')).toContainText('"Cart count" badge shows 1 instead of 2');
  await expect(page.locator('.report-head .pill.mismatch')).toContainText('5');
  await expect(page.locator('.report-head .pill.match')).toContainText('1');

  const headings = await page.locator('.cards .card h3').allTextContents();
  expect(headings).toEqual([
    '"Cart count" badge shows 1 instead of 2',
    '"Cart total" shows 290 instead of 270',
    '"Place order" button is enabled - expected disabled',
    'No error message appeared - instead a success message appeared: "Order placed!"',
    'A success message appeared: "Order placed!"',
    '"Cart total" is ₹300'
  ]);

  // Suspect code from the X-ray points at the real bugs.
  const first = page.locator('.cards .card').first();
  await expect(first.locator('.suspect-head code').nth(1)).toHaveText('public/js/cart-count.js:2');
  await expect(first.locator('.excerpt').nth(1)).toContainText('return cart.lines.length;');
  const disabled = page.locator('.cards .card', { hasText: 'expected disabled' });
  await expect(disabled.locator('.excerpt').first()).toContainText('button.disabled = !form.checkValidity;');
  await expect(disabled.locator('.claim')).toContainText('The order can only be placed once every required field is filled in correctly.');

  // Steps and exports.
  await expect(page.locator('.steps > li')).toHaveCount(12);
  await expect(page.locator('.steps > li').nth(2)).toContainText('Click "Add to cart" button in "Masala Chai"');
  await expect(page.locator('.export-code')).toContainText('## Steps to reproduce');
  await page.locator('.exports .tabs button', { hasText: 'Playwright test' }).click();
  await expect(page.locator('.export-code')).toContainText("await page.getByTestId('add-masala-chai').click();");
  await expect(page.locator('.export-code')).toContainText('toBeDisabled');

  // "The developer deployed a fix": re-run the same steps and expectations against it.
  await page.getByRole('button', { name: 'Re-run against the fixed build' }).click();
  await expect(page.locator('.session')).toHaveAttribute('data-mode', 'recording');
  await expect(page.locator('.session')).toHaveAttribute('data-mode', 'review', { timeout: 90_000 });
  await expect(page.locator('.compare-headline')).toHaveText('All 5 mismatches are fixed: every expectation now matches.');
  await expect(page.locator('.report-head .pill.match')).toContainText('6');
  await expect(page.locator('.report-head .pill.mismatch')).toHaveCount(0);

  // The shop goes back to the released (buggy) build afterwards.
  const build = await expectApp.api('/shop/api/build');
  expect(build.build).toBe('buggy');
  expect(studioErrors).toEqual([]);
});

test('a new recording of the demo shop starts on the released build, even after "Deploy the fix"', async ({ page, expectApp }) => {
  await page.goto(expectApp.url);
  await page.getByTestId('record-demo').click();
  let shop = page.frameLocator('.app-frame');
  await shop.getByTestId('switch-build').click();                 // "Deploy the fix (v1.4.3)" in the shop's footer
  await expect(shop.getByTestId('build-version')).toHaveText('v1.4.3');
  await page.getByRole('button', { name: 'Stop and build the report' }).click();
  await expect(page.locator('.session')).toHaveAttribute('data-mode', 'review');

  // The shop remembers that choice in a cookie; a new recording must not inherit it.
  await page.goto(expectApp.url);
  await page.getByTestId('record-demo').click();
  shop = page.frameLocator('.app-frame');
  await expect(shop.getByTestId('build-version')).toHaveText('v1.4.2');
  await shop.getByTestId('add-masala-chai').click();
  await shop.getByTestId('add-masala-chai').click();
  await page.locator('.say-input').fill('the cart count should be two');
  await page.locator('.say-input').press('Enter');
  await expect(page.locator('.timeline .entry.say .check.mismatch')).toBeVisible();
  await page.getByRole('button', { name: 'Stop and build the report' }).click();
});

test('typing an expectation in the side panel checks it against the app in the frame', async ({ page, expectApp }) => {
  await page.goto(expectApp.url);
  await page.getByTestId('record-demo').click();
  const shop = page.frameLocator('.app-frame');
  await shop.getByTestId('add-samosa').click();
  await expect(page.locator('.timeline .entry.step')).toHaveCount(2);

  const input = page.locator('.say-input');
  await input.fill('the cart count should be 1');
  await expect(page.locator('.understood')).toContainText('"cart count" is 1');
  await input.press('Enter');
  const entry = page.locator('.timeline .entry.say').first();
  await expect(entry.locator('.check.match')).toBeVisible();
  await expect(entry).toContainText('"Cart count" badge shows 1');

  // A mis-heard sentence can be fixed in place, and is judged again.
  await entry.getByTitle('Fix what was heard').click();
  await page.locator('.say-edit').fill('the cart count should be 3');
  await page.locator('.say-edit').press('Enter');
  await expect(page.locator('.timeline .entry.say .check.mismatch')).toBeVisible();

  // Tapping Ctrl opens the dictation field in the app even when the focus is out here in the
  // panel; text that then arrives as one paste (dictation) is added without another keypress.
  await page.locator('.tabs button', { hasText: 'Timeline' }).click();
  await page.keyboard.press('Control');
  const capture = shop.locator('expect-hud textarea');
  await expect(capture).toBeFocused();
  await page.evaluate(() => navigator.clipboard.writeText('The samosa button should say add to cart'));
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+V' : 'Control+V');
  await expect(page.locator('.timeline .entry.say').nth(1).locator('.check.match')).toBeVisible();
  await expect(page.locator('.timeline .entry.say').nth(1)).toContainText('Dictated');

  // With the focus out here in the studio and no field selected, dictation is caught as well.
  await page.locator('.tabs button', { hasText: 'Timeline' }).click();
  await page.evaluate(() => navigator.clipboard.writeText('The cart count should be one.'));
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+V' : 'Control+V');
  await expect(page.locator('.timeline .entry.say').nth(2).locator('.check.match')).toBeVisible();
  await expect(page.locator('.timeline .entry.say').nth(2)).toContainText('Dictated');

  // "This" still means what the mouse is over in the app, even when the dictation lands out here.
  await shop.getByTestId('cart-count').hover();
  await page.locator('.tabs button', { hasText: 'Timeline' }).focus();
  await page.evaluate(() => navigator.clipboard.writeText('This should say five.'));
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+V' : 'Control+V');
  await expect(page.locator('.timeline .entry.say').nth(3)).toContainText('"Cart count" badge shows 1');

  // The app fills the window while recording by hand (no run bar above it).
  const frame = await page.locator('.app-frame').boundingBox();
  const viewport = page.viewportSize();
  expect(frame.height).toBeGreaterThan(viewport.height * 0.8);
  await expect(page.locator('.composer')).toContainText('Voice is Wispr Flow');

  await page.getByRole('button', { name: 'Stop and build the report' }).click();
  await expect(page.locator('.session')).toHaveAttribute('data-mode', 'review');
  await expect(page.locator('.report-head h1')).toHaveText('"Cart count" badge shows 1 instead of 3 (+1 more)');
});
