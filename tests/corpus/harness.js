// Replays spoken sentences against a recording made by the real recorder (tests/fixtures/
// recordings) and reports how EXPECT judged each one. No browser is needed.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { analyze } from '../../engine/analyze.js';

const DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '../fixtures/recordings');
const cache = new Map();

export function recording(app, dir = DIR) {
  const key = `${dir}/${app}`;
  if (!cache.has(key)) cache.set(key, JSON.parse(fs.readFileSync(path.join(dir, `${app}.json`), 'utf8')));
  return cache.get(key);
}

/**
 * Judge `cases` ({ at, say, want, ... }) against the recording of `app`.
 * Each sentence is said at its checkpoint, with the mouse where it was at that moment.
 */
export function judge(app, cases, { dir, analyzeOpts } = {}) {
  const rec = recording(app, dir);
  const utterances = cases.map((c, i) => {
    const m = rec.marks[c.at];
    if (!m) throw new Error(`recording "${app}" has no checkpoint "${c.at}"`);
    return { id: `c${i}`, t1: m.t + 1, raw: c.say, text: c.say, source: 'dictation', pointerEid: m.pointerEid, pointer: m.pointer };
  });
  const analysis = analyze({ events: rec.events, utterances, startedAt: rec.startedAt, stoppedAt: rec.stoppedAt, target: rec.target }, analyzeOpts || {});
  const byId = new Map(analysis.items.map((it) => [it.utterance.id, it]));
  return cases.map((c, i) => {
    const item = byId.get(`c${i}`);
    return { ...c, app, status: item.status, checks: item.checks, outcome: outcomeOf(c.want, item.status) };
  });
}

/**
 * ok      what was expected
 * wrong   a verdict that is not true: the opposite one, or one where none should be given
 * missed  no verdict where one was expected (a note, or "not verified")
 */
export function outcomeOf(want, status) {
  const verdict = status === 'match' || status === 'mismatch';
  if (want === 'none') return verdict ? 'wrong' : 'ok';
  if (want === status) return 'ok';
  if (want === 'match' || want === 'mismatch') return verdict ? 'wrong' : 'missed';
  return verdict ? 'wrong' : 'ok';          // wanted a note / not verified, got the other of the two
}

export function describe(result) {
  const first = result.checks[0];
  const read = result.checks.map((c) => (c.status === 'note' ? `note: ${c.verdict.seen}` : `${c.verdict.expected} | seen: ${c.verdict.seen}`)).join(' || ');
  return `[${result.app}@${result.at}] "${result.say}" want ${result.want}, got ${result.status}${first ? ` -> ${read}` : ''}`;
}

/** Totals, and the failures grouped by family and template. */
export function summarize(results) {
  const total = { ok: 0, wrong: 0, missed: 0 };
  const groups = new Map();
  for (const r of results) {
    total[r.outcome] += 1;
    if (r.outcome === 'ok') continue;
    const key = `${r.outcome} ${r.family || '-'} :: ${r.template || '-'}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(r);
  }
  return { total, groups: [...groups.entries()].sort((a, b) => b[1].length - a[1].length) };
}
