// The hero flow, end to end through the engine: a shop with three real bugs, a reporter
// who says what they expect at each step, and the verdicts EXPECT must reach.

import test from 'node:test';
import assert from 'node:assert/strict';
import { analyze } from '../../engine/analyze.js';
import { Recording, el, check } from './helpers.js';

function shop() {
  const header = el({ eid: 'p1:header', tag: 'header', role: 'banner' });
  const cartBtn = el({ eid: 'p1:cartbtn', tag: 'button', role: 'button', testid: 'cart-button', name: 'Cart', text: 'Cart 0', p: header.eid, sel: '[data-testid="cart-button"]' });
  const badge = (n) => el({ eid: 'p1:badge', tag: 'span', testid: 'cart-count', cls: 'badge', kinds: ['badge'], text: String(n), p: cartBtn.eid, sel: '[data-testid="cart-count"]', loc: { testid: 'cart-count' } });
  const product = (slug, title, price, y) => {
    const card = el({ eid: `p1:card-${slug}`, tag: 'article', cls: 'product-card', testid: `product-${slug}`, text: `${title} ₹${price} Add to cart`, box: [0, y, 300, 200] });
    return [
      card,
      el({ eid: `p1:title-${slug}`, tag: 'h3', role: 'heading', level: 3, text: title, p: card.eid, ctx: title, box: [0, y, 200, 20] }),
      el({ eid: `p1:price-${slug}`, tag: 'span', cls: 'price', text: `₹${price}`, p: card.eid, ctx: title, box: [0, y + 30, 60, 20] }),
      el({ eid: `p1:add-${slug}`, tag: 'button', role: 'button', testid: `add-${slug}`, name: 'Add to cart', text: 'Add to cart', p: card.eid, ctx: title, sel: `[data-testid="add-${slug}"]`, loc: { testid: `add-${slug}` }, box: [0, y + 60, 120, 30] })
    ];
  };
  return { header, cartBtn, badge, products: [...product('masala-chai', 'Masala Chai', 150, 100), ...product('filter-coffee', 'Filter Coffee', 180, 320), ...product('samosa', 'Samosa', 90, 540)] };
}

function heroRecording() {
  const s = shop();
  const add = s.products.find((d) => d.testid === 'add-masala-chai');
  const r = new Recording();
  r.page('http://localhost:3000/shop/', 'Tapri').full([s.header, s.cartBtn, s.badge(0), ...s.products]);

  // Add Masala Chai twice. The badge counts lines, not quantity: it stops at 1.
  r.wait(2000).click(add).wait(60).snap([s.badge(1)]).settle(80);
  r.wait(1500).click(add).settle(120);
  r.wait(2500).say('I expect the cart count to be two.');

  // Go to checkout: the form is empty but "Place order" is enabled.
  const h1 = el({ eid: 'p1:h1', tag: 'h1', role: 'heading', level: 1, text: 'Checkout' });
  const form = el({ eid: 'p1:form', tag: 'form', role: 'form', name: 'Delivery details' });
  const nameField = el({ eid: 'p1:name', tag: 'input', role: 'textbox', label: 'Full name', nameAttr: 'name', value: '', st: { required: true }, p: form.eid, sel: '#name' });
  const emailField = el({ eid: 'p1:email', tag: 'input', role: 'textbox', label: 'Email', nameAttr: 'email', value: '', st: { required: true }, p: form.eid, sel: '#email' });
  const summary = el({ eid: 'p1:summary', tag: 'section', cls: 'order-summary', name: 'Order summary' });
  const totalRow = el({ eid: 'p1:totalrow', tag: 'div', cls: 'row total', text: 'Total ₹300', p: summary.eid });
  const totalLabel = el({ eid: 'p1:totallabel', tag: 'span', text: 'Total', p: totalRow.eid, box: [0, 400, 60, 20] });
  const totalValue = el({ eid: 'p1:totalvalue', tag: 'span', testid: 'order-total', text: '₹300', p: totalRow.eid, box: [200, 400, 60, 20], sel: '[data-testid="order-total"]' });
  const place = el({ eid: 'p1:place', tag: 'button', role: 'button', testid: 'place-order', name: 'Place order', text: 'Place order', st: {}, p: form.eid, sel: '[data-testid="place-order"]', loc: { testid: 'place-order' } });
  r.wait(1500).click(s.cartBtn).wait(40).nav('http://localhost:3000/shop/checkout')
    .snap([h1, form, nameField, emailField, summary, totalRow, totalLabel, totalValue, place], s.products.map((d) => d.eid)).settle(100);
  r.wait(3000).say('The place order button should be disabled.');
  r.wait(1500).say('I should be on the checkout page');
  r.wait(1500).say('the total should be 300 rupees');

  // Pay anyway: the server says 400, the page says "Order placed!".
  const toast = el({ eid: 'p1:toast', tag: 'div', role: 'status', testid: 'toast', cls: 'toast success', kinds: ['toast', 'success'], text: 'Order placed!', sel: '[data-testid="toast"]' });
  r.wait(1500).click(place).wait(10).net('POST', 'http://localhost:3000/shop/api/orders', 400, { resBody: '{"error":"validation_failed"}' })
    .wait(90).consoleError("TypeError: Cannot read properties of undefined (reading 'id')")
    .wait(50).snap([toast]).settle(50);
  r.wait(3000).snap([], [toast]);              // the toast fades before the reporter finishes speaking
  r.wait(800).say('I expect an error, not success', { speakMs: 2500 });
  r.wait(1500).say('there should be no console errors');
  r.wait(1500).say('the orders api should return 200');
  return r.build();
}

