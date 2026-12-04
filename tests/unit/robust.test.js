// Nothing a person can say, and nothing a page can contain, may make the engine throw.
//
// These tests feed it thousands of generated sentences (word salad built from its own
// vocabulary, other scripts, punctuation, very long input) and deliberately damaged recordings,
// and check three things: it never throws, it always answers in the same shape, and it never
// contradicts itself.

import test from 'node:test';
import assert from 'node:assert/strict';
import { parseUtterance } from '../../engine/parse.js';
import { analyze } from '../../engine/analyze.js';
import { toPlaywright } from '../../engine/export-playwright.js';
import { toMarkdown } from '../../engine/report-md.js';
import { recording } from '../corpus/harness.js';
import { CASES, APPS } from '../corpus/facts.js';

/** A small seeded generator, so a failure can be reproduced. */
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const WORDS = [
  'the', 'a', 'an', 'my', 'this', 'that', 'it', 'there', 'i', 'we', 'you', 'should', 'must', 'not', 'no', 'never', 'be', 'is', 'are', 'was',
  'expect', 'see', 'show', 'say', 'says', 'display', 'have', 'has', 'to', 'of', 'in', 'on', 'at', 'for', 'from', 'with', 'by', 'and', 'or', 'but',
  'when', 'if', 'after', 'once', 'click', 'press', 'type', 'cart', 'count', 'total', 'price', 'button', 'field', 'link', 'page', 'error', 'success',
  'message', 'dialog', 'toast', 'users', 'rows', 'items', 'tasks', 'first', 'last', 'second', 'next', 'previous', 'all', 'every', 'both', 'each',
  'visible', 'hidden', 'disabled', 'enabled', 'checked', 'selected', 'active', 'open', 'closed', 'empty', 'on', 'off', 'more', 'less', 'than',
  'at least', 'at most', 'between', 'exactly', 'about', 'equal', 'same', 'different', 'go', 'up', 'down', 'increase', 'decrease', 'change',
  'request', 'api', 'server', 'status', 'return', 'fail', 'succeed', 'work', 'console', 'url', 'title', 'here', 'now', 'right', 'okay', 'please',
  'hona', 'chahiye', 'nahi', 'dikhna', 'mein', 'par', 'ka', 'ki', 'koi', 'do', 'teen', 'das', 'zposs', 'qzq0qzq', 'undefined', 'null', 'NaN',
  // Names every object answers to: a lookup table must not.
  'constructor', 'prototype', '__proto__', 'toString', 'valueOf', 'hasOwnProperty', 'isPrototypeOf', '__defineGetter__', 'length', 'name',
  '0', '1', '2', '3', '10', '12.5', '1,499', '100%', '₹300', '$5', '-4', '1e9', '007', '3rd', '401', '500', '/api/orders', 'https://x.test/a?b=c',
  '"', "'", '`', '(', ')', '[', ']', '{', '}', ',', '.', ';', ':', '!', '?', '-', '—', '/', '\\', '*', '+', '=', '<', '>', '&', '|', '%', '#', '@',
  'कार्ट', 'खाली', '购物车', 'سلة', '🛒', '👍', 'é', 'ñ', '\u200b', '\uE000', "'s", "it's", "user's", '\t', '\n', '  '
];

function salad(next) {
  const n = 1 + Math.floor(next() * 14);
  const out = [];
  for (let i = 0; i < n; i++) out.push(WORDS[Math.floor(next() * WORDS.length)]);
  return out.join(next() < 0.1 ? '' : ' ');
}

