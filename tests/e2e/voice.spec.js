// The voice HUD inside the app under test.
//
// Wispr Flow delivers dictation by pasting into the focused text field, so the tests below
// use a real clipboard paste (Cmd/Ctrl+V): the browser cannot tell the two apart.

import { test, expect, recordShop, stopAndAnalyze, checksOf } from './fixtures.js';

const PASTE = process.platform === 'darwin' ? 'Meta+V' : 'Control+V';

async function copy(page, text) {
  await page.evaluate((t) => navigator.clipboard.writeText(t), text);
}

test('tapping Ctrl arms the capture field; typing and Enter adds an expectation', async ({ page, expectApp }) => {
  const session = await recordShop(page, expectApp);
  await page.getByTestId('add-masala-chai').click();
  const capture = page.locator('expect-hud textarea');
  await expect(capture).toBeHidden();

  await page.keyboard.press('Control');
  await expect(capture).toBeFocused();
  await page.keyboard.type('the cart count should be 1');
  await page.keyboard.press('Enter');

  await expect(capture).toBeHidden();
  await expect(page.locator('expect-hud .verdict')).toHaveAttribute('data-status', 'match');
  await expect(page.locator('expect-hud .verdict .seen')).toContainText('"Cart count" badge shows 1');

  const checks = checksOf(await stopAndAnalyze(expectApp, session.id));
  expect(checks).toHaveLength(1);
  expect(checks[0]).toMatchObject({ said: 'the cart count should be 1', source: 'typed', status: 'match' });
});

test('dictation that lands as a paste is added on its own, and focus goes back to the app', async ({ page, expectApp }) => {
  const session = await recordShop(page, expectApp);
  await page.getByTestId('add-masala-chai').click();
  await page.getByTestId('add-masala-chai').click();
  // The reporter was in the search box before speaking.
  await page.getByTestId('search').focus();

  await page.keyboard.press('Control');
  await expect(page.locator('expect-hud textarea')).toBeFocused();
  await copy(page, 'I expect the cart count to be two.');
  await page.keyboard.press(PASTE);

  // No Enter: a pasted sentence commits itself.
  await expect(page.locator('expect-hud .verdict')).toHaveAttribute('data-status', 'mismatch');
  await expect(page.locator('expect-hud .verdict .seen')).toContainText('"Cart count" badge shows 1');
  await expect(page.getByTestId('search')).toBeFocused();
  await expect(page.getByTestId('search')).toHaveValue('');

  const checks = checksOf(await stopAndAnalyze(expectApp, session.id));
  expect(checks[0]).toMatchObject({ said: 'I expect the cart count to be two.', source: 'dictation', status: 'mismatch' });
});

test('a dictated sentence starting with "expect" is taken by EXPECT even when an app field has focus', async ({ page, expectApp }) => {
  const session = await recordShop(page, expectApp);
  await page.getByTestId('add-samosa').click();
  const search = page.getByTestId('search');
  await search.focus();

  await copy(page, 'Expect the cart count to be one');
  await page.keyboard.press(PASTE);
  await expect(page.locator('expect-hud .verdict')).toHaveAttribute('data-status', 'match');
  await expect(search).toHaveValue('');          // the app's field was left alone

  // Anything else pasted into the app's field is the app's business.
  await copy(page, 'Samosa');
  await page.keyboard.press(PASTE);
  await expect(search).toHaveValue('Samosa');
  await page.keyboard.press('Tab');                // leaving the field completes the typing step
  await page.waitForTimeout(400);

  const analysis = await stopAndAnalyze(expectApp, session.id);
  expect(checksOf(analysis).map((c) => c.said)).toEqual(['Expect the cart count to be one']);
  expect(analysis.steps.map((s) => s.text)).toEqual([
    `Open ${expectApp.url}/shop/?fresh=1`,
    'Click "Add to cart" button in "Samosa (2 pc)"',
    'Type "Samosa" into "Search the menu" search field'
  ]);
});

test('a dictated "expect ..." sentence is taken when nothing on the page has focus', async ({ page, expectApp }) => {
  const session = await recordShop(page, expectApp);
  await page.getByTestId('add-samosa').click();
  await page.evaluate(() => document.activeElement && document.activeElement.blur());
  await copy(page, 'Expect the cart count to be one');
  await page.keyboard.press(PASTE);
  await expect(page.locator('expect-hud .verdict')).toHaveAttribute('data-status', 'match');
  const [check] = checksOf(await stopAndAnalyze(expectApp, session.id));
  expect(check).toMatchObject({ said: 'Expect the cart count to be one', source: 'dictation', status: 'match' });
});

test('with no text field focused, a dictated sentence needs neither the Ctrl tap nor the word "expect"', async ({ page, expectApp }) => {
  const session = await recordShop(page, expectApp);
  await page.getByTestId('add-samosa').click();            // the focus is on a button now, not on a text field
  await copy(page, 'The cart count should be one.');
  await page.keyboard.press(PASTE);
  await expect(page.locator('expect-hud .verdict')).toHaveAttribute('data-status', 'match');

  // In one of the app's own text fields, the same kind of sentence belongs to the app.
  const search = page.getByTestId('search');
  await search.focus();
  await copy(page, 'The cart count should be two.');
  await page.keyboard.press(PASTE);
  await expect(search).toHaveValue('The cart count should be two.');

  const checks = checksOf(await stopAndAnalyze(expectApp, session.id));
  expect(checks.map((c) => [c.said, c.source, c.status])).toEqual([['The cart count should be one.', 'dictation', 'match']]);
});

test('voice is Wispr Flow only: with no Wispr Flow API key, holding Option starts no other recogniser', async ({ page, expectApp }) => {
  await recordShop(page, expectApp);
  await expect(page.locator('expect-hud .hint')).toContainText('speak with Wispr Flow');
  await expect(page.locator('expect-hud .hint')).not.toContainText('Option');
  await page.keyboard.down('Alt');
  await page.waitForTimeout(500);
  await expect(page.locator('expect-hud .hud')).not.toHaveAttribute('data-state', 'listening');
  await page.keyboard.up('Alt');
});

test('Escape cancels an armed capture and restores focus; typing in the HUD is never recorded as an app action', async ({ page, expectApp }) => {
  const session = await recordShop(page, expectApp);
  const search = page.getByTestId('search');
  await search.focus();
  await page.keyboard.press('Control');
  await page.keyboard.type('never mind');
  await page.keyboard.press('Escape');
  await expect(page.locator('expect-hud textarea')).toBeHidden();
  await expect(search).toBeFocused();

  const analysis = await stopAndAnalyze(expectApp, session.id);
  expect(analysis.items).toHaveLength(0);
  expect(analysis.steps.map((s) => s.type)).toEqual(['open']);
});

test('"this" means the element under the pointer', async ({ page, expectApp }) => {
  const session = await recordShop(page, expectApp);
  await page.getByTestId('add-masala-chai').click();
  await page.getByTestId('cart-count').hover();
  await page.keyboard.press('Control');
  await page.keyboard.type('this should say 2');
  await page.keyboard.press('Enter');
  await expect(page.locator('expect-hud .verdict')).toHaveAttribute('data-status', 'mismatch');

  const [check] = checksOf(await stopAndAnalyze(expectApp, session.id));
  expect(check.verdict.element.sel).toBe('[data-testid="cart-count"]');
  expect(check.verdict.seen).toContain('shows 1');
});
