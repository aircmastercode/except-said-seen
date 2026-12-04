// Said vs Seen, one behaviour at a time. Each test builds a small recording and checks the verdict.

import test from 'node:test';
import assert from 'node:assert/strict';
import { analyze } from '../../engine/analyze.js';
import { compareString, canon } from '../../engine/evaluate.js';
import { toPlaywright } from '../../engine/export-playwright.js';
import { Recording, el, check } from './helpers.js';

const URL0 = 'http://localhost:3000/shop/cart';

/** A recording that has loaded a page with the given elements and performed one click. */
function scene(els, { url = URL0, title = 'Shop' } = {}) {
  const r = new Recording();
  r.page(url, title).full(els);
  return r;
}
const button = (props) => el({ tag: 'button', role: 'button', ...props });
const verdictOf = (r, i = 0, j = 0) => check(analyze(r.build()), i, j);

// ---------------------------------------------------------------------------
// counting
// ---------------------------------------------------------------------------

function cartWith(n) {
  const cart = el({ eid: 'p1:cart', tag: 'ul', role: 'list', testid: 'cart-lines', name: 'Cart items', cls: 'cart-lines' });
  const lines = [];
  for (let i = 0; i < n; i++) lines.push(el({ eid: `p1:line${i}`, tag: 'li', role: 'listitem', cls: 'cart-line', testid: `cart-line-${i}`, text: `Item ${i} ₹100`, p: cart.eid }));
  return [cart, ...lines];
}

test('count: items are counted as elements, within the place that was named', () => {
  const r = scene(cartWith(3));
  r.wait(1000).say('there should be 2 items in the cart');
  r.wait(1000).say('the cart should have 3 items');
  r.wait(1000).say('there should be at least 2 items in the cart');
  const a = analyze(r.build());
  assert.equal(check(a, 0).status, 'mismatch');
  assert.equal(check(a, 0).verdict.actual, 3);
  assert.match(check(a, 0).verdict.seen, /^3 found/);
  assert.equal(check(a, 0).headline, '3 × "items" in "cart" instead of 2');
  assert.equal(check(a, 1).status, 'match');
  assert.equal(check(a, 2).status, 'match');
});

test('count: an empty container counts as zero', () => {
  const empty = el({ tag: 'div', testid: 'cart-empty', cls: 'empty cart', name: 'Cart', text: 'Your cart is empty.' });
  const r = scene([empty]);
  r.wait(1000).say('there should be no items in the cart');
  r.wait(1000).say('there should be 2 items in the cart');
  const a = analyze(r.build());
  assert.equal(check(a, 0).status, 'match');
  assert.equal(check(a, 1).status, 'mismatch');
});

test('count: a number written on the page is used when the things themselves cannot be counted', () => {
  const r = scene([el({ tag: 'p', testid: 'result-count', text: '6 results' })]);
  r.wait(1000).say('there should be 6 results');
  r.wait(1000).say('I should see 4 results');
  const a = analyze(r.build());
  assert.equal(check(a, 0).status, 'match');
  assert.equal(check(a, 1).status, 'mismatch');
  assert.match(check(a, 1).verdict.seen, /says "6 results"/);
});

test('count: rows are one group whatever their ids end with, and a heading names its section', () => {
  // The shape of a real cart page: a heading, then a list whose rows have ids of different lengths.
  const main = el({ eid: 'p1:main', tag: 'main', role: 'main', cls: 'view' });
  const h1 = el({ eid: 'p1:h1', tag: 'h1', role: 'heading', level: 1, name: 'Your cart', text: 'Your cart', p: main.eid });
  const list = el({ eid: 'p1:ul', tag: 'ul', role: 'list', testid: 'cart-lines', name: 'Cart items', cls: 'cart-lines', p: main.eid });
  const row = (id) => el({ eid: `p1:row-${id}`, tag: 'li', role: 'listitem', testid: `cart-line-${id}`, cls: 'cart-line', text: `${id} ₹100 Remove`, p: list.eid });
  const r = scene([row('masala-chai'), row('samosa'), row('kulhad-lassi'), list, h1, main]);
  r.wait(1000).say('there should be 3 items in the cart');
  r.wait(300).say('there should be 2 items in the cart');
  const a = analyze(r.build());
  assert.equal(check(a, 0).status, 'match');
  assert.match(check(a, 0).verdict.seen, /^3 found in "Your cart": /);
  assert.equal(check(a, 1).status, 'mismatch');
  assert.equal(check(a, 1).verdict.actual, 3);
});

/** A menu of three product cards that a search then empties. `gridName` is what the holder is called. */
function emptiedBySearch(gridName) {
  const grid = el({ eid: 'p1:grid', tag: 'div', testid: gridName, cls: gridName });
  const card = (id) => el({ eid: `p1:card-${id}`, tag: 'article', role: 'article', testid: `product-${id}`, cls: 'product-card', text: `${id} Add to cart`, p: grid.eid });
  const cards = [card('masala-chai'), card('samosa'), card('bun-maska')];
  const search = el({ eid: 'p1:search', tag: 'input', role: 'searchbox', type: 'search', name: 'Search the menu', value: '' });
  const note = el({ eid: 'p1:note', tag: 'p', testid: 'result-count', cls: 'result-count', text: '3 items' });
  const r = scene([...cards, grid, search, note]);
  r.wait(1000).fill({ ...search, value: 'chai' }, 'chai').wait(20)
    .snap([{ ...note, text: 'Nothing on the menu matches that' }], cards).settle(100);
  return r;
}

test('count: when the things were on the page earlier and are gone now, that is zero - not "unknown"', () => {
  const r = emptiedBySearch('menu-area');
  r.wait(1000).say('there should be 1 product');
  r.wait(300).say('there should be no products');
  const a = analyze(r.build());
  const c = check(a, 0);
  assert.equal(c.status, 'mismatch');
  assert.equal(c.verdict.actual, 0);
  assert.equal(c.verdict.seen, 'None found. The page says "Nothing on the menu matches that"');
  assert.deepEqual(c.verdict.notes, ['3 were on the page earlier in this recording']);
  assert.equal(check(a, 1).status, 'match');
});

