// The corpus: thousands of ways of saying the same things, judged against recordings of four
// apps EXPECT was not written for, plus the demo shop. See tests/corpus/.
//
// A "wrong" verdict is one that is not true: a match where the page shows otherwise, a mismatch
// where it shows exactly that, or any verdict where none can be given. Those are what make a
// tool like this untrustworthy, so the number allowed here only ever goes down.

import test from 'node:test';
import assert from 'node:assert/strict';
import { CASES, APPS } from '../corpus/facts.js';
import { judge, summarize, describe } from '../corpus/harness.js';

// Known gaps, to be closed. Do not raise these.
const ALLOWED_WRONG = 131;
const ALLOWED_MISSED = 41;

let judged = null;
const results = () => {
  if (!judged) {
    judged = [];
    for (const app of APPS) judged.push(...judge(app, CASES.filter((c) => c.app === app)));
  }
  return judged;
};

test(`the corpus of ${CASES.length} spoken sentences is judged correctly`, () => {
  const { total, groups } = summarize(results());
  const sample = (kind) => groups.filter(([key]) => key.startsWith(kind)).slice(0, 5).map(([key, list]) => `\n  ${list.length} × ${key}\n      ${describe(list[0]).slice(0, 260)}`).join('');
  assert.ok(total.wrong <= ALLOWED_WRONG, `${total.wrong} sentences were given a verdict that is not true (allowed: ${ALLOWED_WRONG}).${sample('wrong')}`);
  assert.ok(total.missed <= ALLOWED_MISSED, `${total.missed} sentences were left unjudged (allowed: ${ALLOWED_MISSED}).${sample('missed')}`);
  assert.equal(total.ok + total.wrong + total.missed, CASES.length);
});

test('no sentence in the corpus makes the engine throw', () => {
  for (const r of results()) {
    for (const c of r.checks) assert.notEqual(c.verdict.reason, 'error', `${describe(r)}\n${c.verdict.error || ''}`);
  }
});
