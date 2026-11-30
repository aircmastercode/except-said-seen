// The seeded bugs the guided demo does not visit (search, a crash, a stale summary), each caught
// by saying the obvious thing - in English or Hinglish - and each confirmed gone on the fixed build.

import { test, expect, startExpect, recordShop, say, stopAndAnalyze, checksOf } from './fixtures.js';

async function flow(page, instance, { closeDialog }) {
  const session = await recordShop(page, instance);
  await page.getByTestId('search').fill('chai');                 // bug 6: search is case-sensitive
  await say(page, 'I should see Masala Chai');
  await say(page, 'there should be 1 result');
  await page.getByTestId('search').fill('');
  await page.getByTestId('details-bun-maska').click();           // bug 7: no ingredients -> exception
  await say(page, 'I should see a dialog');
  await say(page, 'no console errors');
  if (closeDialog) await page.getByTestId('dialog-close').click();
  await page.getByTestId('add-masala-chai').click();
  await page.getByTestId('add-samosa').click();
  await say(page, 'cart count do hona chahiye');                 // "the cart count should be two"
  await page.getByTestId('cart-button').click();
  await say(page, 'cart mein do items hone chahiye');            // "there should be two items in the cart"
  await page.getByTestId('remove-samosa').click();               // bug 5: the summary is not redrawn
  await say(page, 'the total should go down');
  await say(page, 'the total should be 150 rupees');
  return stopAndAnalyze(instance, session.id);
}

test('search, crash and stale-summary bugs are caught; Hinglish is understood', async ({ page, expectApp }) => {
  const analysis = await flow(page, expectApp, { closeDialog: false });
  const checks = checksOf(analysis);
  expect(checks.map((c) => `${c.status}: ${c.verdict.seen.replace(/ \(\+[\d.]+s after[^)]*\)/, '')}`)).toEqual([
    'mismatch: "Masala Chai" heading is not on the page. The page says "Nothing on the menu matches that"',
    'mismatch: None found. The page says "Nothing on the menu matches that"',
    'mismatch: No dialog appeared',
    'mismatch: 1 console error: "Uncaught TypeError: Cannot read properties of undefined (reading \'join\')"',
    'match: "Cart count" badge shows 2',
    'match: 2 found in "Your cart": "Cart line masala chai", "Cart line samosa"',
    'mismatch: "Cart total" stayed at 240',
    'mismatch: "Cart total" shows "₹240"'
  ]);
  expect(analysis.items.filter((it) => it.lang === 'hinglish').map((it) => it.normalized)).toEqual(['cart count should be 2', 'there should be 2 items in cart']);

  // Steps read the way a person would write them.
  expect(analysis.steps.map((s) => s.text.replace(/^Open .*/, 'Open the shop'))).toEqual([
    'Open the shop',
    'Type "chai" into "Search the menu" search field',
    'Clear "Search the menu" search field',
    'Click "Details for Bun Maska" button',
    'Click "Add to cart" button in "Masala Chai"',
    'Click "Add to cart" button in "Samosa (2 pc)"',
    'Click "Cart" button',
    'Click "Remove Samosa (2 pc)" button'
  ]);

  // The crash is traced to the line that threw.
  const crash = checks[2];
  expect(crash.suspects.map((s) => `${s.file}:${s.line}`)).toContain('public/js/product-details.js:13');
  expect(crash.suspects.find((s) => s.file === 'public/js/product-details.js').excerpt).toContain("product.ingredients.join(', ')");
});

test('the same words on the fixed build all match', async ({ page }) => {
  const fixed = await startExpect({ SHOP_BUILD: 'fixed' });
  try {
    const analysis = await flow(page, fixed, { closeDialog: true });
    expect(analysis.title).toBe('All 8 expectations matched');
    const seen = checksOf(analysis).map((c) => c.verdict.seen.replace(/ \(\+[\d.]+s after[^)]*\)/, ''));
    expect(seen).toEqual([
      '"Masala Chai" heading is shown',
      '1 found: "Product masala chai"',
      'A dialog is shown: "Bun Maska"',
      'No console errors were logged',
      '"Cart count" badge shows 2',
      '2 found in "Your cart": "Cart line masala chai", "Cart line samosa"',
      '"Cart total" went from 240 to 150',
      '"Cart total" shows "₹150"'
    ]);
  } finally {
    await fixed.stop();
  }
});