test('count: an empty "product-grid" is no products, not one product', () => {
  const r = emptiedBySearch('product-grid');
  r.wait(1000).say('there should be 1 product');
  const c = verdictOf(r);
  assert.equal(c.status, 'mismatch');
  assert.equal(c.verdict.actual, 0);
  assert.equal(c.verdict.seen, 'None found in "Product grid". The page says "Nothing on the menu matches that"');
});

// ---------------------------------------------------------------------------
// change over time
// ---------------------------------------------------------------------------

test('change: the comparison survives the app rebuilding that part of the page', () => {
  // Before the click and after it the total is two different DOM elements with the same test id.
  const before = el({ eid: 'p1:total-old', tag: 'span', testid: 'cart-total', text: '₹240' });
  const after = el({ eid: 'p1:total-new', tag: 'span', testid: 'cart-total', text: '₹150' });
  const remove = button({ eid: 'p1:rm', testid: 'remove-samosa', name: 'Remove Samosa' });
  const r = scene([before, remove]);
  r.wait(1500).click(remove).wait(30).snap([after], [before, remove]).settle(80);
  r.wait(1200).say('the total should go down');
  r.wait(300).say('the total should decrease by 90');
  r.wait(300).say('the total should go up');
  const a = analyze(r.build());
  assert.equal(check(a, 0).status, 'match');
  assert.equal(check(a, 0).verdict.seen, '"Cart total" went from 240 to 150');
  assert.equal(check(a, 1).status, 'match');
  assert.equal(check(a, 2).status, 'mismatch');
});

test('"it" follows the element you used even if the app replaced it', () => {
  const old = button({ eid: 'p1:save-old', testid: 'save', name: 'Save' });
  const fresh = button({ eid: 'p1:save-new', testid: 'save', name: 'Saving…', st: { disabled: true } });
  const r = scene([old]);
  r.wait(1000).click(old).wait(30).snap([fresh], [old]).settle(80);
  r.wait(1000).say('it should be disabled');
  const c = verdictOf(r);
  assert.equal(c.status, 'match');
  assert.equal(c.verdict.element.eid, 'p1:save-new');
});

function totalScene() {
  const total = (v) => el({ eid: 'p1:total', tag: 'span', testid: 'cart-total', text: `₹${v}`, sel: '[data-testid="cart-total"]' });
  const remove = button({ eid: 'p1:remove', testid: 'remove-samosa', name: 'Remove Samosa' });
  return { total, remove };
}

test('change: "should go down" compares the value before the action with the value after', () => {
  const { total, remove } = totalScene();
  const r = scene([total(390), remove]);
  r.wait(1500).click(remove).wait(50).snap([total(300)]).settle(60);
  r.wait(1500).say('the total should go down');
  r.wait(500).say('the total should decrease by 90');
  r.wait(500).say('the total should stay the same');
  const a = analyze(r.build());
  assert.equal(check(a, 0).status, 'match');
  assert.match(check(a, 0).verdict.seen, /went from 390 to 300/);
  assert.equal(check(a, 1).status, 'match');
  assert.equal(check(a, 2).status, 'mismatch');
});

test('change: a stale value is reported as having stayed', () => {
  const { total, remove } = totalScene();
  const r = scene([total(390), remove]);
  r.wait(1500).click(remove).settle(150);
  r.wait(1500).say('the total should go down');
  const c = verdictOf(r);
  assert.equal(c.status, 'mismatch');
  assert.match(c.verdict.seen, /stayed at 390/);
});

test('change: without a preceding action there is nothing to compare, and EXPECT says so', () => {
  const { total } = totalScene();
  const r = scene([total(300)]);
  r.wait(1000).say('the total should go up');
  const c = verdictOf(r);
  assert.equal(c.status, 'unverified');
  assert.match(c.verdict.seen, /no action before this/);
});

// ---------------------------------------------------------------------------
// where you are
// ---------------------------------------------------------------------------

test('url: "on the X page" is satisfied by the address, or by the page heading', () => {
  const r = scene([el({ tag: 'h1', role: 'heading', level: 1, text: 'Your cart' })]);
  r.wait(1000).say('I should be on the cart page');
  r.wait(500).say('I should be on the checkout page');
  r.wait(500).say('I should not be on the checkout page');
  const a = analyze(r.build());
  assert.equal(check(a, 0).status, 'match');
  assert.equal(check(a, 1).status, 'mismatch');
  assert.match(check(a, 1).verdict.seen, /You are on \/shop\/cart/);
  assert.equal(check(a, 2).status, 'match');

  const byHeading = scene([el({ tag: 'h1', role: 'heading', level: 1, text: 'Order confirmed' })], { url: 'http://localhost:3000/shop/orders/1042' });
  byHeading.wait(1000).say('I should be on the order confirmed page');
  const c = verdictOf(byHeading);
  assert.equal(c.status, 'match');
  assert.deepEqual(c.verdict.notes, ['matched the page heading, not the URL']);
});

test('url: staying put, navigating and reloading are told apart', () => {
  const go = button({ name: 'Checkout' });
  const r = scene([go]);
  r.wait(1000).click(go).wait(30).nav('http://localhost:3000/shop/checkout').settle(100);
  r.wait(1000).say('I should stay on the same page');
  r.wait(500).say('the url should contain /checkout');
  r.wait(500).say('the page should not reload');
  const a = analyze(r.build());
  assert.equal(check(a, 0).status, 'mismatch');
  assert.match(check(a, 0).verdict.seen, /from \/shop\/cart to \/shop\/checkout/);
  assert.equal(check(a, 1).status, 'match');
  assert.equal(check(a, 2).status, 'match');
});

