// The wire: recording a service instead of a page.
//
// A web app is recorded by a script inside the page. A backend has no page, so EXPECT stands
// where its traffic passes and writes down what goes by:
//
//   inbound    /__expect__/in/<path>            requests sent to the service under test
//              (and the proxy port, unchanged paths)
//   outbound   /__expect__/relay/<host>/<path>  calls the service makes to something else:
//                                               point its SLACK_API_URL (or any base URL) here
//   logs       POST /__expect__/log             the service's output, a line at a time
//   anything   POST /__expect__/observe         { name, data }: what any other system saw
//
// Everything is forwarded untouched. What is recorded has passwords, tokens and keys replaced
// by dots before it is stored. The events use the vocabulary the engine already knows (an
// action, a request, a snapshot of elements), so a response is judged exactly like a page.

import http from 'node:http';
import https from 'node:https';
import zlib from 'node:zlib';
import {
  parseBody, maskSecrets, maskHeaders, softFailure, projectResponse, projectCall, projectObservation, requestElement
} from '../engine/wire.js';
import { describeCall } from '../engine/services.js';
import { CORS, send, sendJSON, readBody } from './http.js';

const MAX_RECORD = 256 * 1024;        // bytes of one body kept in a recording
const MAX_KEPT_CALLS = 12;            // outbound calls whose fields stay "on screen"
const SETTLE_QUIET_MS = 350;
const SETTLE_MAX_MS = 5000;
const HOP_BY_HOP = new Set(['connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization', 'te', 'trailer', 'upgrade', 'proxy-connection', 'host']);

const PRIVATE = /^(?:127\.|10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.|169\.254\.|::1$|::ffff:(?:127\.|10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)|f[cd][0-9a-f]{2}:|fe80:)/i;
const LOOPBACK_HOST = /^(?:localhost|[\w-]+\.localhost|127\.\d+\.\d+\.\d+|\[?::1\]?|0\.0\.0\.0|host\.docker\.internal)$/i;

function decode(buffer, encoding) {
  const enc = String(encoding || '').toLowerCase().trim();
  if (!enc || enc === 'identity') return buffer;
  if (enc === 'gzip' || enc === 'x-gzip') return zlib.gunzipSync(buffer);
  if (enc === 'deflate') { try { return zlib.inflateSync(buffer); } catch { return zlib.inflateRawSync(buffer); } }
  if (enc === 'br') return zlib.brotliDecompressSync(buffer);
  if (enc === 'zstd' && zlib.zstdDecompressSync) return zlib.zstdDecompressSync(buffer);
  throw new Error(`unsupported content-encoding: ${enc}`);
}

const isTextual = (type) => !type || /json|text|xml|javascript|x-www-form-urlencoded|graphql|csv|yaml/i.test(String(type));

/** Collect up to MAX_RECORD bytes of a stream without disturbing it. */
function tap(stream) {
  const chunks = [];
  let size = 0;
  let over = false;
  stream.on('data', (c) => {
    size += c.length;
    if (size > MAX_RECORD) over = true; else chunks.push(c);
  });
  return { get size() { return size; }, get over() { return over; }, buffer: () => Buffer.concat(chunks) };
}

/** A body as recorded: text, with secrets masked; or a note saying why it is not there. */
function recordable(tapped, type, encoding) {
  if (!tapped.size) return { text: '', value: undefined };
  if (tapped.over) return { text: '', note: `${Math.round(tapped.size / 1024)} KB, too large to record` };
  if (!isTextual(type)) return { text: '', note: `${String(type).split(';')[0]}, ${tapped.size} bytes` };
  let text;
  try { text = decode(tapped.buffer(), encoding).toString('utf8'); } catch { return { text: '', note: 'could not be decoded' }; }
  const parsed = parseBody(text, type);
  if (parsed.kind === 'json' || parsed.kind === 'form') {
    const masked = maskSecrets(parsed.value);
    return { text: JSON.stringify(masked), value: masked, kind: parsed.kind };
  }
  return { text, value: parsed.kind === 'empty' ? undefined : text, kind: parsed.kind };
}

