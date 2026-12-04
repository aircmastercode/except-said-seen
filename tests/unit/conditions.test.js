// "When X, Y should be Z": the three things X can be.
//
//   an action the tester does      "when I click pay, ..."            wait for it, then judge
//   the same, said of the thing    "once the order is placed, ..."    the same
//   a state that has to hold       "when the cart is empty, ..."      check it first; judge only if it holds
//
// The third is where a tool can be confidently wrong: judging "the button should be disabled"
// while the cart is not empty would be a verdict about something the tester never claimed.

import test from 'node:test';
import assert from 'node:assert/strict';
import { analyze, parseUtterance } from '../../engine/index.js';
import { Recording, el, check } from './helpers.js';

const cond = (s, heard) => parseUtterance(s, heard).expectations.map((e) => ({
  kind: e.kind,
  cond: e.cond ? `${e.cond.keyword} ${e.cond.verb}: ${e.cond.phrase}${e.cond.passive ? ' (passive)' : ''} [${e.cond.tense}]` : undefined,
  when: e.when ? `${e.when.negated ? 'not ' : ''}${e.when.text} => ${e.when.expectations.map((k) => k.understood).join(' & ')}` : undefined
}));

test('a condition is an action, the same action said of its object, or a state', () => {
  assert.deepEqual(cond('when I click pay it should show an error'), [{ kind: 'exists', cond: 'when click: pay [present]', when: undefined }]);
  assert.deepEqual(cond('after deleting the item the count should be 2'), [{ kind: 'text', cond: 'after delete: item [past]', when: undefined }]);
  assert.deepEqual(cond('after choosing express the total should be 350'), [{ kind: 'text', cond: 'after choose: express [past]', when: undefined }]);
  assert.deepEqual(cond('once the order is placed the total should be 300'), [{ kind: 'text', cond: 'once place: order (passive) [present]', when: undefined }]);
  assert.deepEqual(cond('when the form is submitted I should see a success message'), [{ kind: 'exists', cond: 'when submit: form (passive) [present]', when: undefined }]);
  assert.deepEqual(cond('once the coupon has been applied, the total should be 270'), [{ kind: 'text', cond: 'once apply: coupon (passive) [past]', when: undefined }]);
  // A state: read as a statement of its own, to be checked first.
  assert.deepEqual(cond('when the total is 0, the checkout button should be disabled'), [{ kind: 'state', cond: undefined, when: 'the total is 0 => "total" is 0' }]);
  assert.deepEqual(cond('when the total is 0 the checkout button should be disabled'), [{ kind: 'state', cond: undefined, when: 'the total is 0 => "total" is 0' }], 'with no comma, as speech arrives');
  assert.deepEqual(cond('if the role is admin the delete button should be visible'), [{ kind: 'exists', cond: undefined, when: 'the role is admin => "role" says "admin"' }]);
  assert.deepEqual(cond('unless the terms checkbox is checked, the submit button should be disabled'), [{ kind: 'state', cond: undefined, when: 'not the terms checkbox is checked => "terms checkbox" is checked' }]);
  // "Checked" and "selected" say how something is; they are not actions to wait for.
  assert.equal(cond('when the checkbox is checked the button should be enabled')[0].cond, undefined);
  assert.match(cond('when the checkbox is checked the button should be enabled')[0].when, /^the checkbox is checked/);
  // Not conditions at all: there is no statement in them.
  assert.equal(cond('when ready it should say done')[0].when, undefined);
  assert.equal(cond('it should say click here when ready')[0].cond, undefined);
  // What is done to a service is only read that way when a service is being recorded.
  const wire = { wire: true, wireOnly: true, peers: [] };
  assert.equal(cond('when I post an order the total should be 300', wire)[0].cond, 'when post: an order [present]');
  assert.equal(cond('it should return 201 when I post an order', wire)[0].cond, 'when post: an order [present]');
  assert.equal(cond('after creating a user the id should be 6', wire)[0].cond, 'after create: a user [past]');
  assert.equal(cond('when a user is created the id should be a number', wire)[0].cond, 'when create: user (passive) [present]');
  assert.equal(cond('when I post an order the total should be 300')[0].cond, undefined, 'on a page, "post" is not something a tester does');
});

