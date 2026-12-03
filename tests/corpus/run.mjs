// Runs the corpus of spoken sentences against the recorded fixture apps and prints what was
// judged wrongly, grouped by the way it was phrased.
//
//   npm run corpus                         everything
//   npm run corpus -- --app admin          one app
//   npm run corpus -- --family count       one family (number, text, state, see, count, page, change, request, message, pointing)
//   npm run corpus -- --grep "items left"  sentences or templates matching a pattern
//   npm run corpus -- --noise              every sentence again with spoken filler around it
//   npm run corpus -- --outcome wrong      only false verdicts (or: missed)
//   npm run corpus -- --show 5 --groups 40 how much to print
//
// "wrong" is a verdict that is not true. "missed" is no verdict where one was expected.

import { CASES, APPS } from './facts.js';
import { noisy } from './templates.js';
import { judge, summarize, describe } from './harness.js';

const arg = (name, fallback) => { const i = process.argv.indexOf(`--${name}`); return i === -1 ? fallback : process.argv[i + 1]; };
const flag = (name) => process.argv.includes(`--${name}`);

let cases = CASES;
if (flag('noise')) cases = noisy(cases);
if (arg('app')) cases = cases.filter((c) => c.app === arg('app'));
if (arg('family')) cases = cases.filter((c) => c.family === arg('family'));
if (arg('at')) cases = cases.filter((c) => c.at === arg('at'));
if (arg('grep')) { const rx = new RegExp(arg('grep'), 'i'); cases = cases.filter((c) => rx.test(c.say) || rx.test(c.template)); }

const started = Date.now();
const results = [];
for (const app of APPS) {
  const mine = cases.filter((c) => c.app === app);
  if (mine.length) results.push(...judge(app, mine));
}
const { total, groups } = summarize(results);

const show = Number(arg('show', 2));
const max = Number(arg('groups', 60));
const only = arg('outcome');
let printed = 0;
for (const [key, list] of groups) {
  if (only && !key.startsWith(only)) continue;
  if (printed++ >= max) break;
  console.log(`\n${String(list.length).padStart(4)} × ${key}`);
  for (const r of list.slice(0, show)) console.log('       ' + describe(r).slice(0, Number(arg('width', 330))));
}

const families = {};
for (const r of results) {
  families[r.family] = families[r.family] || { ok: 0, wrong: 0, missed: 0 };
  families[r.family][r.outcome] += 1;
}
console.log('');
for (const [name, f] of Object.entries(families)) {
  const all = f.ok + f.wrong + f.missed;
  console.log(`${name.padEnd(9)} ${String(f.ok).padStart(5)} / ${String(all).padEnd(5)} right   ${String(f.wrong).padStart(4)} wrong   ${String(f.missed).padStart(4)} missed`);
}
console.log(`\n${results.length} sentences in ${((Date.now() - started) / 1000).toFixed(1)} s: ${total.ok} right, ${total.wrong} wrong, ${total.missed} missed (${groups.length} failing groups)`);
process.exitCode = total.wrong ? 1 : 0;