function levelOf(line) {
  const t = line.trim();
  if (t.startsWith('{')) {
    try {
      const j = JSON.parse(t);
      const lv = j.level ?? j.severity ?? j.lvl ?? j.levelname;
      const text = String(j.msg ?? j.message ?? j.event ?? t);
      if (typeof lv === 'number') return { level: lv >= 50 ? 'error' : lv >= 40 ? 'warn' : 'log', text };
      if (typeof lv === 'string') return { level: /^(?:error|err|fatal|crit|critical|panic|emerg|alert)/i.test(lv) ? 'error' : /^warn/i.test(lv) ? 'warn' : 'log', text };
      return { level: 'log', text };
    } catch { /* not JSON: read it as text */ }
  }
  if (/\b(?:ERROR|ERR!|FATAL|CRITICAL|PANIC)\b|\b(?:Unhandled|Uncaught)\b|(?:Error|Exception)(?::|\b.*\bat\b)|^Traceback \(most recent call last\)|^panic:/.test(t)) return { level: 'error', text: t };
  if (/\bWARN(?:ING)?\b|\bDeprecationWarning\b/.test(t)) return { level: 'warn', text: t };
  return { level: 'log', text: t };
}

export function createWire({ hub, config, log = () => {} }) {
  const states = new Map();           // session id -> what is currently "on screen" from the wire
  const stateOf = (s) => {
    let st = states.get(s.id);
    if (!st) {
      st = { seq: 0, callSeq: 0, obsSeq: 0, inEids: new Set(), calls: [], inflightOut: 0, lastAt: Date.now(), raw: new Map() };
      states.set(s.id, st);
      // Forget recordings that are gone, so this map cannot grow without bound.
      for (const id of states.keys()) if (!hub.get(id)) states.delete(id);
    }
    return st;
  };
  const now = (s) => Date.now() - (s.skew || 0);
  const emit = (s, events) => { if (events.length) hub.addEvents(s.id, { events }); };
  const recordingService = () => { const s = hub.active; return s && s.target && s.target.mode === 'service' ? s : null; };

  /** Only this machine and its private network may send traffic through EXPECT. */
  const allowed = (req) => {
    if (config.hosted) return false;
    if (config.relayOpen) return true;
    return PRIVATE.test(String(req.socket.remoteAddress || ''));
  };

  /**
   * Send a request on and stream the answer back, keeping a copy of both bodies.
   * @returns {Promise<object>} what happened: status, headers, recorded bodies, timing
   */
  function forward(req, res, { url, headers, rewriteLocation }) {
    return new Promise((resolve) => {
      const target = new URL(url);
      const secure = target.protocol === 'https:';
      const started = Date.now();
      const reqTap = tap(req);
      const out = { status: 0, error: null, resHeaders: {}, started };
      let settled = false;
      const done = (extra) => { if (settled) return; settled = true; resolve({ ...out, ...extra, dur: Date.now() - started, reqTap }); };

      const upstream = (secure ? https : http).request({
        protocol: target.protocol, hostname: target.hostname, port: target.port || (secure ? 443 : 80),
        method: req.method, path: target.pathname + target.search, headers,
        servername: secure ? target.hostname : undefined
      }, (up) => {
        out.status = up.statusCode || 502;
        const head = { ...up.headers };
        if (rewriteLocation && head.location) head.location = rewriteLocation(head.location);
        out.resHeaders = up.headers;
        const resTap = tap(up);
        try { res.writeHead(out.status, up.statusMessage, head); } catch { /* the client has gone */ }
        up.pipe(res);
        up.on('end', () => done({ resTap }));
        up.on('error', (err) => { out.error = err.code || err.message; try { res.destroy(); } catch { /* gone */ } done({ resTap }); });
      });
      upstream.setTimeout(60000, () => upstream.destroy(Object.assign(new Error('timed out'), { code: 'ETIMEDOUT' })));
      upstream.on('error', (err) => {
        out.error = err.code || err.message;
        if (!res.headersSent) {
          sendJSON(res, 502, {
            error: `EXPECT could not reach ${target.origin} (${out.error})`,
            hint: /^(?:localhost|127\.)/.test(target.hostname) && config.inDocker ? 'Inside Docker, a service on your machine is at host.docker.internal, not localhost.' : 'Check that it is running and reachable from where EXPECT runs.'
          });
        } else { try { res.destroy(); } catch { /* gone */ } }
        done({});
      });
      req.on('aborted', () => upstream.destroy());
      req.pipe(upstream);
    });
  }

  const forwardHeaders = (req, host) => {
    const headers = {};
    for (const [k, v] of Object.entries(req.headers)) if (!HOP_BY_HOP.has(k)) headers[k] = v;
    headers.host = host;
    return headers;
  };

  function scheduleSettle(s, st, actionId) {
    const began = Date.now();
    const check = () => {
      if (!hub.get(s.id)) return;
      const quiet = st.inflightOut === 0 && Date.now() - st.lastAt >= SETTLE_QUIET_MS;
      if (quiet || Date.now() - began > SETTLE_MAX_MS) { emit(s, [{ k: 'settle', action: actionId, t: now(s), surface: 'wire' }]); return; }
      const timer = setTimeout(check, 90);
      if (timer.unref) timer.unref();
    };
    const timer = setTimeout(check, SETTLE_QUIET_MS);
    if (timer.unref) timer.unref();
  }

  // ---- inbound: a request to the service under test -------------------------

  /**
   * @param {string} path  path and query as the service should see them
   * @param {string} base  the service's URL (may carry a path prefix)
   * @param {string} [mount]  the prefix this arrived under on EXPECT ("/__expect__/in"), if any
   */
  async function inbound(req, res, { path, base, mount = '' }) {
    const s = recordingService();
    const origin = new URL(base);
    const prefix = origin.pathname.replace(/\/+$/, '');
    const url = origin.origin + prefix + path;
    const headers = forwardHeaders(req, origin.host);
    const rewriteLocation = (loc) => {
      try {
        const u = new URL(loc, url);
        if (u.origin !== origin.origin) return loc;
        const rest = prefix && u.pathname.startsWith(prefix) ? u.pathname.slice(prefix.length) || '/' : u.pathname;
        return `${mount}${rest}${u.search}${u.hash}`;
      } catch { return loc; }
    };
    if (!s) { await forward(req, res, { url, headers, rewriteLocation }); return; }

    const st = stateOf(s);
    const id = `x${++st.seq}`;
    const t0 = now(s);
    st.lastAt = Date.now();
    // A new request clears what earlier calls left behind; the last response stays until this one answers.
    const gone = st.calls.flatMap((c) => c.eids);
    st.calls = [];
    const action = {
      k: 'action', t: t0, id, type: 'request', surface: 'wire', method: req.method, path,
      el: requestElement({ id, method: req.method, url: path })
    };
    emit(s, [action, ...(gone.length ? [{ k: 'snap', t: t0, surface: 'wire', els: [], gone }] : [])]);

    const r = await forward(req, res, { url, headers, rewriteLocation });
    const reqType = req.headers['content-type'];
    const sent = recordable(r.reqTap, reqType, req.headers['content-encoding']);
    const got = r.resTap ? recordable(r.resTap, r.resHeaders['content-type'], r.resHeaders['content-encoding']) : { text: '' };
    const soft = r.status >= 200 && r.status < 300 && got.value && typeof got.value === 'object' ? softFailure(got.value) : null;
    const x = {
      k: 'net', t: t0, id, dir: 'in', surface: 'wire', method: req.method, url: path, status: r.status, ok: r.status >= 200 && r.status < 400 && !r.error,
      dur: r.dur, reqHeaders: maskHeaders(req.headers), resHeaders: maskHeaders(r.resHeaders)
    };
    if (r.error) x.error = r.error;
    if (sent.text) { x.reqBody = sent.text; x.reqType = sent.kind === 'form' ? 'application/json' : reqType; }
    if (sent.note) x.reqNote = sent.note;
    if (got.text) { x.resBody = got.text; x.resType = got.kind === 'form' ? 'application/json' : r.resHeaders['content-type']; }
    if (got.note) x.resNote = got.note;
    if (soft) x.soft = soft;
    // What is needed to send it again (a re-run), kept in memory only and never written out.
    st.raw.set(id, { method: req.method, path, headers: { ...req.headers }, body: r.reqTap.over ? null : r.reqTap.buffer() });
    if (st.raw.size > 400) st.raw.delete(st.raw.keys().next().value);
    // Fill in the request on the action, now that its body has been read.
    action.req = { headers: x.reqHeaders, body: x.reqBody, type: x.reqType, note: x.reqNote };

    const els = projectResponse(x);
    const next = new Set(els.map((d) => d.eid));
    const stale = [...st.inEids].filter((eid) => !next.has(eid));
    st.inEids = next;
    const t1 = now(s);
    st.lastAt = Date.now();
    emit(s, [x, { k: 'snap', t: t1, surface: 'wire', els, gone: stale }]);
    scheduleSettle(s, st, id);
  }

  // ---- outbound: a call the service makes to something else -----------------

  async function relay(req, res, m) {
    const label = m[1] || '';
    const host = m[3];
    const bare = host.replace(/:\d+$/, '').replace(/^\[|\]$/g, '');
    const scheme = m[2] || (LOOPBACK_HOST.test(bare) || /^[\d.]+$/.test(bare) || /:\d+$/.test(host) ? 'http' : 'https');
    let url;
    try { url = new URL(`${scheme}://${host}${m[4] || '/'}${m[5] || ''}`); } catch { sendJSON(res, 400, { error: `"${host}" is not a host EXPECT can call` }); req.resume(); return; }
    // Never a way back into EXPECT itself, except for the stand-in chat service its demo uses.
    const own = LOOPBACK_HOST.test(url.hostname) && [config.port, config.proxyPort].includes(Number(url.port || 80));
    const demoChat = own && /^\/demo-chat\//.test(url.pathname);
    if (own && !demoChat) { sendJSON(res, 400, { error: 'That address is EXPECT itself.' }); req.resume(); return; }
    // Inside a container "localhost" is the container. A service on the machine running Docker
    // is reached as host.docker.internal, the same as for an app under test.
    const shownHost = url.host;
    if (config.inDocker && !own && /^(?:localhost|127\.\d+\.\d+\.\d+)$/i.test(url.hostname)) url.hostname = 'host.docker.internal';
    if (!demoChat && !allowed(req)) {
      sendJSON(res, 403, { error: config.hosted ? 'The relay is switched off on this hosted copy. Run EXPECT on your own machine.' : 'The relay only accepts traffic from this machine and its private network.' });
      req.resume();
      return;
    }

    const s = hub.active;
    const headers = forwardHeaders(req, url.host);
    if (!s) { await forward(req, res, { url: url.href, headers }); return; }

    const st = stateOf(s);
    const seq = ++st.callSeq;
    const id = `o${seq}`;
    const t0 = now(s);
    st.inflightOut += 1;
    st.lastAt = Date.now();
    let r;
    try { r = await forward(req, res, { url: url.href, headers }); } finally { st.inflightOut = Math.max(0, st.inflightOut - 1); }
    const reqType = req.headers['content-type'];
    const sent = recordable(r.reqTap, reqType, req.headers['content-encoding']);
    const got = r.resTap ? recordable(r.resTap, r.resHeaders['content-type'], r.resHeaders['content-encoding']) : { text: '' };
    const soft = r.status >= 200 && r.status < 300 && got.value && typeof got.value === 'object' ? softFailure(got.value) : null;
    const info = describeCall({ host: shownHost, path: url.pathname, label });
    const shown = new URL(url.href);
    shown.host = shownHost;
    for (const k of [...shown.searchParams.keys()]) if (/token|key|secret|signature|password/i.test(k)) shown.searchParams.set(k, '•••');
    const x = {
      k: 'net', t: t0, id, seq, dir: 'out', surface: 'wire', method: req.method, url: shown.href, host: shownHost, peer: info.peer, words: info.words,
      noun: info.noun || undefined, status: r.status, ok: r.status >= 200 && r.status < 400 && !r.error, dur: r.dur,
      reqHeaders: maskHeaders(req.headers), resHeaders: maskHeaders(r.resHeaders)
    };
    if (label) x.label = label;
    if (r.error) x.error = r.error;
    if (sent.text) { x.reqBody = sent.text; x.reqType = sent.kind === 'form' ? 'application/json' : reqType; }
    if (got.text) { x.resBody = got.text; x.resType = got.kind === 'form' ? 'application/json' : r.resHeaders['content-type']; }
    if (soft) x.soft = soft;

    const els = projectCall(x);
    st.calls.push({ id, eids: els.map((d) => d.eid) });
    const gone = [];
    while (st.calls.length > MAX_KEPT_CALLS) gone.push(...st.calls.shift().eids);
    st.lastAt = Date.now();
    emit(s, [x, { k: 'snap', t: now(s), surface: 'wire', els, gone }]);
  }

  // ---- logs and other observations ----------------------------------------------

  /** A reader of log lines from one source: keeps a stack trace with the error above it. */
  function lineReader(source) {
    let last = null;
    return (line) => {
      const s = hub.active;
      if (!s || !String(line).trim()) return false;
      const clean = String(line).replace(/\u001b\[[0-9;]*m/g, '').replace(/\r$/, '');
      // The lines of a stack trace belong to the error above them.
      if (last && last.level === 'error' && /^\s+(?:at |File "|\.\.\.|\^|~)|^\s{2,}\S/.test(clean) && Date.now() - last.wall < 400) {
        last.event.stack = `${last.event.stack || last.event.text}\n${clean}`.slice(0, 4000);
        return false;
      }
      const { level, text } = levelOf(clean);
      const event = { k: 'console', t: now(s), level, text: text.slice(0, 2000), source, surface: 'wire' };
      last = { level, event, wall: Date.now() };
      emit(s, [event]);
      return true;
    };
  }
  const readers = new Map();
  /** A log line from a service running inside this process (the demo shop). */
  function logLine(text, source = 'server') {
    if (!readers.has(source)) readers.set(source, lineReader(source));
    for (const line of String(text).split('\n')) readers.get(source)(line);
  }

  function logs(req, res) {
    const source = new URL(req.url, 'http://x').searchParams.get('source') || 'server';
    let rest = '';
    let count = 0;
    const read = lineReader(source);
    const take = (line) => { if (read(line)) count += 1; };
    req.setEncoding('utf8');
    req.on('data', (chunk) => {
      rest += chunk;
      const lines = rest.split('\n');
      rest = lines.pop();
      for (const l of lines) take(l);
      if (rest.length > 64 * 1024) { take(rest); rest = ''; }
    });
    req.on('end', () => { if (rest) take(rest); sendJSON(res, 200, { lines: count, recording: Boolean(hub.active) }, CORS); });
    req.on('error', () => { try { res.destroy(); } catch { /* gone */ } });
  }

  async function observe(req, res) {
    const raw = (await readBody(req, 1024 * 1024)).toString('utf8');
    let items;
    try { const j = JSON.parse(raw); items = Array.isArray(j) ? j : [j]; } catch { sendJSON(res, 400, { error: 'Send JSON: { "name": "email.queued", "data": { ... } }' }, CORS); return; }
    const s = hub.active;
    if (!s) { sendJSON(res, 200, { recorded: 0, recording: false }, CORS); return; }
    const st = stateOf(s);
    const events = [];
    for (const item of items.slice(0, 50)) {
      if (!item || typeof item !== 'object') continue;
      const seq = ++st.obsSeq;
      const name = String(item.name || item.event || item.type || 'event').slice(0, 80);
      const data = maskSecrets(item.data !== undefined ? item.data : Object.fromEntries(Object.entries(item).filter(([k]) => !/^(?:name|event|type)$/.test(k))));
      const els = projectObservation({ id: `e${seq}`, seq, name, data });
      st.calls.push({ id: `e${seq}`, eids: els.map((d) => d.eid) });
      const t = now(s);
      events.push({ k: 'obs', t, id: `e${seq}`, name, data, surface: 'wire' }, { k: 'snap', t, surface: 'wire', els, gone: [] });
    }
    st.lastAt = Date.now();
    emit(s, events);
    sendJSON(res, 200, { recorded: events.length / 2, recording: true }, CORS);
  }

  // ---- routing ----------------------------------------------------------------------

  /** @returns {Promise<boolean>} whether the request was one of the wire's */
  async function handle(req, res, { getTarget }) {
    const raw = req.url;
    if (!raw.startsWith('/__expect__/')) return false;
    let m;
    if ((m = /^\/__expect__\/relay\/(?:~([\w.-]+)\/)?(?:(https?)\/)?([^/?#]+)(\/[^?#]*)?(\?[^#]*)?/.exec(raw))) { await relay(req, res, m); return true; }
    if (/^\/__expect__\/in(?:[/?]|$)/.test(raw)) {
      if (req.method === 'OPTIONS' && !recordingService()) { send(res, 204, '', CORS); return true; }
      const s = recordingService();
      const base = s ? (s.target.upstream || s.target.origin) : getTarget();
      if (!base || config.hosted && !(s && s.target.demo)) {
        sendJSON(res, 503, { error: 'No service is being recorded. Start a recording of your service in the EXPECT studio first.' }, CORS);
        req.resume();
        return true;
      }
      const path = raw.slice('/__expect__/in'.length) || '/';
      await inbound(req, res, { path: path.startsWith('/') ? path : `/${path}`, base, mount: '/__expect__/in' });
      return true;
    }
    if (/^\/__expect__\/log(?:\?|$)/.test(raw) && (req.method === 'POST' || req.method === 'PUT')) { logs(req, res); return true; }
    if (/^\/__expect__\/observe(?:\?|$)/.test(raw) && req.method === 'POST') { await observe(req, res); return true; }
    return false;
  }

  const pause = (ms) => new Promise((r) => { const t = setTimeout(r, ms); if (t.unref) t.unref(); });

  /**
   * Send the requests of a finished recording again, in order, and say the same sentences at
   * the same points. The result is a new recording that can be compared with the first.
   * Requests are sent as they were (credentials included) while this server still remembers
   * them; after a restart only what was stored is left, and hidden values stay hidden.
   * @returns {Promise<object>} the new session
   */
  async function replay(sourceId, { name, build } = {}) {
    const source = hub.get(sourceId);
    if (!source || !source.target || source.target.mode !== 'service') throw Object.assign(new Error('That is not a recording of a service'), { status: 400 });
    if (hub.active) throw Object.assign(new Error('Stop the recording that is running before starting a re-run'), { status: 409 });
    const a = hub.analysis(sourceId);
    const target = { ...source.target, rerunOf: sourceId };
    if (build) { target.build = build; if (target.demo) target.label = build === 'fixed' ? 'Tapri orders API, fixed build v1.4.3' : 'Tapri orders API'; }
    const s = hub.create({ target, name: (name || `Re-run: ${a.title}`).slice(0, 118) });
    hub.addEvents(s.id, { events: [{ k: 'page', surface: 'wire', t: s.startedAt, url: target.url, title: target.label }] });
    const say = (step) => {
      for (const it of a.items) if ((it.afterStep ?? 0) === step) hub.addUtterance(s.id, { text: it.utterance.text, source: 'script' });
    };
    const origin = `http://127.0.0.1:${config.port}`;
    let hidden = 0;
    try {
      say(0);
      for (const step of a.steps) {
        if (step.type !== 'request' || !step.request) { say(step.n); continue; }
        if (hub.activeId !== s.id) break;                     // stopped from the studio
        const raw = rawRequest(sourceId, step.actionId);
        const init = { method: step.request.method, headers: {}, redirect: 'manual' };
        // The demo shop serves the build its visitor chose; a re-run "after the fix" chooses the fixed one.
        const pick = build && source.target.demo ? `tapri_build=${build === 'fixed' ? 'fixed' : 'buggy'}` : '';
        if (raw) {
          for (const [k, v] of Object.entries(raw.headers)) if (!HOP_BY_HOP.has(k) && k !== 'content-length' && k !== 'accept-encoding') init.headers[k] = v;
          if (raw.body && raw.body.length && !/^(?:GET|HEAD)$/.test(init.method)) init.body = raw.body;
        } else {
          for (const [k, v] of Object.entries(step.request.headers || {})) { if (String(v).includes('•••')) hidden += 1; else init.headers[k] = v; }
          if (step.request.body && !/^(?:GET|HEAD)$/.test(init.method)) {
            if (step.request.body.includes('•••')) hidden += 1;
            const type = String(step.request.contentType || '').split(';')[0];
            if (/x-www-form-urlencoded/.test(type)) {
              let parsed = null;
              try { parsed = JSON.parse(step.request.body); } catch { parsed = null; }
              init.body = parsed ? new URLSearchParams(Object.entries(parsed).map(([k, v]) => [k, v !== null && typeof v === 'object' ? JSON.stringify(v) : String(v)])).toString() : step.request.body;
            } else init.body = step.request.body;
            if (type) init.headers['content-type'] = type;
          }
        }
        // (Whatever build the first run's browser had chosen is replaced, not added to.)
        if (pick) init.headers.cookie = [String(init.headers.cookie || '').split(/;\s*/).filter((c) => c && !/^tapri_build=/.test(c)).join('; '), pick].filter(Boolean).join('; ');
        const st = stateOf(s);
        const before = st.seq;
        try {
          const res = await fetch(`${origin}/__expect__/in${step.request.path}`, init);
          await res.arrayBuffer();
        } catch (err) { log(`re-run: ${init.method} ${step.request.path} failed: ${err.message}`); }
        // Wait until this request, and what it set off, has settled.
        const id = `x${before + 1}`;
        for (let i = 0; i < 120; i++) {
          if (s.events.some((e) => e.k === 'settle' && e.action === id)) break;
          await pause(50);
        }
        await pause(30);
        say(step.n);
        await pause(20);
      }
    } finally {
      if (hub.activeId === s.id) hub.stop(s.id);
    }
    if (hidden) s.rerunNote = `${hidden} value${hidden === 1 ? '' : 's'} that had been hidden when this was recorded could not be sent again.`;
    return s;
  }

  function rawRequest(sessionId, actionId) { const st = states.get(sessionId); return st ? st.raw.get(actionId) || null : null; }

  return {
    handle,
    replay,
    logLine,
    /** The proxy port and app.localhost, while a service is being recorded: same paths, recorded. */
    async gateway(req, res) {
      const s = recordingService();
      if (!s) return false;
      await inbound(req, res, { path: req.url, base: s.target.upstream || s.target.origin });
      return true;
    },
    /** The request as it was sent, for a re-run. Memory only. */
    rawRequest,
    /** Send a request to the service as if a client had, and record it. Used by re-runs. */
    inbound
  };
}