const total = (text) => el({ eid: 'p1:total', tag: 'span', testid: 'total', name: 'Total', text });
const checkout = (disabled) => el({ eid: 'p1:checkout', tag: 'button', role: 'button', name: 'Checkout', text: 'Checkout', st: { disabled: disabled ? 1 : 0 }, loc: { role: 'button', name: 'Checkout' } });

test('a state that has to hold is checked first, and what follows is judged only if it holds', () => {
  const judged = (totalText, disabled, said) => {
    const rec = new Recording();
    rec.page('http://app.test/cart', 'Cart').full([total(totalText), checkout(disabled)]);
    rec.wait(2000).say(said);
    return check(analyze(rec.build(), { now: rec.t + 6000 }), 0);
  };
  const said = 'when the total is 0, the checkout button should be disabled';
  // It holds, and so does what follows.
  const ok = judged('0', true, said);
  assert.equal(ok.status, 'match');
  assert.deepEqual(ok.verdict.notes, ['checked because the total is 0: "Total" shows 0']);
  // It holds, and what follows does not: a real mismatch.
  const bad = judged('0', false, said);
  assert.equal(bad.status, 'mismatch');
  assert.match(bad.verdict.seen, /Checkout.*is enabled/);
  // It does not hold. Whether the button is disabled says nothing about the claim: no verdict.
  for (const disabled of [true, false]) {
    const idle = judged('300', disabled, said);
    assert.equal(idle.status, 'unverified', `button ${disabled ? 'disabled' : 'enabled'}`);
    assert.equal(idle.verdict.seen, 'This applies when the total is 0, and that is not so now: "Total" shows 300. So there was nothing to check.');
    assert.equal(idle.verdict.reason, 'condition-not-met');
  }
  // The condition names something EXPECT cannot find: it says so, and judges nothing.
  const lost = judged('0', true, 'when the basket weight is 0, the checkout button should be disabled');
  assert.equal(lost.status, 'unverified');
  assert.match(lost.verdict.seen, /^EXPECT could not tell whether "the basket weight is 0" holds: /);
  assert.equal(lost.verdict.reason, 'condition-unverified');
  // "Unless" turns the condition round.
  assert.equal(judged('300', false, 'unless the total is 0, the checkout button should be enabled').status, 'match');
  assert.equal(judged('0', true, 'unless the total is 0, the checkout button should be enabled').status, 'unverified');
});

const place = el({ eid: 'p1:place', tag: 'button', role: 'button', name: 'Place order', text: 'Place order', loc: { role: 'button', name: 'Place order' } });
const done = el({ eid: 'p1:done', tag: 'div', role: 'status', kinds: ['success'], text: 'Order placed!' });

test('"once the order is placed" waits for the click that places it', () => {
  // Said after doing it.
  const after = new Recording();
  after.page('http://app.test/checkout', 'Checkout').full([place]);
  after.wait(1000).click(place).wait(200).snap([done]).settle(100);
  after.wait(2500).say('once the order is placed I should see a success message');
  const a = analyze(after.build(), { now: after.t + 6000 });
  assert.equal(check(a, 0).status, 'match');
  assert.equal(check(a, 0).timing.triggerId, 'a1');
  assert.equal(check(a, 0).timing.anchor, 'now');

  // Said before doing it: nothing is judged until the order is placed.
  const before = new Recording();
  before.page('http://app.test/checkout', 'Checkout').full([place]);
  before.wait(2500).say('when the order is placed, I should see a success message');
  const waiting = analyze(before.build({ stopped: false }), { now: before.t + 3000 });
  assert.equal(check(waiting, 0).status, 'pending');
  assert.equal(check(waiting, 0).verdict.seen, 'Waiting for your next action…');
  before.wait(1500).click(place).wait(200).snap([done]).settle(100).wait(2000);
  const b = analyze(before.build(), { now: before.t + 6000 });
  assert.equal(check(b, 0).status, 'match');
  assert.equal(check(b, 0).timing.anchor, 'next');

  // The recording ends without it: there was nothing to judge, and it says so.
  const never = new Recording();
  never.page('http://app.test/checkout', 'Checkout').full([place]);
  never.wait(2500).say('when the order is placed, I should see a success message');
  const n = analyze(never.build(), { now: never.t + 6000 });
  assert.equal(check(n, 0).status, 'unverified');
  assert.match(check(n, 0).verdict.seen, /the recording ended before one/);
});