test('hero flow: three bugs are caught, correct things are confirmed', () => {
  const a = analyze(heroRecording());

  // 1. Cart badge shows 1 after adding two.
  const cart = check(a, 0);
  assert.equal(cart.status, 'mismatch');
  assert.equal(cart.verdict.actual, 1);
  assert.match(cart.verdict.expected, /"Cart count".* is 2/);
  assert.match(cart.verdict.seen, /shows 1/);
  assert.equal(cart.verdict.element.sel, '[data-testid="cart-count"]');
  assert.equal(cart.headline, '"Cart count" badge shows 1 instead of 2');

  // 2. Place order is enabled with an empty form.
  const pay = check(a, 1);
  assert.equal(pay.status, 'mismatch');
  assert.match(pay.verdict.seen, /"Place order" button is enabled/);

  // Things that are right are reported as right.
  assert.equal(check(a, 2).status, 'match', 'on the checkout page');
  const total = check(a, 3);
  assert.equal(total.status, 'match', JSON.stringify(total.verdict));
  assert.equal(total.verdict.actual, 300);

  // 3. Success toast although the order failed - and the toast had already faded.
  const error = check(a, 4, 0);
  assert.equal(error.status, 'mismatch');
  assert.match(error.verdict.seen, /No error message appeared\. Instead, a success message appeared: "Order placed!"/);
  assert.equal(error.verdict.related.requests[0].status, 400, 'the failed request is attached as evidence');
  assert.match(error.verdict.related.console[0].text, /TypeError/);
  const noSuccess = check(a, 4, 1);
  assert.equal(noSuccess.status, 'mismatch');
  assert.match(noSuccess.verdict.seen, /A success message appeared .*"Order placed!"/);

  assert.equal(check(a, 5).status, 'mismatch', 'console error is reported');
  const api = check(a, 6);
  assert.equal(api.status, 'mismatch');
  assert.match(api.verdict.seen, /POST \/shop\/api\/orders returned 400/);

  assert.deepEqual(
    { match: a.summary.match, mismatch: a.summary.mismatch, unverified: a.summary.unverified },
    { match: 2, mismatch: 6, unverified: 0 }
  );
  assert.match(a.title, /^"Cart count" badge shows 1 instead of 2 \(\+5 more\)$/);
});

test('hero flow: steps to reproduce read like a human wrote them', () => {
  const a = analyze(heroRecording());
  assert.deepEqual(a.steps.map((s) => s.text), [
    'Open http://localhost:3000/shop/',
    'Click "Add to cart" button in "Masala Chai"',
    'Click "Add to cart" button in "Masala Chai"',
    'Click "Cart" button',
    'Click "Place order" button'
  ]);
  // Each expectation knows which step it follows.
  assert.deepEqual(a.items.map((it) => it.afterStep), [3, 4, 4, 4, 5, 5, 5]);
});

test('while recording, an expectation waits for the page to settle before it is judged', () => {
  const s = shop();
  const add = s.products.find((d) => d.testid === 'add-masala-chai');
  const r = new Recording();
  r.page('http://localhost:3000/shop/', 'Tapri').full([s.header, s.cartBtn, s.badge(0), ...s.products]);
  r.wait(1000).click(add);                    // no settle reported yet
  r.wait(300).say('cart count should be 1', { speakMs: 200 });
  const live = analyze(r.build({ stopped: false }), { now: r.t + 100 });
  assert.equal(check(live, 0).status, 'pending');

  // The update lands and the page settles: now it can be judged.
  r.wait(200).snap([s.badge(1)]).settle(50);
  const later = analyze(r.build({ stopped: false }), { now: r.t + 5000 });
  assert.equal(check(later, 0).status, 'match');
});
