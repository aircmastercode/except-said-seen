// The report: Said vs Seen for every expectation, the steps, the evidence, and the exports.

import { h, icon, STATUS, copyText, download, actionButton, clock } from './dom.js';
import { api } from './api.js';
import { renderExchanges } from './wire-stage.js';

/** "POST /api/orders" for a request the tester sent; "POST Slack chat.postMessage" for a call the service made. */
function reqName(r) {
  if (r.dir !== 'out') return `${r.method || 'GET'} ${r.url}`;
  let tail = String(r.url || '');
  try { tail = new URL(r.url).pathname; } catch { /* a path already */ }
  return `${r.method || 'GET'} ${r.peer || ''} ${tail.split('/').filter(Boolean).slice(-2).join('/').replace(/^api\//, '')}`.replace(/\s+/g, ' ').trim();
}
const reqResult = (r) => (r.error ? ` failed (${r.error})` : ` returned ${r.status}${r.soft ? `, but ${r.soft}` : ''}`);

const SOURCE_LABEL = { dictation: 'Dictated', 'browser-mic': 'Browser mic', typed: 'Typed', script: 'Scripted voice', 'wispr-api': 'Wispr Flow API' };

function pills(summary) {
  const pill = (n, status, label) => (n ? h('span', { class: `pill ${status}` }, h('b', {}, String(n)), ` ${label}`) : null);
  return h('div', { class: 'pills' },
    pill(summary.mismatch, 'mismatch', summary.mismatch === 1 ? 'mismatch' : 'mismatches'),
    pill(summary.match, 'match', summary.match === 1 ? 'match' : 'matches'),
    pill(summary.unverified, 'unverified', 'not verified'),
    pill(summary.pending, 'pending', 'checking'),
    pill(summary.notes, 'note', summary.notes === 1 ? 'note' : 'notes'));
}

function suspectBlock(c) {
  if (!c.suspects || !c.suspects.length) return null;
  return h('details', { class: 'suspects', open: c.status === 'mismatch' ? true : null },
    h('summary', {}, icon('code', 14), ` Suspect code (${c.suspects.length})`, h('span', { class: 'coded-tag' }, 'from the X-ray of the source')),
    c.suspects.map((s) => h('div', { class: 'suspect' },
      h('div', { class: 'suspect-head' }, h('code', {}, `${s.file}:${s.line}`), h('span', {}, s.why)),
      h('pre', { class: 'excerpt' }, s.excerpt))),
    (c.claims || []).map((cl) => h('div', { class: 'claim' }, h('b', {}, 'The code says: '), cl.text, ' ', h('code', {}, `${cl.file}:${cl.line}`))));
}

function relatedBlock(v, service) {
  const rel = v.related;
  if (!rel) return null;
  const rows = [];
  for (const r of rel.requests || []) {
    rows.push(h('li', {}, icon('net', 13), h('code', {}, reqName(r)), reqResult(r), r.resBody ? h('span', { class: 'dim' }, ` ${r.resBody}`) : null));
  }
  for (const c of rel.console || []) rows.push(h('li', {}, icon('bug', 13), h('span', {}, service ? 'logged error: ' : 'console error: '), h('code', {}, c.text)));
  return rows.length ? h('div', { class: 'related' }, h('div', { class: 'label' }, 'Also observed'), h('ul', {}, rows)) : null;
}

/** The request a verdict rests on, and for a call the service made, what it sent and was told. */
function requestsBlock(v) {
  const list = (v.requests || []).filter((r) => r.dir);
  if (!list.length) return null;
  return h('ul', { class: 'wire-evidence' }, list.map((r) => h('li', { class: r.error || r.soft || r.status >= 400 ? 'bad' : '' },
    h('div', {}, icon(r.dir === 'out' ? 'send' : 'net', 13), h('code', {}, reqName(r)), h('span', {}, reqResult(r))),
    r.dir === 'out' && r.reqBody ? h('div', { class: 'io' }, h('span', { class: 'dim' }, 'sent '), h('code', {}, r.reqBody)) : null,
    r.resBody && (r.dir === 'out' || r.status >= 400 || r.soft) ? h('div', { class: 'io' }, h('span', { class: 'dim' }, 'answered '), h('code', {}, r.resBody)) : null)));
}

