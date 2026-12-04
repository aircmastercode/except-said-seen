// The studio's API. Everything here works with no keys set; optional integrations report
// "key not set" instead of failing.

import { CORS, send, sendJSON, sendText, readJSON, openSSE } from './http.js';
import { scanSource } from './xray/index.js';
import { DEMO_SCRIPT, SERVICE_DEMO_SCRIPT, SERVICE_DEMO_PRESETS } from './demo-script.js';
import { parseUtterance } from '../engine/index.js';
import { llmStatus } from './integrations/llm.js';

const LOOPBACK = /^(?:localhost|127\.\d+\.\d+\.\d+|\[?::1\]?|0\.0\.0\.0)$/i;

/**
 * Turn what the user typed into a target the proxy can reach.
 * Inside a container "localhost" is the container itself, so a loopback URL that is not one
 * of EXPECT's own ports is taken to mean the machine running Docker.
 */
export function resolveTarget(input, config) {
  let raw = String(input || '').trim();
  if (!raw) throw Object.assign(new Error('Enter the URL of the app to test'), { status: 400 });
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(raw)) raw = `http://${raw}`;
  let u;
  try { u = new URL(raw); } catch { throw Object.assign(new Error(`"${input}" is not a valid URL`), { status: 400 }); }
  if (!/^https?:$/.test(u.protocol)) throw Object.assign(new Error('Only http and https URLs can be tested'), { status: 400 });
  let upstream = u.origin;
  const port = Number(u.port || (u.protocol === 'https:' ? 443 : 80));
  const own = [config.port, config.proxyPort].includes(port);
  if (LOOPBACK.test(u.hostname)) {
    if (own) throw Object.assign(new Error('That is EXPECT itself. Enter the URL of the app you want to test.'), { status: 400 });
    if (config.inDocker && port !== config.shopPort) upstream = `${u.protocol}//host.docker.internal:${port}`;
  }
  return { url: u.href, origin: u.origin, upstream, path: u.pathname + u.search + u.hash, host: u.host };
}

/**
 * Where the address really lives. A site often answers its bare address with a redirect to
 * another origin (example.com -> www.example.com, http -> https). A browser follows it; so
 * does EXPECT, because otherwise that redirect would carry the page out of the proxy and the
 * recorder with it. If the site cannot be reached now, the address is kept as typed.
 */
export async function followToFinalOrigin(t, fetchImpl = fetch) {
  try {
    const res = await fetchImpl(t.upstream + t.path.split('#')[0], { redirect: 'follow', signal: AbortSignal.timeout(6000), headers: { accept: 'text/html,*/*;q=0.8' } });
    try { if (res.body) await res.body.cancel(); } catch { /* nothing to release */ }
    const final = new URL(res.url);
    if (!/^https?:$/.test(final.protocol) || final.origin === new URL(t.upstream).origin) return t;
    // Inside Docker the app on this machine is reached as host.docker.internal; show it as typed.
    const shown = new URL(final.href.replace('//host.docker.internal', '//localhost'));
    return { url: shown.href, origin: shown.origin, upstream: final.origin, path: final.pathname + final.search, host: shown.host };
  } catch {
    return t;
  }
}

function statusOf(ctx) {
  const { config, hub, state } = ctx;
  const demo = state.maps.demo;
  const user = state.maps.user;
  return {
    name: 'EXPECT',
    tagline: 'Said ≠ Seen',
    version: config.version,
    ports: { studio: config.port, proxy: config.proxyPort || null, shop: config.shopPort || null },
    port: config.port,
    proxy: { enabled: true, host: 'app.localhost', port: config.proxyPort || null, target: state.targetLabel || null },
    demo: { path: '/shop/', name: 'Tapri demo shop' },
    wire: { gateway: '/__expect__/in', relay: '/__expect__/relay', log: '/__expect__/log', observe: '/__expect__/observe', enabled: !config.hosted },
    host: { serverless: Boolean(config.serverless), hosted: Boolean(config.hosted) },
    voice: {
      wisprFlow: { status: 'ready', needsKey: false, note: 'The voice input. Dictate with the Wispr Flow desktop app; EXPECT takes the text Flow types. No key needed.' },
      typed: { status: 'ready', needsKey: false },
      wisprApi: config.wisprApiKey
        ? { status: 'ready', needsKey: true, note: 'Hold Option (Alt) in the app under test and talk: the audio is transcribed by the Wispr Flow API with this app\'s vocabulary as context.' }
        : { status: 'key not set', needsKey: true, env: 'WISPR_API_KEY', note: 'Optional. Set WISPR_API_KEY to also talk by holding Option: the audio is transcribed by the Wispr Flow API with your app\'s vocabulary as context.' }
    },
    llm: llmStatus(config),
    xray: { demo: demo ? demo.summary().stats : null, demoName: demo ? demo.name : null, user: user ? { name: user.name, stats: user.summary().stats, source: user.source } : null },
    active: hub.activeId,
    sessions: hub.sessions.size,
    settings: ctx.settings
  };
}

