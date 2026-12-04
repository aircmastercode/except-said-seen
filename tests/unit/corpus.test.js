// The corpus: thousands of ways of saying the same things, judged against recordings of apps
// EXPECT was not written for. Four web apps and the demo shop, recorded in a browser; and a
// REST backend and a chat bot with a chat service and a payment provider behind it, recorded
// on the wire with no browser at all. See tests/corpus/.
//
// A "wrong" verdict is one that is not true: a match where the app shows otherwise, a mismatch
// where it shows exactly that, or any verdict where none can be given. Those are what make a
// tool like this untrustworthy, so none are allowed.

import test from 'node:test';
import assert from 'node:assert/strict';
import { CASES, APPS } from '../corpus/facts.js';
import { noisy } from '../corpus/templates.js';
import { judge, summarize, describe } from '../corpus/harness.js';

function run(cases) {
  const results = [];
  for (const app of APPS) results.push(...judge(app, cases.filter((c) => c.app === app)));
  return results;
}

function assertAllRight(results, what) {
  const { total, groups } = summarize(results);
  const sample = (kind) => groups.filter(([key]) => key.startsWith(kind)).slice(0, 6).map(([key, list]) => `\n  ${list.length} × ${key}\n      ${describe(list[0]).slice(0, 280)}`).join('');
  assert.equal(total.wrong, 0, `${total.wrong} ${what} were given a verdict that is not true.${sample('wrong')}`);
  assert.equal(total.missed, 0, `${total.missed} ${what} were left unjudged.${sample('missed')}`);
  for (const r of results) {
    for (const c of r.checks) assert.notEqual(c.verdict.reason, 'error', `the engine threw on: ${describe(r)}\n${c.verdict.error || ''}`);
  }
}

test(`all ${CASES.length} sentences of the corpus are judged correctly`, () => {
  assertAllRight(run(CASES), 'sentences');
});

// The same sentences the way they are spoken: "okay so ...", "... right", "... I think".
// Every third one keeps the run short; `npm run corpus -- --noise` runs them all.
test('sentences wrapped in spoken filler are judged the same', () => {
  const spoken = noisy(CASES).filter((c, i) => i % 3 === 0);
  assertAllRight(run(spoken), 'sentences with filler');
});