export function checkCard(c, it, opts = {}) {
  const v = c.verdict;
  const st = STATUS[c.status] || STATUS.note;
  const sel = v.element && v.element.sel;
  const field = v.element && v.element.wire && /^(?:field|object|list|item|header)$/.test(v.element.tag || '') ? v.element.path : null;
  const card = h('article', { class: `card ${c.status}`, dataset: { status: c.status } },
    h('header', {},
      h('span', { class: `mark ${c.status}`, title: st.word }, st.mark),
      h('h3', {}, c.status === 'mismatch' ? (c.headline || v.seen) : c.status === 'note' ? 'Note' : (v.expected || it.utterance.text))),
    h('p', { class: 'said-line' }, icon('mic', 14), h('q', {}, it.utterance.text),
      h('span', { class: 'source' }, SOURCE_LABEL[it.utterance.source] || it.utterance.source, it.utterance.edited ? ' · edited' : '', it.lang === 'hinglish' ? ' · Hinglish' : '')),
    c.status === 'note'
      ? h('p', { class: 'why' }, v.seen)
      : h('dl', { class: 'said-seen' },
        h('dt', { class: 'said' }, 'Said'), h('dd', {}, v.expected),
        h('dt', { class: 'seen' }, 'Seen'), h('dd', {}, v.seen)),
    (sel || field || (c.timing && c.timing.triggerLabel)) ? h('div', { class: 'chips' },
      sel ? h('code', { class: 'chip sel', title: 'Hover to highlight in the app' }, sel) : null,
      field ? h('code', { class: 'chip sel', title: 'The field of the response this was read from' }, field) : null,
      c.timing && c.timing.triggerId ? h('span', { class: 'chip' }, `checked after step ${c.timing.afterStep}: ${c.timing.triggerLabel}`) : null) : null,
    (v.notes || []).length ? h('ul', { class: 'notes' }, v.notes.map((n) => h('li', {}, n))) : null,
    requestsBlock(v),
    relatedBlock(v, opts.service),
    suspectBlock(c));
  if (sel && opts.onHighlight) {
    card.addEventListener('mouseenter', () => opts.onHighlight(sel, c.status === 'mismatch' ? 'bad' : c.status === 'match' ? 'good' : ''));
    card.addEventListener('mouseleave', () => opts.onUnhighlight && opts.onUnhighlight());
  }
  return card;
}

function comparison(view, baseline) {
  const before = baseline.analysis.items.flatMap((it) => it.checks.map((c) => ({ c, it }))).filter((x) => x.c.status !== 'note');
  const after = view.analysis.items.flatMap((it) => it.checks.map((c) => ({ c, it }))).filter((x) => x.c.status !== 'note');
  const rows = [];
  let fixed = 0;
  let still = 0;
  let broke = 0;
  for (let i = 0; i < Math.max(before.length, after.length); i++) {
    const b = before[i];
    const a = after[i];
    if (!b || !a) continue;
    if (b.c.status === 'mismatch' && a.c.status === 'match') fixed++;
    else if (a.c.status === 'mismatch' && b.c.status === 'mismatch') still++;
    else if (a.c.status === 'mismatch') broke++;
    rows.push(h('tr', {},
      h('td', {}, h('q', {}, a.it.utterance.text)),
      h('td', {}, h('span', { class: `mark ${b.c.status}` }, STATUS[b.c.status].mark), h('span', { class: 'dim' }, b.c.verdict.seen)),
      h('td', {}, h('span', { class: `mark ${a.c.status}` }, STATUS[a.c.status].mark), h('span', {}, a.c.verdict.seen))));
  }
  const failedBefore = before.filter((x) => x.c.status === 'mismatch').length;
  let headline;
  if (!after.some((x) => x.c.status === 'mismatch')) headline = failedBefore ? `All ${failedBefore} mismatches are fixed: every expectation now matches.` : 'Every expectation still matches.';
  else headline = `${fixed} of ${failedBefore} mismatches fixed, ${still} still failing${broke ? `, ${broke} new` : ''}.`;
  return h('section', { class: 'section compare' },
    h('h2', {}, icon('repeat', 16), ' Re-run compared with the original'),
    h('p', { class: `compare-headline ${after.some((x) => x.c.status === 'mismatch') ? 'mismatch' : 'match'}` }, headline),
    h('table', { class: 'compare-table' },
      h('thead', {}, h('tr', {}, h('th', {}, 'Said'), h('th', {}, 'Seen before'), h('th', {}, 'Seen now'))),
      h('tbody', {}, rows)));
}