test('title', () => {
  const r = scene([], { title: 'Checkout - Tapri' });
  r.wait(1000).say('the page title should contain checkout');
  r.wait(500).say('the page title should be Orders');
  const a = analyze(r.build());
  assert.equal(check(a, 0).status, 'match');
  assert.equal(check(a, 1).status, 'mismatch');
});

// ---------------------------------------------------------------------------
// network and console
// ---------------------------------------------------------------------------

test('network: status, whether it was called, and "nothing failed"', () => {
  const save = button({ name: 'Save' });
  const r = scene([save]);
  r.wait(1000).click(save).wait(20).net('GET', '/api/profile', 200).wait(10).net('POST', '/api/profile', 500, { resBody: '{"error":"boom"}' }).settle(100);
  r.wait(1000).say('the profile request should return 200');   // the POST is the one that matters, and it is last
  r.wait(300).say('it should call the profile api');
  r.wait(300).say('the orders api should not be called');
  r.wait(300).say('no failed requests');
  r.wait(300).say('the payments api should return 200');
  const a = analyze(r.build());
  assert.equal(check(a, 0).status, 'mismatch');
  assert.match(check(a, 0).verdict.seen, /POST \/api\/profile returned 500 - \{"error":"boom"\}/);
  assert.equal(check(a, 1).status, 'match');
  assert.equal(check(a, 2).status, 'match');
  assert.equal(check(a, 3).status, 'mismatch');
  assert.equal(check(a, 4).status, 'mismatch');
  assert.match(check(a, 4).verdict.seen, /No matching request was sent/);
});

test('console: clean means clean', () => {
  const r = scene([]);
  r.wait(1000).say('no console errors');
  assert.equal(verdictOf(r).status, 'match');
});

// ---------------------------------------------------------------------------
// things appearing and disappearing
// ---------------------------------------------------------------------------

const toast = (kind, text, vis = 1) => el({ eid: 'p1:toast', tag: 'div', role: 'status', testid: 'toast', cls: `toast ${kind}`, kinds: ['toast', kind], text, vis });

test('exists: a toast that came and went before you finished speaking still counts as shown', () => {
  const save = button({ name: 'Save' });
  const r = scene([save, toast('success', '', 0)]);
  r.wait(1000).click(save).wait(100).snap([toast('success', 'Saved!')]).settle(50);
  r.wait(2000).snap([toast('success', 'Saved!', 0)]);
  r.wait(500).say('I should see a success message', { speakMs: 2000 });
  const c = verdictOf(r);
  assert.equal(c.status, 'match');
  assert.match(c.verdict.seen, /"Saved!"/);
  assert.match(c.verdict.notes.join(' '), /gone again/);
});

test('exists: "should not see" is violated by something that appeared, even briefly', () => {
  const save = button({ name: 'Save' });
  const r = scene([save, toast('error', '', 0)]);
  r.wait(1000).click(save).wait(100).snap([toast('error', 'Could not save')]).settle(50);
  r.wait(1500).say('there should not be any error');
  const c = verdictOf(r);
  assert.equal(c.status, 'mismatch');
  assert.match(c.verdict.seen, /An error message appeared .*"Could not save"/);
});

test('exists: "should go away" fails while it is still there', () => {
  const spinner = el({ tag: 'div', role: 'progressbar', cls: 'spinner', kinds: ['spinner'], name: 'Loading' });
  const load = button({ name: 'Load' });
  const r = scene([load]);
  r.wait(1000).click(load).wait(50).snap([spinner]).settle(100);
  r.wait(1500).say('the spinner should go away');
  assert.equal(verdictOf(r).status, 'mismatch');

  const done = scene([load]);
  done.wait(1000).click(load).wait(50).snap([spinner]).wait(400).snap([], [spinner]).settle(100);
  done.wait(1500).say('the spinner should go away');
  assert.equal(verdictOf(done).status, 'match');
});

test('exists: a named element that is in the page but hidden is reported as hidden', () => {
  const dialog = el({ tag: 'div', role: 'dialog', testid: 'product-dialog', name: 'Bun Maska', kinds: ['dialog'], vis: 0 });
  const r = scene([dialog, button({ name: 'Details' })]);
  r.wait(1000).say('the product dialog should be visible');
  const c = verdictOf(r);
  assert.equal(c.status, 'mismatch');
});

test('exists: "I should see <words>" falls back to looking for those words on the page', () => {
  const r = scene([el({ tag: 'p', text: 'Order placed! Thank you.' })]);
  r.wait(1000).say('I should see order placed');
  r.wait(300).say('it should say payment declined');
  const a = analyze(r.build());
  assert.equal(check(a, 0).status, 'match');
  assert.equal(check(a, 1).status, 'mismatch');
});

test('exists: the message is the element that carries the words, not the close button inside it', () => {
  // The shape of a real third-party error banner: a container, a heading with the text, a dismiss button, an icon.
  const container = el({ eid: 'p1:c', tag: 'div', cls: 'error-message-container error', kinds: ['error'], text: 'Error: First Name is required' });
  const h3 = el({ eid: 'p1:h3', tag: 'h3', role: 'alert', testid: 'error', kinds: ['toast', 'error'], text: 'Error: First Name is required', p: container.eid });
  const dismiss = button({ eid: 'p1:x', testid: 'error-button', cls: 'error-button', kinds: ['error'], name: 'Dismiss error', p: h3.eid });
  const icon = el({ eid: 'p1:i', tag: 'svg', role: 'img', cls: 'error_icon', kinds: ['error'] });
  const go = button({ name: 'Continue' });
  const r = scene([go]);
  r.wait(1000).click(go).wait(40).snap([dismiss, icon, h3, container]).settle(100);
  r.wait(1000).say('I expect an error saying first name is required');
  r.wait(300).say('I expect an error saying last name is required');
  const a = analyze(r.build());
  assert.equal(check(a, 0).status, 'match');
  assert.match(check(a, 0).verdict.seen, /"Error: First Name is required"/);
  assert.equal(check(a, 1).status, 'mismatch');
  assert.match(check(a, 1).verdict.seen, /did appear, but it says "Error: First Name is required"/);
});

