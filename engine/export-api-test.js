// A recording of a service as a test: the requests that were sent, with each spoken
// expectation turned into an assertion on the response it was said about.
//
// It is a Playwright test that needs no browser (it uses the `request` fixture), so it runs
// anywhere Playwright does and fails wherever "said" did not match "seen".
//
// A test like this talks to the service the way a client does. What the service did behind the
// scenes - the calls it made to Slack or a payment provider, what it logged - cannot be seen
// from there; those expectations are kept as comments that say how to check them (re-run the
// recording in EXPECT, where the relay sees them).

import { truncate } from './text.js';
import { MASK } from './wire.js';

const q = (s) => `'${String(s).replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/\r?\n/g, '\\n')}'`;
const rxEscape = (s) => String(s).replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
const rxText = (s) => rxEscape(String(s).trim()).replace(/\s+/g, '\\s+');
const oneLine = (s) => String(s ?? '').replace(/\s+/g, ' ').replace(/\*\//g, '* /').trim();
const NUM_MATCHER = { __proto__: null, gt: 'toBeGreaterThan', gte: 'toBeGreaterThanOrEqual', lt: 'toBeLessThan', lte: 'toBeLessThanOrEqual' };

/** `body3.order.items[0].name` for a recorded field, or null when it is not part of a response body. */
function accessOf(el, stepOf) {
  if (!el || !el.wire || el.wire.dir !== 'in') return null;
  const n = stepOf.get(el.wire.x);
  if (!n) return null;
  if (el.wire.part === 'head') return { n, expr: `r${n}.headers()[${q(el.key)}]`, header: true };
  if (el.wire.part !== 'body') return null;
  const path = String(el.eid).replace(/^~in:/, '');
  if (path === '$') return { n, expr: `body${n}`, root: true };
  if (path.startsWith('#')) return null;
  // "order.items[0].name" -> body3?.order?.items?.[0]?.name
  const expr = path.split(/\.|(?=\[)/).filter(Boolean).map((p) => (p.startsWith('[') ? `?.${p}` : /^[A-Za-z_$][\w$]*$/.test(p) ? `?.${p}` : `?.[${q(p)}]`)).join('');
  return { n, expr: `body${n}${expr}`, path };
}

function genCheck(c, it, stepOf, need) {
  const v = c.verdict;
  const A = v.assertion;
  const msg = q(`Said: "${truncate(it.utterance.text, 110)}"`);
  const head = [
    `// Said: "${oneLine(it.utterance.text)}"`,
    `//   expected: ${oneLine(v.expected)}`,
    `//   when recorded: ${oneLine(v.seen)}  [${c.status === 'mismatch' ? 'MISMATCH' : c.status}]`
  ];
  const out = [...head];
  const skip = (why) => { out.push(`//   (not asserted here: ${why})`); return out; };
  const behind = 'it is about what the service did behind the response; re-run this recording in EXPECT to check it';

  if (c.status === 'unverified' || c.status === 'pending') return skip('EXPECT could not verify this when it was recorded');
  if (!A) return skip('no assertion could be derived');
  const reqStep = (c.timing && c.timing.triggerId && stepOf.get(c.timing.triggerId)) || null;

  switch (A.type) {
    case 'network': {
      // The request that was sent, or a call the service made to something else?
      const mine = (v.requests || []).find((r) => r.dir === 'in');
      const n = mine ? stepOf.get(mine.id) : (!(v.requests || []).length ? reqStep : null);
      if (!n || (v.requests || []).some((r) => r.dir === 'out') && !mine) return skip(behind);
      if (A.mode === 'duration') { out.push(`soft(ms${n}, ${msg}).toBeLessThan(${A.value});`); need.time = true; return out; }
      if (A.mode !== 'status') return skip(behind);
      const not = A.negated ? 'not.' : '';
      if (A.behind) out.push('//   (when recorded, what failed was a call the service made behind this response. A client cannot see', '//   that, so this line only checks the response itself; re-run the recording in EXPECT for the rest.)');
      if (A.value === 'ok') out.push(`soft(r${n}.ok(), ${msg}).toBe(true);`);
      else if (A.value === 'fail') out.push(`soft(r${n}.ok(), ${msg}).toBe(false);`);
      else if (typeof A.value === 'string' && /xx$/.test(A.value)) out.push(`soft(Math.floor(r${n}.status() / 100), ${msg}).${not}toBe(${A.value[0]});`);
      else out.push(`soft(r${n}.status(), ${msg}).${not}toBe(${A.value});`);
      return out;
    }
    case 'text': {
      const at = accessOf(A.el, stepOf);
      if (!at) return skip(behind);
      if (A.mode === 'number') {
        if (!A.op || A.op === 'eq') out.push(`soft(Number(${at.expr}), ${msg}).toBe(${A.value});`);
        else if (A.op === 'ne') out.push(`soft(Number(${at.expr}), ${msg}).not.toBe(${A.value});`);
        else if (A.op === 'between') {
          out.push(`soft(Number(${at.expr}), ${msg}).toBeGreaterThanOrEqual(${Math.min(A.value, A.value2)});`);
          out.push(`soft(Number(${at.expr}), ${msg}).toBeLessThanOrEqual(${Math.max(A.value, A.value2)});`);
        } else if (A.op === 'approx') out.push(`soft(Math.abs(Number(${at.expr}) - ${A.value}), ${msg}).toBeLessThanOrEqual(${Math.max(Math.abs(A.value) * 0.05, 0.5)});`);
        else out.push(`soft(Number(${at.expr}), ${msg}).${NUM_MATCHER[A.op]}(${A.value});`);
        return out;
      }
      need.text = true;
      const t = rxText(A.value);
      const read = `text(${at.expr})`;
      switch (A.mode) {
        case 'contains': out.push(`soft(${read}, ${msg}).toMatch(/${t}/i);`); break;
        case 'notContains': out.push(`soft(${read}, ${msg}).not.toMatch(/${t}/i);`); break;
        case 'ne': out.push(`soft(${read}, ${msg}).not.toMatch(/^\\s*${t}\\s*$/i);`); break;
        case 'startsWith': out.push(`soft(${read}, ${msg}).toMatch(/^\\s*${t}/i);`); break;
        case 'endsWith': out.push(`soft(${read}, ${msg}).toMatch(/${t}\\s*$/i);`); break;
        default: out.push(`soft(${read}, ${msg}).toMatch(/^\\s*${t}\\s*$/i);`);
      }
      return out;
    }
    case 'state': {
      const at = accessOf(A.el, stepOf);
      if (!at || !A.wire) return skip(behind);
      need.empty = true;
      out.push(`soft(isEmpty(${at.expr}), ${msg}).toBe(${A.op === 'empty'});`);
      return out;
    }
    case 'format': {
      const at = accessOf(A.el, stepOf);
      if (!at) return skip(behind);
      const not = A.negated ? 'not.' : '';
      const v2 = at.expr;
      const m = {
        __proto__: null,
        number: `soft(typeof ${v2}, ${msg}).${not}toBe('number');`,
        integer: `soft(Number.isInteger(${v2}), ${msg}).toBe(${!A.negated});`,
        string: `soft(typeof ${v2}, ${msg}).${not}toBe('string');`,
        boolean: `soft(typeof ${v2}, ${msg}).${not}toBe('boolean');`,
        array: `soft(Array.isArray(${v2}), ${msg}).toBe(${!A.negated});`,
        object: `soft(${v2} !== null && typeof ${v2} === 'object' && !Array.isArray(${v2}), ${msg}).toBe(${!A.negated});`,
        date: `soft(Number.isNaN(Date.parse(String(${v2}))), ${msg}).toBe(${Boolean(A.negated)});`,
        uuid: `soft(String(${v2}), ${msg}).${not}toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);`,
        email: `soft(String(${v2}), ${msg}).${not}toMatch(/^[^@\\s]+@[^@\\s]+\\.[^@\\s]{2,}$/);`,
        url: `soft(String(${v2}), ${msg}).${not}toMatch(/^https?:\\/\\//i);`,
        positive: `soft(Number(${v2}), ${msg}).${A.negated ? 'toBeLessThanOrEqual' : 'toBeGreaterThan'}(0);`,
        negative: `soft(Number(${v2}), ${msg}).${A.negated ? 'toBeGreaterThanOrEqual' : 'toBeLessThan'}(0);`
      }[A.format];
      if (!m) return skip(`no check for "${A.format}"`);
      out.push(m);
      return out;
    }
    case 'visible': case 'hidden': {
      const at = accessOf(A.el, stepOf);
      if (!at) return skip(behind);
      out.push(`soft(${at.expr}, ${msg}).${A.type === 'visible' ? 'toBeDefined' : 'toBeUndefined'}();`);
      return out;
    }
    case 'field': {
      if (!reqStep || !A.path) return skip(behind);
      out.push(`soft(body${reqStep}${String(A.path).split(/\.|(?=\[)/).filter(Boolean).map((p) => (p.startsWith('[') ? `?.${p}` : `?.${p}`)).join('')}, ${msg}).${A.present ? 'toBeDefined' : 'toBeUndefined'}();`);
      return out;
    }
    case 'textShown': case 'textGone': {
      if (!reqStep) return skip(behind);
      out.push(`soft(JSON.stringify(body${reqStep} ?? ''), ${msg}).${A.type === 'textShown' ? '' : 'not.'}toMatch(/${rxText(A.text)}/i);`);
      return out;
    }
    case 'count': {
      const holder = accessOf(A.container, stepOf);
      if (!holder || !A.container || A.container.jt !== 'array') return skip(holder ? 'the counted things are not one list in the response' : behind);
      const len = `(${holder.expr} ?? []).length`;
      if (A.op === 'eq') out.push(`soft(${len}, ${msg}).toBe(${A.value});`);
      else if (A.op === 'ne') out.push(`soft(${len}, ${msg}).not.toBe(${A.value});`);
      else out.push(`soft(${len}, ${msg}).${NUM_MATCHER[A.op]}(${A.value});`);
      return out;
    }
    case 'kind': {
      if (!A.wire || A.kindOf !== 'error' || !reqStep) return skip(behind);
      const el = A.el;
      // An error "came back" when the answer to the request carried one.
      if (el && el.wire && el.wire.dir !== 'in') return skip(behind);
      if (A.present) {
        out.push(`soft(r${reqStep}.ok() && !saysItFailed(body${reqStep}), ${msg}).toBe(false);`);
        if (A.text) out.push(`soft(JSON.stringify(body${reqStep} ?? ''), ${msg}).toMatch(/${rxText(A.text)}/i);`);
      } else out.push(`soft(r${reqStep}.ok() && !saysItFailed(body${reqStep}), ${msg}).toBe(true);`);
      need.soft = true;
      return out;
    }
    default:
      return skip(behind);
  }
}

function requestCode(s, n, need) {
  const r = s.request || {};
  const lines = [];
  const opts = [`method: ${q(r.method || 'GET')}`];
  const headers = [];
  const ct = String(r.contentType || '').split(';')[0].trim();
  const form = /x-www-form-urlencoded/.test(ct);
  for (const [k, v] of Object.entries(r.headers || {})) {
    if (k === 'authorization' || k === 'cookie' || k === 'x-api-key') { headers.push(`${q(k)}: SECRET(${q(k)})`); need.secret = true; } else headers.push(`${q(k)}: ${q(v)}`);
  }
  if (ct && !form && r.body) headers.push(`'content-type': ${q(ct)}`);
  if (headers.length) opts.push(`headers: { ${headers.join(', ')} }`);
  if (r.body) {
    let parsed;
    try { parsed = JSON.parse(r.body); } catch { parsed = undefined; }
    const hidden = String(r.body).includes(MASK);
    if (hidden) lines.push('// A secret in this request was hidden when it was recorded (•••). Put the real value back before running.');
    if (form && parsed && typeof parsed === 'object') {
      const flat = Object.fromEntries(Object.entries(parsed).map(([k, v]) => [k, v !== null && typeof v === 'object' ? JSON.stringify(v) : String(v)]));
      opts.push(`form: ${JSON.stringify(flat)}`);
    } else if (parsed !== undefined) opts.push(`data: ${JSON.stringify(parsed)}`);
    else opts.push(`data: ${q(r.body)}`);
  } else if (r.note) lines.push(`// The body of this request was not recorded (${r.note}).`);
  if (need.time) lines.push(`const t${n} = Date.now();`);
  lines.push(`const r${n} = await request.fetch(BASE + ${q(r.path || '/')}, { ${opts.join(', ')} });`);
  if (need.time) lines.push(`const ms${n} = Date.now() - t${n};`);
  lines.push(`const body${n} = await bodyOf(r${n});`);
  return lines;
}

/** @param {object} analysis  result of analyze() for a recording of a service */
export function toApiTest(analysis, opts = {}) {
  let base = opts.baseUrl || (analysis.wire && analysis.wire.service && analysis.wire.service.url) || analysis.env.url || 'http://localhost:8080';
  base = String(base).replace(/\/+$/, '');
  const need = { time: false, text: false, empty: false, soft: false, secret: false };
  const stepOf = new Map(analysis.steps.filter((s) => s.actionId != null).map((s) => [s.actionId, s.n]));
  const after = new Map();
  const lastStep = analysis.steps.length ? analysis.steps[analysis.steps.length - 1].n : 0;
  // Duration checks need the clock around every request, so find out first.
  for (const it of analysis.items) for (const c of it.checks) if (c.verdict.assertion && c.verdict.assertion.type === 'network' && c.verdict.assertion.mode === 'duration') need.time = true;
  for (const it of analysis.items) {
    for (const c of it.checks) {
      const at = (c.timing && c.timing.afterStep) || it.afterStep || lastStep || 0;
      if (!after.has(at)) after.set(at, []);
      if (c.status === 'note') { after.get(at).push(`// Note from the reporter: "${oneLine(it.utterance.text)}"`); continue; }
      after.get(at).push('', ...genCheck(c, it, stepOf, need));
    }
  }

  const body = [];
  for (const line of after.get(0) || []) body.push(line);
  for (const s of analysis.steps) {
    if (s.type !== 'request') continue;
    body.push('');
    body.push(`// ${s.n}. ${oneLine(s.text)}`);
    body.push(...requestCode(s, s.n, need));
    for (const line of after.get(s.n) || []) body.push(line);
  }

  const out = [];
  out.push('// Generated by EXPECT (Said ≠ Seen) from a recording of a service.');
  out.push('//');
  out.push('// Each "Said:" line is what the reporter expected, in their own words, placed after the request');
  out.push('// they said it about. Assertions are soft, so one run reports every mismatch. No browser is used.');
  out.push('//');
  out.push('//   npx playwright test            run it');
  out.push('//   EXPECT_BASE_URL=https://staging.example.com npx playwright test   run it against another build');
  out.push('');
  out.push("import { test, expect, type APIResponse } from '@playwright/test';");
  out.push('');
  out.push(`const BASE = process.env.EXPECT_BASE_URL ?? ${q(base)};`);
  out.push('const soft = expect.configure({ soft: true });');
  out.push("const bodyOf = async (r: APIResponse): Promise<any> => { const t = await r.text(); try { return JSON.parse(t); } catch { return t; } };");
  if (need.text) out.push("const text = (v: unknown) => (v !== null && typeof v === 'object' ? JSON.stringify(v) : String(v ?? ''));");
  if (need.empty) out.push("const isEmpty = (v: unknown) => v === null || v === undefined || v === '' || (Array.isArray(v) && v.length === 0) || (typeof v === 'object' && Object.keys(v as object).length === 0);");
  if (need.soft) out.push("const saysItFailed = (b: any) => Boolean(b && typeof b === 'object' && (b.ok === false || b.success === false || (Array.isArray(b.errors) && b.errors.length) || (b.error && b.data == null)));");
  if (need.secret) {
    out.push('// Credentials are never written into a recording. Supply them when running:');
    out.push('//   EXPECT_AUTHORIZATION="Bearer ..." npx playwright test');
    out.push("const SECRET = (header: string) => process.env[`EXPECT_${header.toUpperCase().replace(/-/g, '_')}`] ?? '';");
  }
  out.push('');
  out.push(`test(${q(analysis.title)}, async ({ request }) => {`);
  for (const line of body) out.push(line ? `  ${line}` : '');
  out.push('});');
  return out.join('\n').replace(/\n{3,}/g, '\n\n') + '\n';
}

/** The same requests as shell commands, for a bug report. */
export function toCurl(analysis, opts = {}) {
  let base = opts.baseUrl || (analysis.wire && analysis.wire.service && analysis.wire.service.url) || analysis.env.url || 'http://localhost:8080';
  base = String(base).replace(/\/+$/, '');
  const sh = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;
  const lines = [];
  for (const s of analysis.steps) {
    if (s.type !== 'request' || !s.request) continue;
    const r = s.request;
    const parts = ['curl -i'];
    if ((r.method || 'GET') !== 'GET') parts.push(`-X ${r.method}`);
    parts.push(sh(base + (r.path || '/')));
    const ct = String(r.contentType || '').split(';')[0].trim();
    for (const [k, v] of Object.entries(r.headers || {})) parts.push(`-H ${sh(`${k}: ${v}`)}`);
    if (r.body) {
      if (/x-www-form-urlencoded/.test(ct)) {
        let parsed;
        try { parsed = JSON.parse(r.body); } catch { parsed = null; }
        if (parsed && typeof parsed === 'object') for (const [k, v] of Object.entries(parsed)) parts.push(`--data-urlencode ${sh(`${k}=${v !== null && typeof v === 'object' ? JSON.stringify(v) : v}`)}`);
      } else {
        if (ct) parts.push(`-H ${sh(`content-type: ${ct}`)}`);
        parts.push(`-d ${sh(r.body)}`);
      }
    }
    lines.push(`# ${s.n}. ${oneLine(s.text).slice(0, 100)}`);
    lines.push(parts.join(' '));
  }
  return lines.join('\n');
}