/** @returns {Promise<boolean>} whether the request was an API request */
export async function handleApi(req, res, ctx) {
  const url = new URL(req.url, 'http://expect.local');
  const p = url.pathname;
  if (!p.startsWith('/api/')) return false;
  const m = req.method;
  const { hub, config, state } = ctx;
  if (m === 'OPTIONS') { send(res, 204, '', CORS); return true; }

  if (p === '/api/status' && m === 'GET') { sendJSON(res, 200, statusOf(ctx)); return true; }

  if (p === '/api/settings') {
    if (m === 'POST') {
      const body = await readJSON(req);
      const r = ctx.settings.recorder;
      for (const k of ['hotkeys', 'wakeWord', 'autoCommit', 'cursor']) if (typeof body[k] === 'boolean') r[k] = body[k];
      if (['auto', 'wispr', 'browser'].includes(body.voice)) r.voice = body.voice;
      if (typeof body.lang === 'string') r.lang = body.lang.slice(0, 12);
    }
    sendJSON(res, 200, ctx.settings);
    return true;
  }

  if (p === '/api/sessions' && m === 'GET') { sendJSON(res, 200, { sessions: hub.list() }); return true; }

  if (p === '/api/sessions' && m === 'POST') {
    const body = await readJSON(req);
    const mode = ['proxy', 'snippet', 'service'].includes(body.mode) ? body.mode : 'demo';
    let target;
    const start = typeof body.start === 'string' && body.start.startsWith('/') && !body.start.startsWith('//') ? body.start.slice(0, 400) : null;
    if (mode === 'demo') {
      target = { mode, url: '/shop/', basePath: '/shop/', label: 'Tapri demo shop' };
      if (start && start.startsWith('/shop/')) target.start = start;
      if (body.build === 'fixed') { target.build = 'fixed'; target.label = 'Tapri demo shop, fixed build v1.4.3'; }
    } else if (mode === 'proxy') {
      if (config.hosted) throw Object.assign(new Error('Recording another site is switched off on this hosted copy. Run EXPECT on your own machine for that: docker compose up --build'), { status: 400 });
      const t = await followToFinalOrigin(resolveTarget(body.url, config));
      state.target = t.upstream;
      state.targetLabel = t.origin;
      target = { mode, url: t.url, origin: t.origin, path: start || t.path, basePath: '/', label: t.host };
    } else if (mode === 'service') {
      // A backend, an API or an integration: no page, so the recording is of its traffic.
      if (body.demo) {
        target = { mode, demo: true, url: `http://localhost:${config.port}/shop`, origin: `http://localhost:${config.port}`, upstream: `http://127.0.0.1:${config.port}/shop`, basePath: '/', label: 'Tapri orders API' };
        if (body.build === 'fixed') { target.build = 'fixed'; target.label = 'Tapri orders API, fixed build v1.4.3'; }
      } else {
        if (config.hosted) throw Object.assign(new Error('Recording another service is switched off on this hosted copy. Run EXPECT on your own machine for that: docker compose up --build'), { status: 400 });
        const t = resolveTarget(body.url, config);
        const prefix = new URL(t.url).pathname.replace(/\/+$/, '');
        target = { mode, url: t.origin + prefix, origin: t.origin, upstream: t.upstream + prefix, basePath: '/', label: t.host + prefix };
        state.target = t.upstream;
        state.targetLabel = t.origin;
      }
      target.gateway = { path: '/__expect__/in', port: config.proxyPort || null };
    } else target = { mode, label: 'Your app (snippet)', basePath: '/' };
    // A re-run remembers which recording it repeats, so the report can show before and after.
    if (typeof body.rerunOf === 'string' && hub.get(body.rerunOf)) target.rerunOf = body.rerunOf;
    // A service is timed by this server's clock (its traffic passes through here), a page by the browser's.
    const s = hub.create({ target, name: typeof body.name === 'string' ? body.name.slice(0, 120) : undefined, t: mode === 'service' ? undefined : (typeof body.t === 'number' ? body.t : undefined) });
    if (mode === 'service') hub.addEvents(s.id, { events: [{ k: 'page', surface: 'wire', t: s.startedAt, url: target.url, title: target.label }] });
    sendJSON(res, 201, { id: s.id, token: s.token, target: s.target, startedAt: s.startedAt });
    return true;
  }

  let r;
  if ((r = /^\/api\/sessions\/([\w-]+)$/.exec(p))) {
    const id = r[1];
    if (m === 'GET') {
      const v = hub.view(id);
      if (!v) sendJSON(res, 404, { error: 'No such recording' }); else sendJSON(res, 200, v);
      return true;
    }
    if (m === 'DELETE') { sendJSON(res, hub.remove(id) ? 200 : 404, { ok: true }); return true; }
  }

  if ((r = /^\/api\/sessions\/([\w-]+)\/stop$/.exec(p)) && m === 'POST') {
    const body = await readJSON(req);
    const live = hub.get(r[1]);
    const serverTimed = live && live.target && live.target.mode === 'service';
    const s = hub.stop(r[1], !serverTimed && typeof body.t === 'number' ? body.t : undefined);
    if (!s) sendJSON(res, 404, { error: 'No such recording' }); else sendJSON(res, 200, hub.view(s.id));
    return true;
  }

  // Send a recorded service's requests again and say the same things: a new recording to compare.
  if ((r = /^\/api\/sessions\/([\w-]+)\/rerun$/.exec(p)) && m === 'POST') {
    const body = await readJSON(req);
    if (!hub.get(r[1])) { sendJSON(res, 404, { error: 'No such recording' }); return true; }
    const s = await ctx.wire.replay(r[1], { name: typeof body.name === 'string' ? body.name : undefined, build: body.build === 'fixed' ? 'fixed' : undefined });
    sendJSON(res, 201, { id: s.id, note: s.rerunNote });
    return true;
  }

  if ((r = /^\/api\/sessions\/([\w-]+)\/stream$/.exec(p)) && m === 'GET') {
    if (!hub.get(r[1])) { sendJSON(res, 404, { error: 'No such recording' }); return true; }
    hub.subscribe(r[1], openSSE(req, res));
    return true;
  }

  if ((r = /^\/api\/sessions\/([\w-]+)\/utterances$/.exec(p)) && m === 'POST') {
    const body = await readJSON(req);
    const u = hub.addUtterance(r[1], { ...body, source: body.source || 'typed' });
    if (!u) { sendJSON(res, 400, { error: 'No such recording, or nothing to add' }); return true; }
    sendJSON(res, 201, hub.utteranceResult(r[1], u.id));
    return true;
  }

  if ((r = /^\/api\/sessions\/([\w-]+)\/utterances\/([\w-]+)$/.exec(p))) {
    if (m === 'PATCH') {
      const body = await readJSON(req);
      const u = hub.editUtterance(r[1], r[2], body.text);
      if (!u) sendJSON(res, 404, { error: 'No such expectation' }); else sendJSON(res, 200, hub.utteranceResult(r[1], u.id));
      return true;
    }
    if (m === 'DELETE') { sendJSON(res, hub.deleteUtterance(r[1], r[2]) ? 200 : 404, { ok: true }); return true; }
  }

  if ((r = /^\/api\/sessions\/([\w-]+)\/(report\.md|test\.spec\.ts|session\.json|analysis\.json)$/.exec(p)) && m === 'GET') {
    const s = hub.get(r[1]);
    if (!s) { sendJSON(res, 404, { error: 'No such recording' }); return true; }
    const download = url.searchParams.has('download') ? { 'content-disposition': `attachment; filename="expect-${s.id}-${r[2]}"` } : {};
    if (r[2] === 'report.md') send(res, 200, hub.markdown(s.id, { withTest: url.searchParams.get('test') !== '0' }), { 'content-type': 'text/markdown; charset=utf-8', ...download });
    else if (r[2] === 'test.spec.ts') send(res, 200, hub.playwright(s.id), { 'content-type': 'text/plain; charset=utf-8', ...download });
    else if (r[2] === 'analysis.json') sendJSON(res, 200, hub.analysis(s.id), download);
    else {
      const { token, _cache, ...data } = s;
      sendJSON(res, 200, data, download);
    }
    return true;
  }

  if (p === '/api/xray') {
    if (m === 'GET') {
      const which = url.searchParams.get('which') === 'user' ? 'user' : 'demo';
      const map = state.maps[which];
      sendJSON(res, 200, { which, map: map ? map.summary() : null });
      return true;
    }
    if (m === 'POST') {
      const body = await readJSON(req);
      const map = await scanSource(body.source, {});
      state.maps.user = map;
      sendJSON(res, 200, { which: 'user', map: map.summary() });
      return true;
    }
    if (m === 'DELETE') { state.maps.user = null; sendJSON(res, 200, { ok: true }); return true; }
  }

  if (p === '/api/xray/file' && m === 'GET') {
    const map = state.maps[url.searchParams.get('which') === 'user' ? 'user' : 'demo'];
    const file = url.searchParams.get('path') || '';
    const line = Number(url.searchParams.get('line') || 1);
    if (!map || !map.files.has(file)) { sendJSON(res, 404, { error: 'No such file in the scanned source' }); return true; }
    sendJSON(res, 200, { path: file, line, excerpt: map.excerpt(file, line, 8, 8), lines: map.files.get(file).length });
    return true;
  }

  if (p === '/api/demo-script' && m === 'GET') {
    if (url.searchParams.get('kind') === 'service') sendJSON(res, 200, { ...SERVICE_DEMO_SCRIPT, presets: SERVICE_DEMO_PRESETS });
    else sendJSON(res, 200, DEMO_SCRIPT);
    return true;
  }

  if (p === '/api/parse' && m === 'POST') {
    const body = await readJSON(req, 64 * 1024);
    const parsed = parseUtterance(String(body.text || '').slice(0, 600));
    sendJSON(res, 200, { lang: parsed.lang, normalized: parsed.normalized, expectations: parsed.expectations.map((e) => ({ kind: e.kind, understood: e.understood, why: e.why })) });
    return true;
  }

  sendJSON(res, 404, { error: 'Unknown API endpoint' });
  return true;
}

export function textResponse(res, text) { sendText(res, 200, text); }