function exportsSection(view, opts) {
  const id = view.id;
  const cache = opts.exportCache;
  const pre = h('pre', { class: 'export-code' }, 'Loading…');
  const tabs = [
    { key: 'md', label: 'GitHub issue', file: `expect-${id}.md`, load: () => api.markdown(id), type: 'text/markdown' },
    { key: 'test', label: view.analysis.surface === 'wire' ? 'API test (no browser)' : 'Playwright test', file: `expect-${id}.spec.ts`, load: () => api.playwright(id), type: 'text/plain' },
    { key: 'json', label: 'Recording (JSON)', file: `expect-${id}.json`, load: () => api.sessionJson(id).then((d) => JSON.stringify(d, null, 2)), type: 'application/json' }
  ];
  let current = tabs.find((t) => t.key === opts.exportTab) || tabs[0];
  const tabBar = h('div', { class: 'tabs small' });
  const show = async (tab) => {
    current = tab;
    opts.onExportTab && opts.onExportTab(tab.key);
    for (const b of tabBar.children) b.classList.toggle('active', b.dataset.key === tab.key);
    const key = `${tab.key}:${view.rev}`;
    if (!cache.has(key)) {
      pre.textContent = 'Loading…';
      try { cache.set(key, await tab.load()); } catch (err) { cache.set(key, `Could not load: ${err.message}`); }
    }
    if (current === tab) {
      const text = cache.get(key);
      pre.textContent = text.length > 60000 ? `${text.slice(0, 60000)}\n… (${text.length - 60000} more characters; use Download for the whole file)` : text;
    }
  };
  for (const t of tabs) tabBar.append(h('button', { type: 'button', dataset: { key: t.key }, onclick: () => show(t) }, t.label));
  const text = () => cache.get(`${current.key}:${view.rev}`) || '';

  const repoInput = h('input', { class: 'repo-input', placeholder: 'owner/repo', value: opts.repo || localStorage.getItem('expect.repo') || '', 'aria-label': 'GitHub repository for the issue' });
  const openIssue = async () => {
    const repo = repoInput.value.trim().replace(/^https?:\/\/github\.com\//, '').replace(/\/+$/, '');
    if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) { repoInput.focus(); return 'Enter owner/repo'; }
    localStorage.setItem('expect.repo', repo);
    let body = cache.get(`md:${view.rev}`);
    if (!body) { body = await api.markdown(id); cache.set(`md:${view.rev}`, body); }
    // GitHub accepts a prefilled body in the URL; long reports are cut, the full text is on the clipboard.
    const title = view.analysis.title;
    const short = body.replace(/^# .*\n+/, '');
    const cut = short.length > 5200 ? `${short.slice(0, 5200)}\n\n_(truncated - paste the full report from your clipboard)_` : short;
    await copyText(body);
    window.open(`https://github.com/${repo}/issues/new?title=${encodeURIComponent(title)}&body=${encodeURIComponent(cut)}`, '_blank', 'noopener');
    return 'Opened (report copied)';
  };

  const section = h('section', { class: 'section exports' },
    h('h2', {}, icon('download', 16), ' Take it with you'),
    h('div', { class: 'export-bar' },
      tabBar,
      h('div', { class: 'export-actions' },
        actionButton('Copy', 'copy', async () => ((await copyText(text())) ? 'Copied' : 'Copy failed')),
        actionButton('Download', 'download', () => { download(current.file, text(), current.type); return 'Saved'; }))),
    pre,
    h('div', { class: 'issue-bar' }, h('span', {}, 'File it on GitHub:'), repoInput, actionButton('Open a new issue', 'external', openIssue, 'btn primary')));
  show(current);
  return section;
}

/**
 * @param {object} view     session view from the server
 * @param {object} opts     { onHighlight, onUnhighlight, baseline, onRerun, onRerunFixed, exportCache, exportTab, onExportTab, repo }
 */
export function renderReport(view, opts = {}) {
  const a = view.analysis;
  // A recording of a service (requests, responses, the calls it made) rather than of a page.
  const service = a.surface === 'wire';
  const all = a.items.flatMap((it) => it.checks.map((c) => ({ c, it })));
  const order = { mismatch: 0, unverified: 1, pending: 2, match: 3, note: 4 };
  const sorted = [...all].sort((x, y) => order[x.c.status] - order[y.c.status]);
  const t0 = a.env.t0 || view.startedAt;

  const head = h('header', { class: 'report-head' },
    h('div', { class: 'eyebrow' }, a.summary.mismatch ? h('span', { class: 'neq-tag' }, 'Said ≠ Seen') : a.summary.match ? h('span', { class: 'eq-tag' }, 'Said = Seen') : 'Recording'),
    h('h1', {}, a.title),
    pills(a.summary),
    h('p', { class: 'meta' },
      view.target && view.target.label ? `${view.target.label} · ` : '',
      a.summary.steps ? `${a.summary.steps} steps · ` : '',
      a.env.durationMs ? `${clock(a.env.durationMs)} · ` : '',
      view.startedAt ? new Date(view.startedAt).toLocaleString() : '',
      a.xray ? ` · source: ${a.xray.name}` : ''));

  const cards = sorted.length
    ? h('section', { class: 'section' },
      h('h2', {}, service ? 'What you said, and what the service did' : 'What you said, and what the app did'),
      h('div', { class: 'cards' }, sorted.map(({ c, it }) => checkCard(c, it, { ...opts, service }))))
    : h('section', { class: 'section empty-report' },
      h('p', {}, 'No expectations were spoken in this recording, so there is nothing to compare.'),
      h('p', { class: 'dim' }, service
        ? 'Record again and say what you expect after each request: "it should return created", "a message should be posted to the kitchen channel".'
        : 'Record again and say what you expect at each step: "the cart count should be two", "I expect an error".'));

  const byStep = new Map();
  for (const it of a.items) {
    const key = it.afterStep ?? 0;
    if (!byStep.has(key)) byStep.set(key, []);
    byStep.get(key).push(it);
  }
  const steps = h('section', { class: 'section' },
    h('h2', {}, 'Steps to reproduce'),
    h('ol', { class: 'steps' }, a.steps.map((s) => h('li', {},
      h('span', { class: 'step-text' }, s.text),
      h('span', { class: 'step-time' }, clock(s.t - t0)),
      (byStep.get(s.n) || []).map((it) => h('div', { class: `step-said ${it.status}` },
        h('span', { class: `mark ${it.status}` }, (STATUS[it.status] || STATUS.note).mark),
        h('q', {}, it.utterance.text)))))));

  const obs = a.observations || {};
  const evidence = (obs.failedRequests && obs.failedRequests.length) || (obs.consoleErrors && obs.consoleErrors.length)
    ? h('section', { class: 'section' },
      h('h2', {}, 'Recorded evidence'),
      h('ul', { class: 'evidence' },
        (obs.failedRequests || []).map((r) => h('li', {}, h('span', { class: 'step-time' }, clock(r.t - t0)), icon('net', 13), h('code', {}, reqName(r)), r.error ? ` failed (${r.error})` : ` → ${r.status}${r.soft ? `, but ${r.soft}` : ''}`, r.resBody ? h('span', { class: 'dim' }, ` ${r.resBody}`) : null)),
        (obs.consoleErrors || []).map((e) => h('li', {}, h('span', { class: 'step-time' }, clock(e.t - t0)), icon('bug', 13), h('code', {}, e.text)))))
    : null;

  const rerun = opts.onRerun && a.steps.length > 1
    ? h('section', { class: 'section rerun' },
      h('h2', {}, icon('repeat', 16), ' Check it again'),
      h('p', { class: 'dim' }, service
        ? 'EXPECT can send these requests again and re-check everything you said. After a fix, the mismatches should turn into matches.'
        : 'EXPECT can repeat these steps in the app and re-check everything you said. After a fix, the mismatches should turn into matches.'),
      h('div', { class: 'row' },
        h('button', { class: 'btn', type: 'button', onclick: () => opts.onRerun(false) }, icon('repeat', 15), ' Re-run this recording'),
        opts.onRerunFixed ? h('button', { class: 'btn primary', type: 'button', onclick: () => opts.onRerunFixed() }, icon('check', 15), ' Re-run against the fixed build') : null),
      opts.onRerunFixed ? h('p', { class: 'dim small' }, 'The demo shop ships a second build (v1.4.3) with its bugs fixed, standing in for "the developer deployed a fix".') : null)
    : null;

  // Everything that went over the wire, in order: each request, its answer, and what it set off.
  const exchanges = a.wire && (a.wire.exchanges.length || a.wire.logs.length) ? renderExchanges(a.wire, { t0, open: opts.wireOpen || new Set() }) : null;
  const wireSection = exchanges
    ? h('section', { class: 'section' },
      h('h2', {}, icon('net', 15), service ? ' What went over the wire' : ' What the backend did'),
      service ? null : h('p', { class: 'dim' }, 'Calls your backend made through EXPECT\'s relay while you used the page.'),
      exchanges)
    : null;

  return h('div', { class: 'report' },
    head,
    opts.baseline ? comparison(view, opts.baseline) : null,
    cards,
    rerun,
    steps,
    wireSection,
    evidence,
    a.summary.steps ? exportsSection(view, opts) : null);
}

export { SOURCE_LABEL, reqName };