const ODD_INPUTS = [
  '', ' ', '\n\n', '.', '...', '???', '"', '""', '"unterminated', "it's", "'s", 'should', 'should should should', 'not not not', 'the the the',
  'no', 'expect', 'i expect', 'i expect to', 'to be', 'be', '0', '-', '--', '1 2 3 4 5', 'should be', 'should not', 'it should', 'this', 'this this',
  'x'.repeat(5000), 'the total should be '.repeat(200), 'a,'.repeat(500), 'and '.repeat(300), '('.repeat(200), 'qzq9qzq', 'qzq0qzq should be qzq1qzq',
  'the "unclosed should be 2', 'the total should be 1e400', 'the total should be 99999999999999999999999', 'count should be -0', 'between and',
  'between 5 and', 'at least', 'more than', 'the first second third last item', 'when when when i click', 'if if', 'after i click i click i click it should',
  'zposs', 'the zposs zposs', "the user's's name", 'undefined should be null', 'constructor should be prototype', '__proto__ should be visible',
  'toString', 'hasOwnProperty should be 2', '<script>alert(1)</script> should be visible', '${x} should be `y`', '\\d+ should be \\b', '[a-z] should say (x',
  'the total should be ₹', 'रकम 300 होनी चाहिए', 'कार्ट खाली होना चाहिए', '购物车应该是空的', 'السلة يجب أن تكون فارغة', '🛒 should be 2', 'the 🛒 count should be 👍'
];

const STATUSES = new Set(['match', 'mismatch', 'unverified', 'note', 'pending']);