test('exists: a dialog is the dialog, not one of the parts named after it', () => {
  // Parts routinely carry the word in a class or test id: .modal-card, .modal-actions, dialog-close.
  const dialog = el({ eid: 'p1:dlg', tag: 'div', role: 'dialog', testid: 'product-dialog', cls: 'modal', kinds: ['dialog'], name: 'Bun Maska', text: 'Bun Maska A soft bun. ₹100 Add to cart Close' });
  const card = el({ eid: 'p1:card', tag: 'div', cls: 'modal-card', kinds: ['dialog'], text: 'Bun Maska A soft bun. ₹100 Add to cart Close', p: dialog.eid });
  const actions = el({ eid: 'p1:actions', tag: 'div', cls: 'modal-actions', kinds: ['dialog'], text: 'Add to cart Close', p: card.eid });
  const close = button({ eid: 'p1:close', testid: 'dialog-close', kinds: ['dialog'], name: 'Close', text: 'Close', p: actions.eid });
  const open = button({ name: 'Details' });
  const r = scene([open]);
  // Children are recorded before their parents, as the in-page recorder does.
  r.wait(1000).click(open).wait(40).snap([close, actions, card, dialog]).settle(100);
  r.wait(1000).say('I should see a dialog');
  const c = verdictOf(r);
  assert.equal(c.status, 'match');
  assert.equal(c.verdict.element.testid, 'product-dialog');
  assert.match(c.verdict.seen, /^A dialog is shown: "Bun Maska"/);
});

test('exists: something that was on the page earlier is named for what it was', () => {
  const grid = el({ eid: 'p1:grid', tag: 'div', cls: 'product-grid' });
  const card = el({ eid: 'p1:card', tag: 'article', role: 'article', testid: 'product-masala-chai', cls: 'product-card', text: 'Masala Chai ₹150 Add to cart', p: grid.eid });
  const title = el({ eid: 'p1:title', tag: 'h3', role: 'heading', level: 3, name: 'Masala Chai', text: 'Masala Chai', p: card.eid });
  const details = button({ eid: 'p1:details', name: 'Details for Masala Chai', p: card.eid });
  const search = el({ eid: 'p1:search', tag: 'input', role: 'searchbox', name: 'Search', value: '' });
  const r = scene([details, title, card, grid, search]);
  r.wait(1000).fill({ ...search, value: 'chai' }, 'chai').wait(20).snap([], [details, title, card]).settle(100);
  r.wait(1000).say('I should see Masala Chai');
  const c = verdictOf(r);
  assert.equal(c.status, 'mismatch');
  assert.equal(c.verdict.seen, '"Masala Chai" heading is not on the page');
});

test('text on a kind: "the toast should say ..."', () => {
  const save = button({ name: 'Save' });
  const r = scene([save, toast('success', '', 0)]);
  r.wait(1000).click(save).wait(100).snap([toast('success', 'Order placed!')]).settle(50);
  r.wait(1000).say('the toast should say order placed');
  r.wait(300).say('the toast should say payment failed');
  const a = analyze(r.build());
  assert.equal(check(a, 0).status, 'match');
  assert.equal(check(a, 1).status, 'mismatch');

  const none = scene([save]);
  none.wait(1000).click(save).settle(100);
  none.wait(1000).say('the toast should say saved');
  assert.match(verdictOf(none).verdict.seen, /No notification is shown/);
});

// ---------------------------------------------------------------------------
// which element was meant
// ---------------------------------------------------------------------------

test('"this" is the element under the pointer; "it" is the element just used', () => {
  const badge = el({ eid: 'p1:badge', tag: 'span', testid: 'cart-count', cls: 'badge', text: '1' });
  const add = button({ eid: 'p1:add', name: 'Add to cart', st: { disabled: true } });
  const r = scene([badge, add]);
  r.wait(1000).click(add).settle(100);
  r.wait(1000).say('this should say 2', { pointer: badge });
  r.wait(300).say('it should be disabled');
  const a = analyze(r.build());
  assert.equal(check(a, 0).status, 'mismatch');
  assert.equal(check(a, 0).verdict.element.testid, 'cart-count');
  assert.match(check(a, 0).verdict.notes.join(' '), /under your pointer/);
  assert.equal(check(a, 1).status, 'match');
  assert.match(check(a, 1).verdict.notes.join(' '), /you last used/);
});

test('"this" with no pointer says what to do instead of guessing', () => {
  const r = scene([el({ tag: 'span', text: '1' })]);
  r.wait(1000).say('this should say 2');
  const c = verdictOf(r);
  assert.equal(c.status, 'unverified');
  assert.match(c.verdict.seen, /Hover the element while you speak/);
});

test('a mis-heard word still finds the element, and the report says how it was matched', () => {
  const r = scene([el({ tag: 'span', testid: 'cart-count', cls: 'badge', text: '1' })]);
  r.wait(1000).say('the card count should be 1');
  const c = verdictOf(r);
  assert.equal(c.status, 'match');
  assert.deepEqual(c.verdict.notes, ['heard "card", matched "cart"']);
});

test('"all"/"both" requires every one; an ordinal picks one', () => {
  const b1 = button({ name: 'Save draft', cls: 'btn', st: { disabled: true }, box: [0, 10, 80, 30] });
  const b2 = button({ name: 'Save and publish', cls: 'btn', st: {}, box: [0, 60, 80, 30] });
  const r = scene([b1, b2]);
  r.wait(1000).say('both save buttons should be disabled');
  r.wait(300).say('the first save button should be disabled');
  r.wait(300).say('the second save button should be disabled');
  const a = analyze(r.build());
  assert.equal(check(a, 0).status, 'mismatch');
  assert.match(check(a, 0).verdict.seen, /1 of 2 do not/);
  assert.equal(check(a, 1).status, 'match');
  assert.equal(check(a, 2).status, 'mismatch');
});

