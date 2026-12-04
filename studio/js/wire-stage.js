// The stage for a recording of a service. There is no page to show, so this is what "the app"
// looks like: a place to send requests from, how to connect the service, and what went over
// the wire - each request, what came back, what the service called, and what it logged.

import { h, clear, icon, clock, copyText } from './dom.js';
import { api, MOUNT } from './api.js';

const pretty = (text) => {
  if (!text) return '';
  try { return JSON.stringify(JSON.parse(text), null, 2); } catch { return text; }
};
const short = (url) => {
  try { const u = new URL(url); return u.pathname.split('/').filter(Boolean).slice(-2).join('/').replace(/^api\//, '') || '/'; } catch { return url; }
};
const statusClass = (x) => (x.error || x.status === 0 ? 'bad' : x.soft ? 'bad' : x.status >= 500 ? 'bad' : x.status >= 400 ? 'warn' : 'ok');

/** One call the service made to something else. */
function callRow(x) {
  const failed = Boolean(x.error || x.soft || x.status >= 400);
  return h('li', { class: `call ${failed ? 'bad' : ''}`, dataset: { peer: x.peer || '' } },
    h('div', { class: 'call-head' },
      h('span', { class: 'arrow' }, '↳'),
      h('b', {}, x.peer || 'another service'),
      h('span', { class: 'dim' }, x.noun ? ` ${x.noun}` : ''),
      x.to ? h('span', { class: 'to' }, ' → ', h('code', {}, x.to)) : h('code', { class: 'dim' }, ` ${x.method} ${short(x.url)}`),
      h('span', { class: 'spacer' }),
      h('span', { class: `status ${statusClass(x)}` }, x.error ? 'no answer' : String(x.status)),
      x.soft ? h('span', { class: 'soft' }, x.soft.replace(/^the body (?:says|lists|carries) /, '')) : null),
    x.says ? h('div', { class: 'call-says' }, x.says) : null,
    h('details', {},
      h('summary', {}, 'what was sent, and the answer'),
      x.reqBody ? h('pre', {}, pretty(x.reqBody)) : null,
      x.resBody ? h('pre', { class: failed ? 'bad' : '' }, pretty(x.resBody)) : null));
}

/**
 * The exchanges of a recording as a list: each request with the calls and log lines it set off.
 * @param {object} wire  analysis.wire
 * @param {{ t0: number, open?: Set<string>, latestOpen?: boolean }} opts
 */
export function renderExchanges(wire, opts = {}) {
  const t0 = opts.t0 || 0;
  const open = opts.open || new Set();
  const rows = [
    ...(wire.exchanges || []).map((x) => ({ t: x.t, x })),
    ...(wire.logs || []).map((l) => ({ t: l.t, log: l }))
  ].sort((a, b) => a.t - b.t);
  const groups = [];
  let current = null;
  for (const r of rows) {
    if (r.x && r.x.dir === 'in') { current = { x: r.x, calls: [], logs: [] }; groups.push(current); continue; }
    if (!current) { current = { x: null, calls: [], logs: [] }; groups.push(current); }
    if (r.x) current.calls.push(r.x); else current.logs.push(r.log);
  }
  if (!groups.length) return null;
  const lastId = opts.latestOpen && groups.length ? (groups[groups.length - 1].x || {}).id : null;
  const remember = (key, el) => {
    if (open.has(key)) el.open = true;
    el.addEventListener('toggle', () => { if (el.open) open.add(key); else open.delete(key); });
    return el;
  };
  return h('div', { class: 'xchs' }, groups.map((g) => {
    const x = g.x;
    const failed = x && Boolean(x.error || x.soft || x.status >= 400);
    const head = x
      ? h('header', {},
        h('span', { class: `method ${x.method}` }, x.method),
        h('code', { class: 'path' }, x.url),
        h('span', { class: 'spacer' }),
        h('span', { class: `status ${statusClass(x)}` }, x.error ? 'no answer' : String(x.status)),
        typeof x.dur === 'number' ? h('span', { class: 'dim small' }, `${Math.round(x.dur)} ms`) : null,
        h('span', { class: 'step-time' }, clock(x.t - t0)))
      : h('header', {}, h('span', { class: 'dim' }, 'Without a request through EXPECT'));
    const response = x && (x.resBody || x.resNote || x.error)
      ? remember(`${x.id}:res`, h('details', { open: x.id === lastId || failed ? true : null },
        h('summary', {}, 'Response', x.soft ? h('span', { class: 'soft' }, x.soft.replace(/^the body /, 'the body ')) : null),
        h('pre', { class: failed ? 'bad' : '' }, x.error ? `no response (${x.error})` : x.resBody ? pretty(x.resBody) : `(${x.resNote})`)))
      : null;
    const request = x && (x.reqBody || x.reqNote)
      ? remember(`${x.id}:req`, h('details', {}, h('summary', {}, 'What was sent'), h('pre', {}, x.reqBody ? pretty(x.reqBody) : `(${x.reqNote})`)))
      : null;
    return h('article', { class: `xch ${failed ? 'bad' : ''}`, dataset: { id: x ? x.id : '' } },
      head, request, response,
      g.calls.length ? h('ul', { class: 'calls' }, g.calls.map(callRow)) : null,
      g.logs.length ? h('ul', { class: 'loglines' }, g.logs.map((l) => h('li', { class: l.level }, h('span', { class: 'lvl' }, l.level === 'error' ? 'error' : l.level === 'warn' ? 'warn' : 'log'), h('code', {}, l.text)))) : null);
  }));
}

/** A line of shell or configuration with a button to copy it. */
function copyLine(text) {
  const btn = h('button', { class: 'icon-btn tiny', type: 'button', title: 'Copy' }, icon('copy', 13));
  btn.addEventListener('click', async () => { await copyText(text); btn.classList.add('done'); setTimeout(() => btn.classList.remove('done'), 900); });
  return h('div', { class: 'copy-line' }, h('code', {}, text), btn);
}

/**
 * @param {HTMLElement} root
 * @param {object} view   the session view
 * @param {object} ctx    studio context (status)
 * @returns {{ update(view): void, send(req): Promise<{ ok: boolean, status?: number, error?: string }>, fill(req): void, dispose(): void }}
 */
export function mountWireStage(root, view, ctx) {
  const target = view.target || {};
  const origin = location.origin;
  const gateway = `${origin}/__expect__/in`;
  const relay = `${origin}/__expect__/relay`;
  const open = new Set();
  let current = view;
  let sending = false;

  // ---- the composer -----------------------------------------------------------
  const method = h('select', { class: 'field method-pick', 'aria-label': 'Method', 'data-testid': 'wire-method' },
    ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].map((m) => h('option', { value: m }, m)));
  const paths = h('datalist', { id: 'wire-paths' });
  const path = h('input', { class: 'field path-input', placeholder: '/api/orders', 'aria-label': 'Path', list: 'wire-paths', autocomplete: 'off', spellcheck: 'false', 'data-testid': 'wire-path' });
  const body = h('textarea', { class: 'field body-input', rows: '5', placeholder: '{ "json": "body" }', 'aria-label': 'Request body', spellcheck: 'false', 'data-testid': 'wire-body' });
  const headers = h('input', { class: 'field', placeholder: 'Authorization: Bearer …   (one header, optional)', 'aria-label': 'A header', autocomplete: 'off', spellcheck: 'false' });
  const sendBtn = h('button', { class: 'btn primary', type: 'submit', 'data-testid': 'wire-send' }, icon('net', 14), ' Send');
  const note = h('div', { class: 'send-note' });
  const bodyWrap = h('div', { class: 'body-wrap', hidden: true }, body);
  const syncBody = () => { bodyWrap.hidden = method.value === 'GET' || method.value === 'DELETE'; };
  method.addEventListener('change', syncBody);
  const presets = h('div', { class: 'presets' });

  const fill = (req) => {
    method.value = (req.method || 'GET').toUpperCase();
    path.value = req.path || '/';
    body.value = req.body === undefined || req.body === null ? '' : typeof req.body === 'string' ? req.body : JSON.stringify(req.body, null, 2);
    syncBody();
  };

  /** Send a request to the service, through the gateway, as any client would. */
  const send = async (req) => {
    const m = (req.method || 'GET').toUpperCase();
    const init = { method: m, headers: {} };
    const p = String(req.path || '/');
    if (req.headers) Object.assign(init.headers, req.headers);
    if (req.body !== undefined && req.body !== null && req.body !== '' && m !== 'GET' && m !== 'HEAD') {
      init.body = typeof req.body === 'string' ? req.body : JSON.stringify(req.body);
      if (!Object.keys(init.headers).some((k) => k.toLowerCase() === 'content-type')) init.headers['content-type'] = /^\s*[[{]/.test(init.body) ? 'application/json' : 'text/plain';
    }
    try {
      const res = await fetch(`${MOUNT}/__expect__/in${p.startsWith('/') ? p : `/${p}`}`, init);
      await res.text();
      return { ok: true, status: res.status };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  };

  const form = h('form', { class: 'wire-form', onsubmit: async (e) => {
    e.preventDefault();
    if (sending || !current.recording) return;
    const req = { method: method.value, path: path.value.trim() || '/', body: body.value.trim() };
    if (req.body && /^\s*[[{]/.test(req.body)) {
      try { JSON.parse(req.body); } catch (err) { note.textContent = `The body is not valid JSON: ${err.message}`; note.className = 'send-note bad'; return; }
    }
    const hm = /^([\w-]+)\s*:\s*(.+)$/.exec(headers.value.trim());
    if (hm) req.headers = { [hm[1]]: hm[2] };
    sending = true;
    sendBtn.disabled = true;
    note.textContent = '';
    const r = await send(req);
    sending = false;
    sendBtn.disabled = false;
    note.className = `send-note ${r.ok ? '' : 'bad'}`;
    note.textContent = r.ok ? '' : `Could not send it: ${r.error}`;
  } },
  h('div', { class: 'wire-line' }, method, path, paths, sendBtn),
  bodyWrap,
  h('details', { class: 'more' }, h('summary', {}, 'Add a header'), headers),
  note);

  // ---- how to connect a service of your own ---------------------------------------
  const connect = h('details', { class: 'connect' });
  const drawConnect = (map) => {
    const env = (map && map.env ? map.env : []).filter((e) => e.address).slice(0, 4);
    const talks = map && map.integrations ? map.integrations.slice(0, 5) : [];
    const example = env.length ? env[0].name : 'SLACK_API_URL';
    clear(connect,
      h('summary', {}, icon('net', 14), target.demo ? ' How this is wired (and how to wire your own service)' : ' Connect your service'),
      h('ol', { class: 'connect-steps' },
        h('li', {},
          h('b', {}, 'Send requests through EXPECT. '), 'Use this address instead of your service\'s, with the same paths. Use the box above, curl, Postman, your front end, or a tunnel for webhooks.',
          copyLine(`curl -i ${gateway}/your/path`)),
        h('li', {},
          h('b', {}, 'Let EXPECT see what your service calls. '), 'Optional. Point the base URL your service uses for another service at the relay; EXPECT passes the call on and writes down both sides.',
          copyLine(`${example}=${relay}/slack.com/api`),
          env.length
            ? h('p', { class: 'dim small' }, 'The X-ray found these in your code: ', env.map((e, i) => [i ? ', ' : '', h('code', {}, e.name)]), '. Each takes ', h('code', {}, `${relay}/<host>/<path>`), '.')
            : h('p', { class: 'dim small' }, 'The shape is ', h('code', {}, `${relay}/<host>/<path>`), '. Slack\'s client libraries take it as ', h('code', {}, 'slackApiUrl'), ' (JavaScript) or ', h('code', {}, 'base_url'), ' (Python).'),
          talks.length ? h('p', { class: 'dim small' }, 'It talks to: ', talks.map((t, i) => [i ? ', ' : '', h('b', {}, t.service), ` (${t.noun}, `, h('code', {}, `${t.where[0].file}:${t.where[0].line}`), ')'])) : null),
        h('li', {},
          h('b', {}, 'Let EXPECT read its log. '), 'Optional. Pipe the output in; errors and stack traces are attached to what you say.',
          copyLine(`node server.js 2>&1 | tee /dev/stderr | curl -sN -T - ${origin}/__expect__/log`)),
        h('li', {},
          h('b', {}, 'Anything else can report in. '), 'A job that ran, a row that was written, an email that was queued:',
          copyLine(`curl -s ${origin}/__expect__/observe -d '{"name":"email.queued","data":{"to":"asha@example.com"}}'`))),
      target.demo
        ? h('p', { class: 'dim small' }, 'In this demo the service is the Tapri shop\'s orders API. Its ', h('code', {}, 'CHAT_API_URL'), ' points at the relay, behind which is a stand-in for the kitchen\'s chat service that answers the way Slack does.')
        : h('p', { class: 'dim small' }, 'Recording ', h('code', {}, target.url || ''), '. Nothing in your service changes; passwords, tokens and keys are replaced by dots before anything is stored.'));
  };
  drawConnect(null);

  // ---- what went over the wire ------------------------------------------------------
  const list = h('div', { class: 'wire-log' });
  const empty = h('div', { class: 'wire-empty' },
    h('h2', {}, target.demo ? 'The orders API is ready' : 'Waiting for the first request'),
    h('p', {}, 'Send a request above, or from anywhere else through ', h('code', {}, gateway), '. Each one lands here with what came back, what the service called because of it, and what it logged.'),
    h('p', { class: 'dim' }, 'Then say what you expect: "it should return created", "the total should be 270", "a message should be posted to the kitchen channel".'));

  const draw = () => {
    const wire = current.analysis.wire;
    const t0 = current.analysis.env.t0 || current.startedAt;
    const rendered = wire ? renderExchanges(wire, { t0, open, latestOpen: true }) : null;
    const stick = list.scrollHeight - list.scrollTop - list.clientHeight < 120;
    clear(list, rendered || empty);
    if (stick) list.scrollTop = list.scrollHeight;
    connect.open = connect.open || (!rendered && !target.demo);
    sendBtn.disabled = sending || !current.recording;
  };

  clear(root,
    h('div', { class: 'wire-top' },
      h('div', { class: 'wire-title' }, icon('net', 15), h('b', {}, target.label || 'Service'), h('span', { class: 'dim' }, ' · requests go through EXPECT to ', h('code', {}, target.url || ''))),
      form,
      presets,
      connect),
    list);
  root.classList.add('wire-stage');
  draw();

  // Suggestions: the demo's own requests, or the routes the X-ray found in the user's code.
  const offer = (items) => {
    clear(presets, items.length ? [h('span', { class: 'dim small' }, 'Try: '), items.slice(0, 8).map((p) => h('button', { class: 'chip-btn', type: 'button', onclick: () => fill(p) }, p.label))] : null);
    clear(paths, items.map((p) => h('option', { value: p.path })));
  };
  if (target.demo) {
    api.demoScript('service').then((s) => { offer(s.presets || []); if (!path.value && s.presets && s.presets[0]) fill(s.presets[0]); }).catch(() => {});
    api.xray('demo').then((r) => drawConnect(r.map)).catch(() => {});
  } else {
    api.xray('user').then((r) => {
      if (!r.map) return;
      drawConnect(r.map);
      const routes = (r.map.routes || []).filter((x) => x.type === 'api' && /^(?:GET|POST|PUT|PATCH|DELETE|ANY)$/.test(x.method));
      offer(routes.slice(0, 8).map((x) => ({ label: `${x.method === 'ANY' ? '' : `${x.method} `}${x.path}`, method: x.method === 'ANY' ? 'GET' : x.method, path: x.path })));
    }).catch(() => {});
  }

  return {
    update(v) { current = v; draw(); },
    send,
    fill,
    dispose() { root.classList.remove('wire-stage'); }
  };
}
