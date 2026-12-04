// A recording, written up as an issue someone can act on without asking a single question.

import { relTime, truncate } from './text.js';

const MARK = { __proto__: null, match: '✓', mismatch: '✗', unverified: '?', pending: '…', note: '·' };
const WORD = { __proto__: null, match: 'matched', mismatch: 'MISMATCH', unverified: 'not verified', pending: 'pending', note: 'note' };

const cell = (s) => String(s ?? '').replace(/\|/g, '\\|').replace(/\s*\n\s*/g, ' ');
const code = (s) => '`' + String(s ?? '').replace(/`/g, "'") + '`';

function fmtDate(ms) {
  if (!ms) return '';
  try { return new Date(ms).toISOString().replace('T', ' ').replace(/\.\d+Z$/, ' UTC'); } catch { return ''; }
}

function fmtDuration(ms) {
  const s = Math.round((ms || 0) / 1000);
  return s >= 60 ? `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s` : `${s}s`;
}

function relatedLines(check) {
  const out = [];
  const rel = check.verdict.related;
  if (!rel) return out;
  for (const r of rel.requests || []) {
    out.push(`${code(`${r.method || 'GET'} ${r.url}`)} ${r.error ? `failed (${r.error})` : `returned ${r.status}`}${r.resBody ? ` - ${code(truncate(r.resBody, 120))}` : ''}`);
  }
  for (const c of rel.console || []) out.push(`console error: ${code(truncate(c.text, 160))}`);
  return out;
}

/**
 * @param {object} analysis  result of analyze()
 * @param {{ test?: string, sessionUrl?: string, appName?: string }} opts
 */
export function toMarkdown(analysis, opts = {}) {
  const a = analysis;
  const L = [];
  const all = a.items.flatMap((it) => it.checks.map((c) => ({ c, it })));
  const mismatches = all.filter((x) => x.c.status === 'mismatch');
  const matches = all.filter((x) => x.c.status === 'match');
  const unverified = all.filter((x) => x.c.status === 'unverified');
  const notes = all.filter((x) => x.c.status === 'note');

  L.push(`# ${a.title}`);
  L.push('');
  if (mismatches.length) {
    L.push(`**Said ≠ Seen.** ${mismatches.length} of ${a.summary.checks - a.summary.notes} spoken expectation${a.summary.checks - a.summary.notes === 1 ? '' : 's'} did not match what the app did.`);
  } else if (matches.length) {
    L.push(`**Said = Seen.** All ${matches.length} spoken expectation${matches.length === 1 ? '' : 's'} matched what the app did.`);
  } else {
    L.push('No expectations were checked in this recording.');
  }
  L.push('');

  if (all.length) {
    L.push('| | Said | Expected | Seen |');
    L.push('|---|---|---|---|');
    for (const { c, it } of all) {
      if (c.status === 'note') continue;
      L.push(`| ${MARK[c.status]} | "${cell(it.utterance.text)}" | ${cell(c.verdict.expected)} | ${cell(c.verdict.seen)} |`);
    }
    L.push('');
  }

  L.push('## Steps to reproduce');
  L.push('');
  const byStep = new Map();
  for (const it of a.items) {
    const key = it.afterStep ?? 0;
    if (!byStep.has(key)) byStep.set(key, []);
    byStep.get(key).push(it);
  }
  const sayLines = (it) => {
    const lines = [];
    for (const c of it.checks) {
      if (c.status === 'note') lines.push(`   - Note: "${it.utterance.text}"`);
      else lines.push(`   - Said: "${it.utterance.text}" → ${MARK[c.status]} ${WORD[c.status]}: ${c.verdict.seen}`);
    }
    return lines;
  };
  for (const it of byStep.get(0) || []) L.push(...sayLines(it).map((l) => l.trimStart()));
  for (const s of a.steps) {
    L.push(`${s.n}. ${s.text}`);
    for (const it of byStep.get(s.n) || []) L.push(...sayLines(it));
  }
  L.push('');

  if (mismatches.length) {
    L.push('## Mismatches');
    L.push('');
    mismatches.forEach(({ c, it }, i) => {
      const v = c.verdict;
      L.push(`### ${i + 1}. ${c.headline || v.seen}`);
      L.push('');
      L.push(`- **Said:** "${it.utterance.text}"${it.lang === 'hinglish' ? ` (understood as: "${it.normalized}")` : ''}`);
      L.push(`- **Expected:** ${v.expected}`);
      L.push(`- **Seen:** ${v.seen}`);
      if (c.timing && c.timing.triggerLabel && c.timing.triggerId) {
        L.push(`- **Checked:** after ${c.timing.triggerLabel} (step ${c.timing.afterStep}), once the page had settled`);
      }
      if (v.element && v.element.sel) L.push(`- **Element:** ${code(v.element.sel)}`);
      for (const r of relatedLines(c)) L.push(`- **Also observed:** ${r}`);
      for (const n of v.notes || []) L.push(`- **Note:** ${n}`);
      for (const s of c.suspects || []) {
        L.push(`- **Suspect code:** ${code(`${s.file}:${s.line}`)} - ${s.why}`);
        if (s.excerpt) {
          L.push('');
          L.push('  ```' + (s.lang || ''));
          for (const line of s.excerpt.split('\n')) L.push('  ' + line);
          L.push('  ```');
        }
      }
      for (const cl of c.claims || []) L.push(`- **The code says:** ${cl.text} (${code(`${cl.file}:${cl.line}`)})`);
      L.push('');
    });
  }

  if (matches.length) {
    L.push('## Confirmed (said = seen)');
    L.push('');
    for (const { c, it } of matches) L.push(`- ${MARK.match} "${it.utterance.text}" - ${c.verdict.seen}`);
    L.push('');
  }
  if (unverified.length) {
    L.push('## Could not verify');
    L.push('');
    for (const { c, it } of unverified) L.push(`- ${MARK.unverified} "${it.utterance.text}" - ${c.verdict.seen}`);
    L.push('');
  }
  if (notes.length) {
    L.push('## Reporter notes');
    L.push('');
    for (const { it } of notes) L.push(`- "${it.utterance.text}"`);
    L.push('');
  }

  const obs = a.observations || {};
  if ((obs.failedRequests && obs.failedRequests.length) || (obs.consoleErrors && obs.consoleErrors.length)) {
    L.push('## Recorded evidence');
    L.push('');
    for (const r of (obs.failedRequests || []).slice(0, 10)) {
      L.push(`- ${relTime(r.t - a.env.t0)} ${code(`${r.method || 'GET'} ${r.url}`)} ${r.error ? `failed (${r.error})` : `→ ${r.status}`}${r.resBody ? ` ${code(truncate(r.resBody, 140))}` : ''}`);
    }
    for (const e of (obs.consoleErrors || []).slice(0, 10)) {
      L.push(`- ${relTime(e.t - a.env.t0)} console error: ${code(truncate(e.text, 180))}`);
    }
    L.push('');
  }

  if (opts.test) {
    L.push('## Failing test');
    L.push('');
    L.push('Generated from this recording. It fails until the mismatches above are fixed.');
    L.push('');
    L.push('```ts');
    L.push(opts.test.trimEnd());
    L.push('```');
    L.push('');
  }

  L.push('## Environment');
  L.push('');
  if (a.env.url) L.push(`- URL: ${a.env.url}`);
  if (a.env.viewport) L.push(`- Viewport: ${a.env.viewport}`);
  if (a.env.userAgent) L.push(`- Browser: ${a.env.userAgent}`);
  if (a.env.startedAt) L.push(`- Recorded: ${fmtDate(a.env.startedAt)} (${fmtDuration(a.env.durationMs)})`);
  if (opts.xray) L.push(`- Source scanned: ${opts.xray}`);
  L.push('');
  L.push('<sub>Recorded with EXPECT - Said ≠ Seen. Expectations were spoken while reproducing; every "Seen" line comes from recorded page state, network and console output.</sub>');
  return L.join('\n') + '\n';
}