test('"name and email should be empty" checks each field', () => {
  const name = el({ tag: 'input', role: 'textbox', label: 'Name', nameAttr: 'name', value: '' });
  const email = el({ tag: 'input', role: 'textbox', label: 'Email', nameAttr: 'email', value: 'a@b.co' });
  const r = scene([name, email]);
  r.wait(1000).say('name and email should be empty');
  const c = verdictOf(r);
  assert.equal(c.status, 'mismatch');
  assert.equal(c.verdict.parts.map((p) => p.status).join(','), 'match,mismatch');
  assert.match(c.verdict.seen, /"Email" field contains "a@b.co"/);
});

test('an unknown name is "could not verify"; a known thing that is missing is a mismatch', () => {
  const r = scene([el({ tag: 'span', testid: 'cart-count', text: '1' })]);
  r.wait(1000).say('the wishlist count should be 2');
  const unknown = verdictOf(r);
  assert.equal(unknown.status, 'unverified');
  assert.match(unknown.verdict.seen, /Nothing on the page matched "wishlist count"/);

  const badge = el({ eid: 'p1:b', tag: 'span', testid: 'cart-count', cls: 'badge', text: '1' });
  const clear = button({ name: 'Clear' });
  const gone = scene([badge, clear]);
  gone.wait(1000).click(clear).wait(40).snap([], [badge]).settle(100);
  gone.wait(1000).say('the cart count should be 1');
  const missing = verdictOf(gone);
  assert.equal(missing.status, 'mismatch');
  assert.match(missing.verdict.seen, /"Cart count".* is not on the page/);
});

test('the source can vouch for an element that never rendered', () => {
  const r = scene([button({ name: 'Add' })]);
  r.wait(1000).say('the shopping cart badge should be 1');
  const a = analyze(r.build(), { sourceLookup: (t) => (t.tokens.includes('badge') ? { where: 'src/CartButton.jsx:26', what: 'data-test="shopping-cart-badge"' } : null) });
  const c = check(a, 0);
  assert.equal(c.status, 'mismatch');
  assert.match(c.verdict.seen, /The source defines it \(data-test="shopping-cart-badge" at src\/CartButton\.jsx:26\), but it was not rendered/);
});

// ---------------------------------------------------------------------------
// states
// ---------------------------------------------------------------------------

test('state: checked, empty, and states that do not apply', () => {
  const terms = el({ tag: 'input', role: 'checkbox', type: 'checkbox', label: 'Accept terms', st: { checkable: true } });
  const email = el({ tag: 'input', role: 'textbox', label: 'Email', value: '' });
  const heading = el({ tag: 'h1', role: 'heading', level: 1, text: 'Checkout' });
  const r = scene([terms, email, heading]);
  r.wait(1000).say('the terms checkbox should be checked');
  r.wait(300).say('the email field should be empty');
  r.wait(300).say('the checkout heading should be checked');
  const a = analyze(r.build());
  assert.equal(check(a, 0).status, 'mismatch');
  assert.match(check(a, 0).verdict.seen, /is not checked/);
  assert.equal(check(a, 1).status, 'match');
  assert.equal(check(a, 2).status, 'unverified');
});

// ---------------------------------------------------------------------------
// timing
// ---------------------------------------------------------------------------

test('"when I click pay, ..." said before clicking waits for that click', () => {
  const pay = button({ eid: 'p1:pay', name: 'Pay', testid: 'pay' });
  const error = el({ tag: 'p', role: 'alert', cls: 'error', kinds: ['toast', 'error'], text: 'Card declined' });
  const r = scene([pay]);
  r.wait(1000).say('when I click pay, it should show an error');
  const live = analyze(r.build({ stopped: false }), { now: r.t + 3000 });
  assert.equal(check(live, 0).status, 'pending');
  assert.match(check(live, 0).verdict.seen, /Waiting for your next action/);

  r.wait(1500).click(pay).wait(60).snap([error]).settle(80);
  const done = analyze(r.build());
  assert.equal(check(done, 0).status, 'match');
  assert.equal(check(done, 0).timing.anchor, 'next');

  // The same sentence said after the click refers to the click that just happened.
  const after = scene([pay]);
  after.wait(1000).click(pay).wait(60).snap([error]).settle(80);
  after.wait(1500).say('when I click pay, it should show an error');
  assert.equal(check(analyze(after.build()), 0).timing.anchor, 'now');
});

test('"when I ..." with no action afterwards is not judged', () => {
  const r = scene([button({ name: 'Pay' })]);
  r.wait(1000).say('when I click pay, it should show an error');
  const c = verdictOf(r);
  assert.equal(c.status, 'unverified');
  assert.match(c.verdict.seen, /recording ended before one/);
});

test('something that lands a beat after you finish speaking still counts', () => {
  const save = button({ name: 'Save' });
  const r = scene([save, toast('success', '', 0)]);
  r.wait(1000).click(save).settle(160);
  r.wait(40).say('I should see a success message', { speakMs: 100 });
  r.wait(500).snap([toast('success', 'Saved')]);            // half a second later
  assert.equal(verdictOf(r).status, 'match');
});

// ---------------------------------------------------------------------------
// activity and outcome
// ---------------------------------------------------------------------------

test('"nothing should happen" lists what did', () => {
  const b = button({ name: 'Disabled-looking button' });
  const quiet = scene([b]);
  quiet.wait(1000).click(b).settle(200);
  quiet.wait(1000).say('nothing should happen');
  assert.equal(verdictOf(quiet).status, 'match');

  const noisy = scene([b]);
  noisy.wait(1000).click(b).wait(20).net('POST', '/api/delete', 200).wait(30).snap([toast('success', 'Deleted')]).settle(100);
  noisy.wait(1000).say('nothing should happen');
  const c = verdictOf(noisy);
  assert.equal(c.status, 'mismatch');
  assert.match(c.verdict.seen, /POST \/api\/delete was sent/);
  assert.match(c.verdict.seen, /"Deleted" appeared/);
});