/** A value that leaked out of the code ("undefined", "NaN", "[object Object]") rather than out of what was said. */
// (What a page or a log said is quoted, and may say "undefined" itself: that is evidence, not a leak.)
const garbled = (text, said) => /\[object |\bundefined\b|\bNaN\b/.test(String(text).replace(/"[^"]*"/g, '""')) && !/undefined|nan|object/i.test(said);

test('the parser never throws and always answers in the same shape', () => {
  const next = rng(20261204);
  const inputs = [...ODD_INPUTS];
  for (let i = 0; i < 4000; i++) inputs.push(salad(next));
  for (const said of inputs) {
    let parsed;
    assert.doesNotThrow(() => { parsed = parseUtterance(said); }, `parseUtterance threw on ${JSON.stringify(said.slice(0, 120))}`);
    assert.equal(typeof parsed.normalized, 'string');
    assert.ok(Array.isArray(parsed.expectations));
    for (const e of parsed.expectations) {
      assert.equal(typeof e.kind, 'string', `an expectation without a kind, from ${JSON.stringify(said.slice(0, 120))}`);
      if (e.kind === 'note') assert.ok(e.why, `a note without a reason, from ${JSON.stringify(said.slice(0, 120))}`);
      else assert.ok(typeof e.understood === 'string' && !garbled(e.understood, said), `a garbled reading "${e.understood}" from ${JSON.stringify(said.slice(0, 120))}`);
      // The placeholders the parser works with never come back out (unless they were typed in).
      const shownBack = JSON.stringify([e.understood, e.value, e.text, e.target && e.target.phrase]);
      assert.ok(!/[\uE000-\uF8FF]/.test(shownBack) && (/qzq\d+qzq/i.test(said) || !/qzq\d+qzq/.test(shownBack)), `an internal marker leaked from ${JSON.stringify(said.slice(0, 120))}`);
    }
  }
});

test('parsing takes no noticeable time, even for very long input', () => {
  const long = ['the cart count should be 2 and '.repeat(400), 'a '.repeat(8000), `${'very '.repeat(3000)}long`, 'x,'.repeat(4000)];
  for (const said of long) {
    const started = Date.now();
    parseUtterance(said);
    assert.ok(Date.now() - started < 3000, `parsing ${said.length} characters took ${Date.now() - started} ms`);
  }
});

test('judging generated sentences against real recordings never throws or reports an internal error', () => {
  const next = rng(77);
  for (const app of APPS) {
    const rec = recording(app);
    const marks = Object.values(rec.marks);
    const utterances = [];
    for (let i = 0; i < 400; i++) {
      const m = marks[Math.floor(next() * marks.length)];
      const text = i < ODD_INPUTS.length ? ODD_INPUTS[i] : salad(next);
      // Said at a checkpoint, or at a moment that makes no sense: before the page, long after it.
      const when = next() < 0.1 ? rec.startedAt - 5000 : next() < 0.1 ? (rec.stoppedAt || m.t) + 60000 : m.t + 1;
      utterances.push({ id: `f${i}`, t1: when, text, raw: text, source: 'dictation', pointerEid: next() < 0.5 ? m.pointerEid : 'nope:1', pointer: next() < 0.5 ? m.pointer : undefined });
    }
    let analysis;
    assert.doesNotThrow(() => { analysis = analyze({ events: rec.events, utterances, startedAt: rec.startedAt, stoppedAt: rec.stoppedAt, target: rec.target }); }, `analyze threw on ${app}`);
    for (const it of analysis.items) {
      assert.ok(STATUSES.has(it.status), `unknown status ${it.status}`);
      for (const c of it.checks) {
        assert.ok(STATUSES.has(c.status));
        assert.notEqual(c.verdict.reason, 'error', `internal error on ${JSON.stringify(it.utterance.text.slice(0, 120))} (${app}): ${c.verdict.error}`);
        assert.equal(typeof c.verdict.seen, 'string');
        assert.ok(!garbled(`${c.verdict.expected} ${c.verdict.seen}`, it.utterance.text), `garbled verdict for ${JSON.stringify(it.utterance.text.slice(0, 120))}: ${c.verdict.expected} | ${c.verdict.seen}`);
      }
    }
    // What comes out can always be turned into a report and a test.
    assert.doesNotThrow(() => toMarkdown(analysis, { target: rec.target }), `the report could not be written for ${app}`);
    assert.doesNotThrow(() => toPlaywright(analysis, { baseUrl: 'http://localhost:3000' }), `the test could not be exported for ${app}`);
  }
});

test('a damaged recording is judged without throwing', () => {
  const rec = recording('tasks');
  const says = [
    { id: 'a', t1: rec.marks.loaded.t + 1, text: 'there should be 3 tasks' },
    { id: 'b', t1: rec.marks.loaded.t + 1, text: 'the first task should be Write report' },
    { id: 'c', t1: rec.marks.added.t + 1, text: 'the items left should go up' },
    { id: 'd', t1: rec.marks.loaded.t + 1, text: 'this should be checked', pointerEid: 'missing:9' }
  ];
  const clone = (x) => JSON.parse(JSON.stringify(x));
  const damage = [
    ['no events', () => []],
    ['only junk', () => [null, undefined, 5, 'x', {}, { k: 'snap' }, { k: 'snap', els: 'nope' }, { k: 'action' }, { k: 'net' }, { k: 'nope', t: 1 }].filter((e) => e && typeof e === 'object')],
    ['events out of order', () => clone(rec.events).reverse()],
    ['every other event missing', () => clone(rec.events).filter((e, i) => i % 2 === 0)],
    ['no timestamps', () => clone(rec.events).map((e) => { const c = { ...e }; delete c.t; return c; })],
    ['elements that are their own parent', () => clone(rec.events).map((e) => (e.k === 'snap' && Array.isArray(e.els) ? { ...e, els: e.els.map((d) => ({ ...d, p: d.eid })) } : e))],
    ['parents in a loop', () => clone(rec.events).map((e) => {
      if (e.k !== 'snap' || !Array.isArray(e.els) || e.els.length < 2) return e;
      const els = e.els.map((d, i, all) => ({ ...d, p: all[(i + 1) % all.length].eid }));
      return { ...e, els };
    })],
    ['elements with no fields', () => clone(rec.events).map((e) => (e.k === 'snap' && Array.isArray(e.els) ? { ...e, els: e.els.map((d) => ({ eid: d.eid })) } : e))],
    ['fields of the wrong type', () => clone(rec.events).map((e) => (e.k === 'snap' && Array.isArray(e.els) ? { ...e, els: e.els.map((d) => ({ ...d, text: 42, name: { a: 1 }, cls: ['x'], st: 'yes', kinds: 'toast', box: 'big', value: null, role: 7 })) } : e))],
    ['very long text everywhere', () => clone(rec.events).map((e) => (e.k === 'snap' && Array.isArray(e.els) ? { ...e, els: e.els.map((d) => ({ ...d, text: 'lorem ipsum '.repeat(2000) })) } : e))],
    ['the same element many times', () => clone(rec.events).map((e) => (e.k === 'snap' && Array.isArray(e.els) ? { ...e, els: [...e.els, ...e.els, ...e.els] } : e))],
    ['requests with nothing in them', () => [...clone(rec.events), { k: 'net', t: rec.marks.loaded.t }, { k: 'net', t: rec.marks.loaded.t, url: null, status: 'x', method: 5 }, { k: 'console', t: rec.marks.loaded.t }, { k: 'error', t: rec.marks.loaded.t }, { k: 'nav', t: rec.marks.loaded.t }, { k: 'page', t: rec.marks.loaded.t }]]
  ];
  for (const [what, make] of damage) {
    let analysis;
    assert.doesNotThrow(() => { analysis = analyze({ events: make(), utterances: says, startedAt: rec.startedAt, stoppedAt: rec.stoppedAt }); }, `analyze threw on a recording with ${what}`);
    for (const it of analysis.items) {
      for (const c of it.checks) assert.notEqual(c.verdict.reason, 'error', `internal error with ${what}, on "${it.utterance.text}": ${c.verdict.error}`);
    }
    assert.doesNotThrow(() => toMarkdown(analysis, {}), `the report could not be written with ${what}`);
    assert.doesNotThrow(() => toPlaywright(analysis, { baseUrl: 'http://localhost:3000' }), `the test could not be exported with ${what}`);
  }
});

test('a sentence and its opposite are never both true, or both false', () => {
  // "X should be Y" and "X should not be Y", said at the same moment about the same thing.
  const flip = (say) => {
    if (/\bshould not\b|shouldn't|must not|\bis not\b|\bno\b|\bnot\b|nahi|\bnever\b/i.test(say)) return null;
    if (/\bshould (?:still |now |only )?(?:be|say|show|display|read|equal|contain)\b/.test(say)) return say.replace(/\bshould\b/, 'should not');
    return null;
  };
  const pairs = [];
  for (const c of CASES) {
    if (!['number', 'text', 'state'].includes(c.family) || /at least|at most|more than|less than|greater|above|below|between|exactly|no more|trailing|narration|fillers|hinglish|think|come to/.test(c.template)) continue;
    const opposite = flip(c.say);
    if (opposite && pairs.length < 4000 && (pairs.length % 1 === 0)) pairs.push([c, opposite]);
  }
  assert.ok(pairs.length > 1500, `only ${pairs.length} pairs were built`);
  const byApp = new Map();
  for (const [c, opposite] of pairs) {
    if (!byApp.has(c.app)) byApp.set(c.app, []);
    byApp.get(c.app).push({ c, opposite });
  }
  for (const [app, list] of byApp) {
    const rec = recording(app);
    const utterances = [];
    list.forEach(({ c, opposite }, i) => {
      const m = rec.marks[c.at];
      utterances.push({ id: `p${i}`, t1: m.t + 1, text: c.say, pointerEid: m.pointerEid, pointer: m.pointer });
      utterances.push({ id: `n${i}`, t1: m.t + 1, text: opposite, pointerEid: m.pointerEid, pointer: m.pointer });
    });
    const analysis = analyze({ events: rec.events, utterances, startedAt: rec.startedAt, stoppedAt: rec.stoppedAt, target: rec.target });
    const status = new Map(analysis.items.map((it) => [it.utterance.id, it.status]));
    list.forEach(({ c, opposite }, i) => {
      const a = status.get(`p${i}`);
      const b = status.get(`n${i}`);
      const verdicts = [a, b].filter((s) => s === 'match' || s === 'mismatch');
      if (verdicts.length === 2) assert.notEqual(a, b, `[${app}@${c.at}] "${c.say}" and "${opposite}" were both judged ${a}`);
    });
  }
});
