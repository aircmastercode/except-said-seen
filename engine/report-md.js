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

/** "POST /api/orders" for a request to the service; "POST Slack chat.postMessage" for a call it made. */
function reqName(r) {
  if (r.dir !== 'out') return `${r.method || 'GET'} ${r.url}`;
  let p = String(r.url || '');
  try { p = new URL(r.url).pathname; } catch { /* keep as recorded */ }
  return `${r.method || 'GET'} ${r.peer || r.host || ''} ${p.split('/').filter(Boolean).slice(-2).join('/').replace(/^api\//, '')}`.replace(/\s+/g, ' ').trim();
}

function reqResult(r) {
  if (r.error) return `failed (${r.error})`;
  return `returned ${r.status}${r.soft ? `, but ${r.soft}` : ''}`;
}

function relatedLines(check, wire) {
  const out = [];
  const rel = check.verdict.related;
  if (!rel) return out;
  for (const r of rel.requests || []) {
    out.push(`${code(reqName(r))} ${reqResult(r)}${r.resBody ? ` - ${code(truncate(r.resBody, 120))}` : ''}`);
  }
  for (const c of rel.console || []) out.push(`${wire ? 'logged' : 'console'} error: ${code(truncate(c.text, 160))}`);
  return out;
}

/**
 * @param {object} analysis  result of analyze()
 * @param {{ test?: string, sessionUrl?: string, appName?: string }} opts
 */
export function toMarkdown(analysis, opts = {}) {
  const a = analysis;
  const L = [];
  // A recording of a service (requests, responses, calls out) rather than of a page.
  const wire = a.surface === 'wire';
  const did = wire ? 'the service' : 'the app';
  const all = a.items.flatMap((it) => it.checks.map((c) => ({ c, it })));
  const mismatches = all.filter((x) => x.c.status === 'mismatch');
  const matches = all.filter((x) => x.c.status === 'match');
  const unverified = all.filter((x) => x.c.status === 'unverified');
  const notes = all.filter((x) => x.c.status === 'note');

  L.push(`# ${a.title}`);
  L.push('');
  if (mismatches.length) {
    L.push(`**Said ≠ Seen.** ${mismatches.length} of ${a.summary.checks - a.summary.notes} spoken expectation${a.summary.checks - a.summary.notes === 1 ? '' : 's'} did not match what ${did} did.`);
  } else if (matches.length) {
    L.push(`**Said = Seen.** All ${matches.length} spoken expectation${matches.length === 1 ? '' : 's'} matched what ${did} did.`);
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
        L.push(`- **Checked:** after ${c.timing.triggerLabel} (step ${c.timing.afterStep}), once ${wire ? 'the response and the calls it set off had finished' : 'the page had settled'}`);
      }
      if (v.element && v.element.sel) L.push(`- **Element:** ${code(v.element.sel)}`);
      else if (v.element && v.element.path && /^(?:field|object|list|item|header)$/.test(v.element.tag || '')) L.push(`- **Field:** ${code(v.element.path)}`);
      for (const r of (v.requests || []).slice(0, 3)) {
        L.push(`- **${r.dir === 'out' ? 'Call' : 'Request'}:** ${code(reqName(r))} ${reqResult(r)}`);
        if (r.dir === 'out' && r.reqBody) L.push(`  - sent: ${code(truncate(r.reqBody, 200))}`);
        if (r.resBody && (r.dir === 'out' || r.status >= 400 || r.soft)) L.push(`  - answered: ${code(truncate(r.resBody, 200))}`);
      }
      for (const r of relatedLines(c, wire)) L.push(`- **Also observed:** ${r}`);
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
      L.push(`- ${relTime(r.t - a.env.t0)} ${code(reqName(r))} ${r.error ? `failed (${r.error})` : `→ ${r.status}${r.soft ? `, but ${r.soft}` : ''}`}${r.resBody ? ` ${code(truncate(r.resBody, 140))}` : ''}`);
    }
    for (const e of (obs.consoleErrors || []).slice(0, 10)) {
      L.push(`- ${relTime(e.t - a.env.t0)} ${wire ? 'logged' : 'console'} error: ${code(truncate(e.text, 180))}`);
    }
    L.push('');
  }

  // What the service did because of each request: the calls it made to other services.
  const calls = wire ? ((a.wire && a.wire.exchanges) || []).filter((x) => x.dir === 'out') : [];
  if (calls.length) {
    L.push('## Calls the service made');
    L.push('');
    for (const x of calls.slice(0, 20)) {
      L.push(`- ${relTime(x.t - a.env.t0)} ${code(reqName(x))} ${x.error ? `failed (${x.error})` : `→ ${x.status}${x.soft ? `, but ${x.soft}` : ''}`}`);
      if (x.reqBody) L.push(`  - sent: ${code(truncate(x.reqBody, 200))}`);
      if (x.resBody) L.push(`  - answered: ${code(truncate(x.resBody, 200))}`);
    }
    L.push('');
  }

  if (opts.curl) {
    L.push('## Reproduce from a terminal');
    L.push('');
    L.push('```sh');
    L.push(opts.curl);
    L.push('```');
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
  if (a.env.url) L.push(`- ${wire ? 'Service' : 'URL'}: ${a.env.url}`);
  if (a.env.viewport) L.push(`- Viewport: ${a.env.viewport}`);
  if (a.env.userAgent) L.push(`- Browser: ${a.env.userAgent}`);
  if (a.env.startedAt) L.push(`- Recorded: ${fmtDate(a.env.startedAt)} (${fmtDuration(a.env.durationMs)})`);
  if (opts.xray) L.push(`- Source scanned: ${opts.xray}`);
  L.push('');
  L.push(wire
    ? '<sub>Recorded with EXPECT - Said ≠ Seen. Expectations were spoken while reproducing; every "Seen" line comes from recorded requests, responses, calls to other services and log output. Passwords, tokens and keys were hidden before anything was stored.</sub>'
    : '<sub>Recorded with EXPECT - Said ≠ Seen. Expectations were spoken while reproducing; every "Seen" line comes from recorded page state, network and console output.</sub>');
  return L.join('\n') + '\n';
}