test('outcome: "the payment should fail" against a page that claims success', () => {
  const pay = button({ name: 'Pay' });
  const r = scene([pay, toast('success', '', 0)]);
  r.wait(1000).click(pay).wait(20).net('POST', '/api/pay', 402).wait(40).snap([toast('success', 'Payment complete')]).settle(100);
  r.wait(1000).say('the payment should fail');
  const c = verdictOf(r);
  assert.equal(c.status, 'mismatch');
  assert.match(c.verdict.seen, /reported success: "Payment complete", even though POST \/api\/pay returned 402/);
});

// ---------------------------------------------------------------------------
// found by using the demo shop the way a first-time user would
// ---------------------------------------------------------------------------

test('a label that flashes and goes back did say it', () => {
  const add = (text) => button({ eid: 'p1:add', testid: 'add-filter-coffee', name: text, text });
  const r = scene([add('Add to cart')]);
  r.wait(1000).click(add('Add to cart')).wait(20).snap([add('Added')]).wait(900).snap([add('Add to cart')]).settle(50);
  r.wait(300).say('the button should say added');
  r.wait(300).say('the button should say removed');
  const a = analyze(r.build());
  const c = check(a, 0);
  assert.equal(c.status, 'match');
  assert.match(c.verdict.seen, /^"Add to cart" button said "Added" \(\+0\.0s after you clicked "Add to cart"\), then "Add to cart"$/);
  assert.deepEqual(c.verdict.notes, ['it had changed again by the time you finished speaking']);
  assert.equal(check(a, 1).status, 'mismatch');
});

test('"Add" is not "Added": another form of the word is a different message', () => {
  const r = scene([button({ name: 'Apply', text: 'Apply' })]);
  r.wait(1000).say('the apply button should say applied');
  const c = verdictOf(r);
  assert.equal(c.status, 'mismatch');
  assert.equal(c.verdict.seen, '"Apply" button says "Apply"');
});

test('when several elements answer to a word, the one that says it is the one that was meant', () => {
  const form = el({ eid: 'p1:form', tag: 'form', role: 'form', name: 'Coupon', cls: 'coupon-form', text: 'Apply' });
  const input = el({ tag: 'input', role: 'textbox', testid: 'coupon', name: 'Coupon code', value: 'CHAI10', p: form.eid });
  const apply = button({ testid: 'apply-coupon', name: 'Apply', text: 'Apply', ctx: 'Coupon', p: form.eid });
  const message = el({ tag: 'p', testid: 'coupon-message', cls: 'field-ok', text: '10% off your order applied' });
  const r = scene([input, apply, form, message]);
  r.wait(1000).say('the coupon should be applied');
  r.wait(300).say('the coupon should be rejected');
  r.wait(300).say('I should see 10% off');
  const a = analyze(r.build());
  assert.equal(check(a, 0).status, 'match');
  assert.equal(check(a, 0).verdict.seen, '"Coupon message" says "10% off your order applied"');
  assert.match(check(a, 0).verdict.notes.join(' '), /several elements answer to "coupon"/);
  assert.equal(check(a, 1).status, 'mismatch');
  assert.equal(check(a, 2).status, 'match', '"10 percent off" as spoken matches "10% off" as written');
});

test('"the cart should be empty" is answered by whatever shows how much is in it', () => {
  const link = el({ tag: 'a', role: 'link', name: 'Cart', text: 'Cart', href: '/cart' });
  const badge = (n) => el({ eid: 'p1:badge', tag: 'span', testid: 'cart-count', cls: 'badge', kinds: ['badge'], text: String(n) });

  const none = scene([link, badge(0)]);
  none.wait(1000).say('the cart should be empty');
  assert.equal(verdictOf(none).status, 'match');
  assert.equal(verdictOf(none).verdict.seen, '"Cart count" badge shows 0');

  const some = scene([link, badge(3)]);
  some.wait(1000).say('the cart should be empty');
  some.wait(300).say('the cart should not be empty');
  assert.equal(check(analyze(some.build()), 0).status, 'mismatch');
  assert.equal(check(analyze(some.build()), 1).status, 'match');

  // On the cart page itself: the list, or the line that says it is empty.
  const list = el({ eid: 'p1:list', tag: 'ul', role: 'list', testid: 'cart-lines', name: 'Cart items' });
  const row = el({ tag: 'li', role: 'listitem', testid: 'cart-line-samosa', cls: 'cart-line', text: 'Samosa ₹90', p: list.eid });
  const full = scene([link, row, list]);
  full.wait(1000).say('the cart should be empty');
  assert.equal(verdictOf(full).status, 'mismatch');
  assert.equal(verdictOf(full).verdict.seen, '"Cart items" has 1 entry');

  const says = scene([link, el({ tag: 'div', testid: 'cart-empty', cls: 'empty', text: 'Your cart is empty.' })]);
  says.wait(1000).say('the cart should be empty');
  assert.equal(verdictOf(says).status, 'match');
  assert.match(verdictOf(says).verdict.seen, /says "Your cart is empty\."/);

  // Only a link named Cart: nothing on the page answers the question, and EXPECT says so.
  const only = scene([link]);
  only.wait(1000).say('the cart should be empty');
  assert.equal(verdictOf(only).status, 'unverified');
  assert.match(verdictOf(only).verdict.seen, /Nothing on this page shows whether "cart" is empty/);
});

/** Two product cards in a grid, each with a title and a bare price. */
function menu() {
  const grid = el({ eid: 'p1:grid', tag: 'div', testid: 'product-grid', cls: 'product-grid', box: [0, 100, 800, 400] });
  const card = (id, title, price, x) => {
    const c = el({ eid: `p1:${id}`, tag: 'article', role: 'article', testid: `product-${id}`, cls: 'product-card', text: `${title} ₹${price} Add to cart`, p: grid.eid, box: [x, 120, 200, 300] });
    const h = el({ tag: 'h3', role: 'heading', level: 3, name: title, text: title, cls: 'product-name', p: c.eid, box: [x, 130, 200, 20] });
    const p = el({ tag: 'span', cls: 'price', text: `₹${price}`, ctx: title, p: c.eid, box: [x, 300, 60, 20] });
    return [h, p, c];
  };
  return [...card('masala-chai', 'Masala Chai', 150, 0), ...card('filter-coffee', 'Filter Coffee', 180, 220), grid];
}

test('"the first product" is a card, not the grid that holds the cards', () => {
  const r = scene(menu());
  r.wait(1000).say('the first product should be masala chai');
  r.wait(300).say('the first product should be filter coffee');
  r.wait(300).say('the second product should be filter coffee');
  const a = analyze(r.build());
  assert.equal(check(a, 0).status, 'match');
  assert.equal(check(a, 0).verdict.element.testid, 'product-masala-chai');
  assert.equal(check(a, 1).status, 'mismatch');
  assert.equal(check(a, 2).status, 'match');
});

test('"the price of filter coffee" is the price inside that card, named by what and where it is', () => {
  const r = scene(menu());
  r.wait(1000).say('the price of filter coffee should be 180');
  r.wait(300).say('masala chai should cost 180 rupees');
  const a = analyze(r.build());
  assert.equal(check(a, 0).status, 'match');
  assert.equal(check(a, 0).verdict.seen, '"Price" in "Filter Coffee" shows "₹180"');
  assert.equal(check(a, 1).status, 'mismatch');
  assert.equal(check(a, 1).verdict.seen, '"Price" in "Masala Chai" shows "₹150"');
  assert.equal(check(a, 1).headline, '"Price" in "Masala Chai" shows 150 instead of 180');
});

test('a thing named only by its kind: "the badge should say 3"', () => {
  const badge = el({ tag: 'span', testid: 'cart-count', cls: 'badge', kinds: ['badge'], text: '2' });
  const r = scene([badge, button({ name: 'Cart' })]);
  r.wait(1000).say('the badge should say 3');
  const c = verdictOf(r);
  assert.equal(c.status, 'mismatch');
  assert.equal(c.verdict.seen, '"Cart count" badge shows 2');
});

test('network: of a POST and the GET that follows it, "the request" is the one that changed something', () => {
  const place = button({ name: 'Place order' });
  const r = scene([place]);
  r.wait(1000).click(place).wait(20).net('POST', '/api/orders', 201).wait(40).net('GET', '/api/orders/1042', 200).settle(100);
  r.wait(1000).say('the orders request should return 201');
  r.wait(300).say('the get orders request should return 200');
  const a = analyze(r.build());
  assert.equal(check(a, 0).status, 'match');
  assert.equal(check(a, 0).verdict.seen, 'POST /api/orders returned 201');
  assert.equal(check(a, 1).status, 'match');
});

// ---------------------------------------------------------------------------
// found in a first real trial with the browser microphone
// ---------------------------------------------------------------------------

test('speech without commas: what was seen is not part of what was expected', () => {
  const badge = (n) => el({ eid: 'p1:badge', tag: 'span', testid: 'cart-count', cls: 'badge', kinds: ['badge'], text: String(n) });
  // As the browser's speech recogniser returned it: no punctuation, "the" heard as "what",
  // "cart" as "card", "four" as "for".
  const heard = "What card quantity must be three it's showing for";

  const four = scene([badge(4)]);
  four.wait(1000).say(heard, { source: 'browser-mic' });
  const c = verdictOf(four);
  assert.equal(c.status, 'mismatch');
  assert.equal(c.verdict.seen, '"Cart count" badge shows 4');
  assert.equal(c.headline, '"Cart count" badge shows 4 instead of 3');
  assert.deepEqual(c.verdict.notes, ['heard "card", matched "cart"']);

  // The same words when the page is right must match. They used to be compared as one long text.
  const three = scene([badge(3)]);
  three.wait(1000).say(heard, { source: 'browser-mic' });
  assert.equal(verdictOf(three).status, 'match');
});

test('a sentence with the verb left out is still read: "the cart should only 1 quantity"', () => {
  const badge = el({ tag: 'span', testid: 'cart-count', cls: 'badge', kinds: ['badge'], text: '2' });
  const r = scene([badge, el({ tag: 'a', role: 'link', name: 'Cart', text: 'Cart' })]);
  r.wait(1000).say('the cart should only 1 quantitiy');
  const c = verdictOf(r);
  assert.equal(c.status, 'mismatch');
  assert.equal(c.headline, '"Cart count" badge shows 2 instead of 1');
});

test('a click on empty space is called that, and is replayed without hitting whatever is in the middle', () => {
  const body = el({ eid: 'p1:body', tag: 'body', sel: 'body', text: 'Tapri Menu Cart 0 Menu Chai, coffee and something to go with it. 6 items Hot Masala Chai' });
  const add = button({ testid: 'add-samosa', name: 'Add to cart', sel: '[data-testid="add-samosa"]', loc: { testid: 'add-samosa' } });
  const r = scene([add, body]);
  r.wait(500).click(body).settle(50);
  r.wait(500).click(add).settle(50);
  r.wait(500).say('no console errors');
  const a = analyze(r.build());
  assert.deepEqual(a.steps.map((s) => s.text).slice(1), ['Click an empty part of the page', 'Click "Add to cart" button']);
  assert.equal(a.steps[1].background, true);
  assert.equal(a.steps[2].background, undefined);
  // Playwright's click() aims at the middle of the box, where a button may be; the event is sent to the page itself.
  const spec = toPlaywright(a);
  assert.match(spec, /\/\/ 2\. Click an empty part of the page\n\s+await page\.locator\('body'\)\.dispatchEvent\('click'\);/);
  assert.match(spec, /await page\.getByTestId\('add-samosa'\)\.click\(\);/);
});

test('narration around an expectation is context, not checks', () => {
  const badge = el({ eid: 'p1:badge', tag: 'span', testid: 'cart-count', cls: 'badge', kinds: ['badge'], text: '1' });
  const add = button({ eid: 'p1:add', testid: 'add-masala-chai', name: 'Add to cart' });
  const r = scene([badge, add]);
  r.wait(1000).click(add).settle(100);
  // Two real dictations, as Wispr Flow delivered them.
  r.wait(1000).say("Here, I want the cart to be updated. It's not updating. It's still showing 1, while I have multiple times added the Masala Chai.", { source: 'dictation' });
  r.wait(500).say("Okay, I am clicking on the Add to Cart, and the cart is showing 1. Again, I am clicking on the Add to Cart in the Masala Chai, and it's showing a total of 2 items in the cart, so that is good.", { source: 'dictation' });
  const a = analyze(r.build());
  // One sentence states an expectation; the rest is what the speaker saw.
  assert.equal(a.items[0].checks.length, 1);
  assert.equal(check(a, 0).status, 'mismatch');
  assert.equal(check(a, 0).verdict.seen, '"Cart count" badge stayed at 1');
  // Pure narration is kept as a note that says what to do instead.
  assert.equal(a.items[1].checks.length, 1);
  assert.equal(check(a, 1).status, 'note');
  assert.match(check(a, 1).verdict.seen, /description of what you did or saw - say what should be true/);
  assert.equal(a.summary.mismatch, 1);
});

test('"this must be five" while pointing at a whole list is not guessed at', () => {
  const list = el({ eid: 'p1:list', tag: 'ul', role: 'list', cls: 'cart-lines', text: 'Masala Chai ₹150 each 2 ₹300 Remove Filter Coffee ₹180 each 1 ₹180 Remove' });
  const r = scene([list]);
  r.wait(1000).say('This must be five.', { pointer: list, source: 'dictation' });
  const c = verdictOf(r);
  assert.equal(c.status, 'unverified');
  assert.equal(c.verdict.expected, 'What you pointed at is 5');
  assert.match(c.verdict.seen, /holds several values \(150, 2, 300, 180, …\), not one\. Point at the number itself, or name it: "the cart count should be 5"\./);
});

test('"this is ..." said while pointing looks at what is around the pointer', () => {
  // A heading whose words are separate elements, as on a real portfolio page.
  const h1 = el({ eid: 'p1:h1', tag: 'h1', role: 'heading', level: 1, name: 'Tanush Singhal', text: 'Tanush Singhal' });
  const first = el({ eid: 'p1:w1', tag: 'span', cls: 'word', text: 'Tanush', p: h1.eid });
  const last = el({ eid: 'p1:w2', tag: 'span', cls: 'word', text: 'Singhal', p: h1.eid });
  const photo = el({ eid: 'p1:img', tag: 'img', role: 'img', name: 'Portrait', text: 'Portrait' });
  const r = scene([first, last, h1, photo]);
  r.wait(1000).say('This is Tanush Singhal written over here.', { pointer: last, source: 'dictation' });
  r.wait(300).say('This is the image.', { pointer: photo, source: 'dictation' });
  r.wait(300).say('This is the image.', { pointer: last, source: 'dictation' });
  r.wait(300).say('These are the numbers which are correct.', { pointer: last, source: 'dictation' });
  const a = analyze(r.build());
  // The pointer was on one word; the heading around it says the whole name.
  assert.equal(check(a, 0).status, 'match');
  assert.equal(check(a, 0).verdict.seen, '"Tanush Singhal" heading says "Tanush Singhal"');
  assert.match(check(a, 0).verdict.notes.join(' '), /around the word you pointed at/);
  // "the image" is what kind of thing it is, not text to find.
  assert.equal(check(a, 1).status, 'match');
  assert.equal(check(a, 1).verdict.seen, '"Portrait" image is an image');
  assert.equal(check(a, 2).status, 'mismatch');
  assert.equal(check(a, 2).verdict.seen, '"Singhal" is not an image');
  // An opinion is kept as a note.
  assert.equal(check(a, 3).status, 'note');
  assert.match(check(a, 3).verdict.seen, /looks right or wrong, not what it should be/);
});

// ---------------------------------------------------------------------------
// string comparison
// ---------------------------------------------------------------------------

test('spoken text is compared without regard to case, punctuation or spacing', () => {
  assert.equal(compareString('Order placed!', 'equals', 'order placed').ok, true);
  assert.equal(compareString('Sign in', 'contains', 'signin').ok, true);
  assert.equal(compareString('Add two items', 'equals', 'add 2 items').ok, true);
  assert.equal(compareString('Pay later', 'equals', 'pay').ok, false);
  assert.equal(compareString('Display settings', 'contains', 'pay').ok, false, '"pay" is not a word in "display"');
  // A price is written "₹1,499.00" and said "1499 rupees": both come out the same.
  assert.equal(canon('  Total:   ₹1,499.00 '), 'total 1499.00 rupees');
  assert.equal(compareString('Total: ₹1,499', 'contains', 'total 1499 rupees').ok, true);
  assert.equal(compareString('Order 1041 is preparing. Total ₹210.', 'contains', 'Total 210 rupees').ok, true);
  assert.equal(compareString('Total: ₹1,499', 'contains', 'total 1500 rupees').ok, false);
});

test('a mis-heard word is tolerated in unquoted text, never in quoted text', () => {
  const loose = compareString('Order placed', 'contains', 'oder placed');
  assert.deepEqual(loose, { ok: true, fuzzy: true });
  assert.equal(compareString('Order placed', 'contains', 'oder placed', true).ok, false);
});
