// The server over real HTTP: main screen, API lifecycle, the demo shop, the proxy, and the
// optional integrations against mock upstreams.

import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { loadConfig } from '../../server/config.js';
import { createExpect } from '../../server/app.js';
import { Hub } from '../../server/hub.js';
import { resolveTarget, followToFinalOrigin } from '../../server/api.js';
import { injectRecorder } from '../../server/inject.js';
import { transcribe } from '../../server/integrations/wispr-api.js';
import { rewriteExpectation, llmStatus } from '../../server/integrations/llm.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'expect-test-'));

async function boot(env = {}) {
  const dataDir = tmp();
  const config = loadConfig({ PORT: '0', PROXY_PORT: '0', SHOP_PORT: '0', DATA_DIR: dataDir, EXPECT_QUIET: '1', ...env });
  config.enableProxy = true;
  config.enableShop = true;
  const app = await createExpect(config).start();
  const url = `http://127.0.0.1:${config.port}`;
  const json = async (p, init = {}) => {
    const res = await fetch(url + p, { ...init, body: init.body && typeof init.body !== 'string' ? JSON.stringify(init.body) : init.body });
    return { status: res.status, headers: res.headers, body: (res.headers.get('content-type') || '').includes('json') ? await res.json() : await res.text() };
  };
  return { app, config, url, json, dataDir, stop: async () => { await app.stop(); fs.rmSync(dataDir, { recursive: true, force: true }); } };
}

/** An http server for the lifetime of a test. */
function serve(handler) {
  return new Promise((resolve) => {
    const server = http.createServer(handler);
    const sockets = new Set();
    server.on('connection', (s) => { sockets.add(s); s.once('close', () => sockets.delete(s)); });
    const close = () => new Promise((r) => { for (const s of sockets) s.destroy(); server.close(() => r()); });
    server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port, url: `http://127.0.0.1:${server.address().port}`, close }));
  });
}

let S;
before(async () => { S = await boot(); });
after(async () => { await S.stop(); });

// ---------------------------------------------------------------------------
// start-up requirements
// ---------------------------------------------------------------------------

test('the main screen is served, with no keys and no .env', async () => {
  const home = await S.json('/');
  assert.equal(home.status, 200);
  assert.match(home.headers.get('content-type'), /text\/html/);
  assert.match(home.body, /<title>EXPECT - Said ≠ Seen<\/title>/);
  assert.match(home.body, /Speak what you expect while you reproduce a bug/);
  assert.equal((await S.json('/healthz')).body, 'ok');

  const status = (await S.json('/api/status')).body;
  assert.equal(status.voice.wisprFlow.status, 'ready');
  assert.equal(status.voice.wisprFlow.needsKey, false);
  assert.equal(status.voice.wisprApi.status, 'key not set');
  assert.equal(status.voice.browserMic, undefined, 'voice input is Wispr Flow; no other recogniser is offered');
  assert.equal(status.llm.status, 'key not set');
  assert.ok(status.xray.demo.files > 10, 'the demo shop source was scanned at start-up');
});

test('port 3000 shows the studio under any host name; only app.localhost is the app under test', async () => {
  const ask = (host) => new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: S.config.port, path: '/', headers: { host } }, (res) => {
      let body = '';
      res.on('data', (c) => { body += c; });
      res.on('end', () => resolve(body));
    });
    req.on('error', reject);
    req.end();
  });
  // However the port is reached (an IP address, a tunnel, a domain that starts with "app."), it is the studio.
  for (const host of ['203.0.113.7:3000', 'expect.example.org', 'app.example.com', 'app.example.com:3000', 'apple.localhost:3000', 'my-app.localhost', 'app.localhost.example.com']) {
    assert.match(await ask(host), /<title>EXPECT - Said ≠ Seen<\/title>/, host);
  }
  for (const host of [`app.localhost:${S.config.port}`, 'app.localhost', 'APP.LOCALHOST:80']) {
    assert.match(await ask(host), /<title>Tapri/, host);
  }
});

test('optional features say "key not set" instead of failing', async () => {
  const r = await S.json('/__expect__/transcribe', { method: 'POST', body: { audio: 'x' } });
  assert.equal(r.status, 501);
  assert.equal(r.body.code, 'key-not-set');
  assert.match(r.body.error, /WISPR_API_KEY is not set/);
});

test('a serverless host is recognised, so the studio can say that recording will not work there', async () => {
  assert.equal(loadConfig({}).serverless, false);
  assert.equal(loadConfig({ VERCEL: '1' }).serverless, true);
  assert.deepEqual((await S.json('/api/status')).body.host, { serverless: false, hosted: false });
  const V = await boot({ VERCEL: '1' });
  try { assert.deepEqual((await V.json('/api/status')).body.host, { serverless: true, hosted: true }); } finally { await V.stop(); }
});

test('a hosted copy records its own shop but will not fetch other sites for a visitor', async () => {
  const R = await boot({ RENDER: 'true' });
  try {
    assert.deepEqual((await R.json('/api/status')).body.host, { serverless: false, hosted: true });
    const other = await R.json('/api/sessions', { method: 'POST', body: { mode: 'proxy', url: 'http://169.254.169.254/latest/meta-data' } });
    assert.equal(other.status, 400);
    assert.match(other.body.error, /switched off on this hosted copy/);
    const demo = await R.json('/api/sessions', { method: 'POST', body: { mode: 'demo' } });
    assert.equal(demo.status, 201);
  } finally { await R.stop(); }
});

test('a key left at its .env.example placeholder counts as not set', () => {
  const c = loadConfig({ WISPR_API_KEY: 'your-wispr-flow-api-key', LLM_API_KEY: 'your-llm-api-key' });
  assert.equal(c.wisprApiKey, '');
  assert.equal(c.llmApiKey, '');
  assert.equal(llmStatus(c).status, 'key not set');
  assert.equal(loadConfig({ LLM_API_KEY: 'a-key-someone-set' }).llmApiKey, 'a-key-someone-set');
});

test('static files cannot be read from outside the studio folder', async () => {
  for (const p of ['/../package.json', '/..%2f..%2fpackage.json', '/js/../../package.json', '/engine/../package.json', '/%2e%2e/%2e%2e/etc/passwd']) {
    const r = await S.json(p);
    assert.ok(r.status === 404 || !/"name": "expect-said-seen"/.test(String(r.body)), `${p} -> ${r.status}`);
    assert.doesNotMatch(String(r.body), /root:.*:0:0/);
  }
  assert.equal((await S.json('/engine/parse.js')).status, 200);
  assert.equal((await S.json('/js/main.js')).status, 200);
});

// ---------------------------------------------------------------------------
// a recording over the API
// ---------------------------------------------------------------------------

const badge = (text) => ({ eid: 'p:1', tag: 'span', testid: 'cart-count', cls: 'badge', kinds: ['badge'], text, vis: 1, sel: '[data-testid="cart-count"]', loc: { testid: 'cart-count' } });
const addBtn = { eid: 'p:2', tag: 'button', role: 'button', testid: 'add', name: 'Add to cart', text: 'Add to cart', vis: 1, sel: '[data-testid="add"]', loc: { testid: 'add' } };

test('create -> record -> say -> stop -> export, as the recorder and studio do it', async () => {
  const t = Date.now();
  const created = await S.json('/api/sessions', { method: 'POST', body: { mode: 'demo', t } });
  assert.equal(created.status, 201);
  const id = created.body.id;
  assert.match(created.body.token, /^[0-9a-f]{24}$/);

  // The recorder asks whether a recording is on. CORS is open for the snippet mode.
  const state = await S.json('/__expect__/state');
  assert.equal(state.body.recording, true);
  assert.equal(state.body.session, id);
  assert.equal(state.headers.get('access-control-allow-origin'), '*');

  // It posts events as text/plain (no CORS preflight).
  const events = [
    { k: 'page', t: t + 10, page: 'p', url: `${S.url}/shop/`, title: 'Tapri', vw: 1280, vh: 800, ua: 'test' },
    { k: 'snap', t: t + 20, page: 'p', full: 1, els: [badge('0'), addBtn], gone: [], url: `${S.url}/shop/`, title: 'Tapri' },
    { k: 'action', t: t + 1000, page: 'p', id: 'a1', type: 'click', el: addBtn },
    { k: 'snap', t: t + 1100, page: 'p', full: 0, els: [badge('1')], gone: [], url: `${S.url}/shop/`, title: 'Tapri' },
    { k: 'settle', t: t + 1200, page: 'p', action: 'a1', dur: 200 }
  ];
  const posted = await fetch(`${S.url}/__expect__/events`, { method: 'POST', headers: { 'content-type': 'text/plain' }, body: JSON.stringify({ session: id, page: 'p', seq: 1, sentAt: Date.now(), events }) });
  assert.equal(posted.status, 204);

  const said = await S.json('/__expect__/utter', { method: 'POST', body: { session: id, text: 'I expect the cart count to be two', t1: t + 2000, sentAt: Date.now(), source: 'dictation' } });
  assert.equal(said.status, 200);
  assert.ok(said.body.id);

  const stopped = await S.json(`/api/sessions/${id}/stop`, { method: 'POST', body: { t: t + 6000 } });
  const a = stopped.body.analysis;
  assert.equal(stopped.body.recording, false);
  assert.equal(a.title, '"Cart count" badge shows 1 instead of 2');
  assert.equal(a.items[0].utterance.source, 'dictation');
  assert.equal(a.items[0].checks[0].status, 'mismatch');
  assert.ok(a.items[0].checks[0].suspects.length > 0, 'suspect code from the X-ray is attached');
  assert.equal(a.items[0].checks[0].verdict.assertion, undefined, 'exporter-only detail is not sent to the studio');

  const verdict = await S.json(`/__expect__/verdict?session=${id}&u=${said.body.id}`);
  assert.deepEqual(verdict.body.checks.map((c) => c.status), ['mismatch']);
  assert.equal(verdict.body.checks[0].sel, '[data-testid="cart-count"]');

  const md = await S.json(`/api/sessions/${id}/report.md`);
  assert.match(md.headers.get('content-type'), /text\/markdown/);
  assert.match(md.body, /^# "Cart count" badge shows 1 instead of 2/);
  assert.match(md.body, /\*\*Suspect code:\*\* `public\/js\/cart-count\.js:2`/);
  assert.match(md.body, /## Failing test/);
  const spec = await S.json(`/api/sessions/${id}/test.spec.ts`);
  assert.match(spec.body, /await page\.getByTestId\('add'\)\.click\(\);/);
  assert.match(spec.body, /await soft\(page\.getByTestId\('cart-count'\), 'Said: "I expect the cart count to be two"'\)\.toHaveText\(/);
  const raw = await S.json(`/api/sessions/${id}/session.json`);
  assert.equal(raw.body.token, undefined, 'the session token is never exported');
  assert.equal(raw.body.events.length, 5);

  // Editing what was heard re-judges it; deleting removes it.
  const uid = said.body.id;
  const edited = await S.json(`/api/sessions/${id}/utterances/${uid}`, { method: 'PATCH', body: { text: 'the cart count should be one' } });
  assert.deepEqual(edited.body.checks.map((c) => c.status), ['match']);
  assert.equal((await S.json(`/api/sessions/${id}/utterances/${uid}`, { method: 'DELETE' })).status, 200);
  assert.equal((await S.json(`/api/sessions/${id}`)).body.analysis.items.length, 0);

  const list = (await S.json('/api/sessions')).body.sessions;
  assert.ok(list.some((s) => s.id === id && !s.recording));
  assert.equal((await S.json('/__expect__/state')).body.recording, false);
  assert.equal((await S.json(`/api/sessions/${id}`, { method: 'DELETE' })).status, 200);
  assert.equal((await S.json(`/api/sessions/${id}`)).status, 404);
});

test('bad input is answered with a clear error, not a crash', async () => {
  assert.equal((await S.json('/api/sessions/nope')).status, 404);
  assert.equal((await S.json('/api/sessions/nope/stop', { method: 'POST', body: {} })).status, 404);
  assert.equal((await S.json('/__expect__/utter', { method: 'POST', body: { session: 'nope', text: 'x' } })).status, 400);
  const notJson = await fetch(`${S.url}/api/sessions`, { method: 'POST', body: '{broken' });
  assert.equal(notJson.status, 400);
  const badUrl = await S.json('/api/sessions', { method: 'POST', body: { mode: 'proxy', url: 'ftp://example.com' } });
  assert.equal(badUrl.status, 400);
  assert.match(badUrl.body.error, /Only http and https/);
  const self = await S.json('/api/sessions', { method: 'POST', body: { mode: 'proxy', url: `http://localhost:${S.config.port}` } });
  assert.match(self.body.error, /That is EXPECT itself/);
  assert.equal((await S.json('/api/nothing')).status, 404);
  assert.equal((await S.json('/api/xray', { method: 'POST', body: { source: '/no/such/folder' } })).status, 400);
});

test('recordings survive a restart', async () => {
  const dir = tmp();
  const a = new Hub({ dataDir: dir });
  const s = a.create({ target: { mode: 'demo' }, t: 1000 });
  a.addEvents(s.id, { events: [{ k: 'page', t: 1010, url: 'http://x/', title: 'X' }] });
  a.addUtterance(s.id, { text: 'no console errors', t1: 2000 });
  a.stop(s.id, 3000);
  a.close();

  const b = new Hub({ dataDir: dir });
  const again = b.get(s.id);
  assert.equal(again.events.length, 1);
  assert.equal(again.utterances[0].text, 'no console errors');
  assert.equal(b.analysis(s.id).items[0].checks[0].status, 'match');
  assert.equal(b.active, null);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a data folder that cannot be written does not stop recording', () => {
  const file = path.join(tmp(), 'not-a-directory');
  fs.writeFileSync(file, 'x');
  const logs = [];
  const hub = new Hub({ dataDir: file, log: (m) => logs.push(m) });
  const s = hub.create({ target: { mode: 'demo' } });
  assert.equal(hub.addEvents(s.id, { events: [{ k: 'page', t: Date.now(), url: 'http://x/' }] }), true);
  hub.stop(s.id);
  assert.equal(hub.get(s.id).events.length, 1);
  assert.match(logs.join(' '), /will not be saved to disk/);
});

test('events that arrive just after stop are kept; a stopped recording is otherwise closed', async () => {
  const hub = new Hub({});
  const s = hub.create({ target: { mode: 'demo' }, t: Date.now() });
  hub.stop(s.id);
  assert.equal(hub.addEvents(s.id, { events: [{ k: 'action', t: Date.now(), id: 'a1', type: 'fill', el: {} }] }), true, 'within the grace period');
  hub.get(s.id).stoppedWall = Date.now() - 60000;
  assert.equal(hub.addEvents(s.id, { events: [{ k: 'action', t: Date.now(), id: 'a2', type: 'click', el: {} }] }), false);
  assert.equal(hub.get(s.id).events.length, 1);
});

// ---------------------------------------------------------------------------
// the demo shop
// ---------------------------------------------------------------------------

test('the demo shop: injected under /shop/, untouched on its own port, two builds', async () => {
  const mounted = await S.json('/shop/');
  assert.match(mounted.body, /<head><script src="\/__expect__\/recorder\.js" data-expect-recorder><\/script>/);
  assert.match(mounted.body, /<base href="\/shop\/">/);
  assert.equal((await fetch(`${S.url}/shop`, { redirect: 'manual' })).headers.get('location'), '/shop/');
  assert.match((await S.json('/shop/checkout')).body, /Tapri/, 'client-side routes get the app shell');

  const own = await (await fetch(`http://127.0.0.1:${S.config.shopPort}/`)).text();
  assert.doesNotMatch(own, /__expect__/);
  assert.match(own, /<base href="\/">/);

  const buggy = await (await fetch(`${S.url}/shop/assets/js/cart-count.js`)).text();
  assert.match(buggy, /return cart\.lines\.length;/);
  const fixed = await (await fetch(`${S.url}/shop/assets/js/cart-count.js`, { headers: { cookie: 'tapri_build=fixed' } })).text();
  assert.match(fixed, /reduce\(\(sum, line\) => sum \+ line\.qty, 0\)/);
  const sw = await fetch(`${S.url}/shop/api/build`, { method: 'POST', body: JSON.stringify({ build: 'fixed' }) });
  assert.match(sw.headers.get('set-cookie'), /tapri_build=fixed/);
});

test('the demo shop API validates orders', async () => {
  const order = (body) => S.json('/shop/api/orders', { method: 'POST', body });
  const customer = { name: 'Asha Rao', email: 'asha@example.com', address: '12 Lake View Road', pincode: '560001' };
  const items = [{ id: 'masala-chai', qty: 2 }];
  assert.equal((await order({ items: [], customer })).status, 400);
  const missing = await order({ items, customer: {} });
  assert.equal(missing.status, 400);
  assert.deepEqual(Object.keys(missing.body.fields).sort(), ['address', 'email', 'name', 'pincode']);
  const far = await order({ items, customer: { ...customer, pincode: '110001' } });
  assert.equal(far.status, 422);
  assert.match(far.body.error, /do not deliver to 110001/);
  const ok = await order({ items, customer, coupon: 'chai10' });
  assert.equal(ok.status, 201);
  assert.deepEqual([ok.body.order.subtotal, ok.body.order.discount, ok.body.order.total], [300, 30, 270]);
  assert.equal((await S.json(`/shop/api/orders/${ok.body.order.id}`)).body.order.total, 270);
  assert.equal((await S.json('/shop/api/coupons/NOPE')).status, 404);
});

// ---------------------------------------------------------------------------
// the proxy
// ---------------------------------------------------------------------------

test('recorder injection: first script in <head>, once, whatever the document looks like', () => {
  const tag = '<script src="/__expect__/recorder.js" data-expect-recorder></script>';
  assert.equal(injectRecorder('<html><head><title>x</title></head></html>'), `<html><head>${tag}<title>x</title></head></html>`);
  assert.equal(injectRecorder('<HTML lang="en"><HEAD data-x="1"><script src="a.js"></script></HEAD>'), `<HTML lang="en"><HEAD data-x="1">${tag}<script src="a.js"></script></HEAD>`);
  assert.equal(injectRecorder('<!doctype html><body>no head</body>'), `<!doctype html>${tag}<body>no head</body>`);
  assert.equal(injectRecorder('<p>fragment</p>'), `${tag}<p>fragment</p>`);
  const once = injectRecorder('<head></head>');
  assert.equal(injectRecorder(once), once);
});

test('the proxy makes a locked-down app recordable and keeps it on the proxy origin', async () => {
  const seen = [];
  const upstream = await serve((req, res) => {
    seen.push({ url: req.url, host: req.headers.host, origin: req.headers.origin, referer: req.headers.referer });
    if (req.url === '/') {
      const body = zlib.gzipSync('<!doctype html><html><head><meta charset="utf-8"><title>Locked</title></head><body>Grüße €</body></html>');
      res.writeHead(200, {
        'content-type': 'text/html; charset=utf-8', 'content-encoding': 'gzip', 'content-length': body.length,
        'content-security-policy': "default-src 'self'; frame-ancestors 'none'", 'x-frame-options': 'DENY',
        'strict-transport-security': 'max-age=1', etag: '"abc"',
        'set-cookie': ['sid=1; Path=/; Secure; HttpOnly; SameSite=None; Domain=example.com', 'theme=dark; Path=/']
      });
      res.end(body);
    } else if (req.url === '/old') {
      res.writeHead(302, { location: `http://${req.headers.host}/new?x=1` });
      res.end();
    } else if (req.url === '/data.json') {
      res.writeHead(200, { 'content-type': 'application/json', 'content-security-policy': "default-src 'none'" });
      res.end('{"ok":true}');
    } else if (req.url === '/echo' && req.method === 'POST') {
      let b = '';
      req.on('data', (c) => { b += c; });
      req.on('end', () => { res.writeHead(201, { 'content-type': 'text/plain' }); res.end(`got:${b}`); });
    } else { res.writeHead(404, { 'content-type': 'text/html' }); res.end('<h1>missing</h1>'); }
  });

  const created = await S.json('/api/sessions', { method: 'POST', body: { mode: 'proxy', url: `${upstream.url}/` } });
  assert.equal(created.status, 201);
  const id = created.body.id;

  // Reached two ways: its own port, and app.localhost on the studio port.
  const ways = [
    { base: `http://127.0.0.1:${S.config.proxyPort}`, headers: {} },
    { base: S.url, headers: { host: `app.localhost:${S.config.port}` } }
  ];
  for (const way of ways) {
    const get = (p, init = {}) => new Promise((resolve, reject) => {
      const u = new URL(way.base + p);
      const req = http.request({ host: u.hostname, port: u.port, path: u.pathname + u.search, method: init.method || 'GET', headers: { ...way.headers, ...(init.headers || {}) } }, (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }));
      });
      req.on('error', reject);
      req.end(init.body);
    });
    const proxyHost = way.headers.host || `127.0.0.1:${S.config.proxyPort}`;

    const page = await get('/', { headers: { accept: 'text/html', 'if-none-match': '"abc"' } });
    assert.equal(page.status, 200);
    assert.match(page.body, /<head><script src="\/__expect__\/recorder\.js" data-expect-recorder><\/script><meta charset="utf-8">/);
    assert.match(page.body, /Grüße €/, 'the document\'s own bytes are untouched');
    for (const h of ['content-security-policy', 'x-frame-options', 'strict-transport-security', 'content-encoding', 'etag']) assert.equal(page.headers[h], undefined, `${h} is removed`);
    assert.equal(Number(page.headers['content-length']), Buffer.byteLength(page.body));
    assert.deepEqual(page.headers['set-cookie'], ['sid=1; Path=/; HttpOnly; SameSite=Lax', 'theme=dark; Path=/']);

    const redirect = await get('/old');
    assert.equal(redirect.status, 302);
    assert.equal(redirect.headers.location, `http://${proxyHost}/new?x=1`, 'redirects stay on the proxy');

    const data = await get('/data.json');
    assert.equal(data.body, '{"ok":true}');
    assert.equal(data.headers['content-security-policy'], undefined);

    const echo = await get('/echo', { method: 'POST', body: 'hello', headers: { origin: `http://${proxyHost}`, referer: `http://${proxyHost}/form`, 'content-type': 'text/plain' } });
    assert.equal(echo.status, 201);
    assert.equal(echo.body, 'got:hello');
    const last = seen[seen.length - 1];
    assert.equal(last.host, `127.0.0.1:${upstream.port}`);
    assert.equal(last.origin, upstream.url, 'the app sees its own origin');
    assert.equal(last.referer, `${upstream.url}/form`);

    assert.equal((await get('/nope')).status, 404);
    const rec = await get('/__expect__/state');
    assert.equal(JSON.parse(rec.body).session, id, 'recorder endpoints are served on the proxy origin too');

    // The studio is served on the app's origin as well, entirely under /__expect__/ ...
    const studio = await get('/__expect__/studio/');
    assert.match(studio.body, /<title>EXPECT - Said ≠ Seen<\/title>/);
    assert.equal((await get('/__expect__/studio/js/main.js')).status, 200);
    assert.equal((await get('/__expect__/engine/parse.js')).status, 200);
    assert.equal(JSON.parse((await get('/__expect__/api/status')).body).version, '0.1.0');
    assert.equal(JSON.parse((await get(`/__expect__/api/sessions/${id}`)).body).id, id);
    // ... so every other path, including the app's own /api, still goes to the app.
    const before = seen.length;
    assert.equal((await get('/api/status')).status, 404);
    assert.equal(seen[seen.length - 1].url, '/api/status');
    assert.equal(seen.length, before + 1);
  }

  await upstream.close();
  // The app went away: a readable page, not a hung request.
  const down = await fetch(`http://127.0.0.1:${S.config.proxyPort}/`);
  assert.equal(down.status, 502);
  assert.match(await down.text(), /EXPECT cannot reach http:\/\/127\.0\.0\.1:\d+/);
  await S.json(`/api/sessions/${id}`, { method: 'DELETE' });
});

test('an address that redirects to another origin is followed, so the page stays in the proxy', async () => {
  // Like example.com -> www.example.com: the bare address only redirects.
  const real = await serve((req, res) => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end('<!doctype html><html><head><title>The real site</title></head><body><h1>Home</h1></body></html>');
  });
  const bare = await serve((req, res) => { res.writeHead(301, { location: `${real.url}${req.url}` }); res.end(); });

  const created = await S.json('/api/sessions', { method: 'POST', body: { mode: 'proxy', url: `${bare.url}/` } });
  assert.equal(created.status, 201);
  assert.equal(created.body.target.origin, real.url, 'the recording is of the site the address leads to');
  const page = await fetch(`http://127.0.0.1:${S.config.proxyPort}/`, { redirect: 'manual' });
  assert.equal(page.status, 200, 'no redirect leaves the proxy');
  const html = await page.text();
  assert.match(html, /<title>The real site<\/title>/);
  assert.match(html, /data-expect-recorder/);
  await S.json(`/api/sessions/${created.body.id}`, { method: 'DELETE' });

  // An address that cannot be reached is kept as typed (the proxy then explains what is wrong).
  await bare.close();
  await real.close();
  const typed = resolveTarget(`${bare.url}/`, S.config);
  assert.deepEqual(await followToFinalOrigin(typed), typed);
  // A redirect within the same origin changes nothing here; the proxy handles those itself.
  const same = { url: 'http://a.test/', origin: 'http://a.test', upstream: 'http://a.test', path: '/', host: 'a.test' };
  assert.deepEqual(await followToFinalOrigin(same, async () => ({ url: 'http://a.test/login', body: null })), same);
  const moved = await followToFinalOrigin(same, async () => ({ url: 'https://www.a.test/', body: null }));
  assert.deepEqual(moved, { url: 'https://www.a.test/', origin: 'https://www.a.test', upstream: 'https://www.a.test', path: '/', host: 'www.a.test' });
});

test('WebSockets are tunnelled through the proxy', { skip: typeof WebSocket === 'undefined' }, async () => {
  const upstream = await serve((req, res) => { res.writeHead(200); res.end('ok'); });
  let seenOrigin = null;
  upstream.server.on('upgrade', (req, socket) => {
    seenOrigin = req.headers.origin;
    const accept = crypto.createHash('sha1').update(req.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    socket.on('data', (buf) => {
      if ((buf[0] & 0x0f) === 8) { socket.end(); return; }       // close frame
      // One small masked text frame from the client; echo it back unmasked, upper-cased.
      const len = buf[1] & 0x7f;
      const mask = buf.subarray(2, 6);
      const payload = Buffer.from(buf.subarray(6, 6 + len).map((b, i) => b ^ mask[i % 4]));
      const out = Buffer.from(payload.toString().toUpperCase());
      socket.write(Buffer.concat([Buffer.from([0x81, out.length]), out]));
    });
  });
  const created = await S.json('/api/sessions', { method: 'POST', body: { mode: 'proxy', url: upstream.url } });
  const reply = await new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${S.config.proxyPort}/socket`);
    ws.onopen = () => ws.send('hot reload');
    ws.onmessage = (e) => { resolve(e.data); ws.close(); };
    ws.onerror = () => reject(new Error('websocket failed'));
    setTimeout(() => reject(new Error('websocket timed out')), 5000);
  });
  assert.equal(reply, 'HOT RELOAD');
  assert.equal(seenOrigin, undefined, 'no browser origin to rewrite in this client');
  await S.json(`/api/sessions/${created.body.id}`, { method: 'DELETE' });
  await upstream.close();
});

test('proxy targets: what was typed, and what "localhost" means inside a container', () => {
  const config = { port: 3000, proxyPort: 3001, shopPort: 4000, inDocker: false };
  assert.deepEqual(resolveTarget('localhost:5173/app?x=1', config), { url: 'http://localhost:5173/app?x=1', origin: 'http://localhost:5173', upstream: 'http://localhost:5173', path: '/app?x=1', host: 'localhost:5173' });
  assert.equal(resolveTarget('https://staging.example.com', config).upstream, 'https://staging.example.com');
  const docker = { ...config, inDocker: true };
  assert.equal(resolveTarget('http://localhost:5173', docker).upstream, 'http://host.docker.internal:5173', 'an app on the host');
  assert.equal(resolveTarget('http://127.0.0.1:8080', docker).upstream, 'http://host.docker.internal:8080');
  assert.equal(resolveTarget('http://localhost:4000', docker).upstream, 'http://localhost:4000', 'the bundled shop stays inside');
  assert.equal(resolveTarget('http://localhost:5173', docker).origin, 'http://localhost:5173', 'what the user sees is what they typed');
  assert.throws(() => resolveTarget('http://localhost:3000', config), /EXPECT itself/);
  assert.throws(() => resolveTarget('', config), /Enter the URL/);
  assert.throws(() => resolveTarget('http://', config), /not a valid URL/);
  assert.throws(() => resolveTarget('file:///etc/passwd', config), /Only http and https/);
});

// ---------------------------------------------------------------------------
// optional integrations, against mock upstreams
// ---------------------------------------------------------------------------

test('Wispr Flow API: the request carries the audio and the app\'s vocabulary as context', async () => {
  let got = null;
  const mock = await serve((req, res) => {
    let b = '';
    req.on('data', (c) => { b += c; });
    req.on('end', () => {
      got = { auth: req.headers.authorization, type: req.headers['content-type'], body: JSON.parse(b) };
      if (got.auth !== 'Bearer good-key') { res.writeHead(401, { 'content-type': 'application/json' }); res.end('{"detail":"bad key"}'); return; }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ id: 'abc', text: ' The cart count should be two. ', detected_language: 'en', total_time: 412 }));
    });
  });
  const audio = Buffer.alloc(200, 1).toString('base64');
  const out = await transcribe({ wisprApiUrl: mock.url, wisprApiKey: 'good-key' }, { audio, language: 'en-IN', dictionary: ['cart', 'checkout', 'Tapri'], contentText: 'Your cart Total ₹300' });
  assert.deepEqual(out, { text: 'The cart count should be two.', language: 'en', ms: 412, engine: 'wispr-api' });
  assert.equal(got.auth, 'Bearer good-key');
  assert.equal(got.body.audio, audio);
  assert.deepEqual(got.body.language, ['en']);
  assert.deepEqual(got.body.context, { app: { name: 'EXPECT', type: 'other' }, dictionary_context: ['cart', 'checkout', 'Tapri'], content_text: 'Your cart Total ₹300' });

  await assert.rejects(transcribe({ wisprApiUrl: mock.url, wisprApiKey: 'bad' }, { audio }), /refused the request \(the key was rejected\)/);
  await assert.rejects(transcribe({ wisprApiUrl: mock.url, wisprApiKey: 'good-key' }, { audio: '' }), /No audio was sent/);
  await mock.close();
  await assert.rejects(transcribe({ wisprApiUrl: mock.url, wisprApiKey: 'good-key' }, { audio }), /Could not reach the Wispr Flow API/);
});

test('LLM assist only rewrites; what it returns must pass the same parser', async () => {
  let reply = 'the cart count should be 2';
  let asked = null;
  const mock = await serve((req, res) => {
    let b = '';
    req.on('data', (c) => { b += c; });
    req.on('end', () => {
      asked = { path: req.url, auth: req.headers.authorization, body: JSON.parse(b) };
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { content: reply } }] }));
    });
  });
  const config = { llmApiKey: 'k', llmBaseUrl: mock.url, llmModel: 'test-model' };
  assert.equal(await rewriteExpectation(config, 'two things ought to be sitting in my basket by now methinks', { vocabulary: ['cart'] }), 'the cart count should be 2');
  assert.equal(asked.path, '/chat/completions');
  assert.equal(asked.auth, 'Bearer k');
  assert.equal(asked.body.temperature, 0);
  assert.match(asked.body.messages[0].content, /Names used in this app: cart/);

  reply = 'NONE';
  assert.equal(await rewriteExpectation(config, 'what a lovely day'), null);
  reply = 'The app is definitely broken and here is a long explanation of why.';
  assert.equal(await rewriteExpectation(config, 'x'), null, 'output the parser cannot read is discarded');
  reply = '- the total should be 300\n- I am not sure about the rest';
  assert.equal(await rewriteExpectation(config, 'x'), 'the total should be 300');
  assert.equal(await rewriteExpectation({ ...config, llmApiKey: '' }, 'x'), null, 'no key, no call');
  await mock.close();
  assert.equal(await rewriteExpectation(config, 'x'), null, 'an unreachable model is not an error');
});

test('with an LLM key, a sentence the parser cannot read is rewritten and marked as such', async () => {
  const mock = await serve((req, res) => {
    req.resume();
    req.on('end', () => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ choices: [{ message: { content: 'the cart count should be 2' } }] })); });
  });
  const B = await boot({ LLM_API_KEY: 'k', LLM_BASE_URL: mock.url });
  try {
    assert.equal((await B.json('/api/status')).body.llm.status, 'ready');
    const id = (await B.json('/api/sessions', { method: 'POST', body: { mode: 'demo' } })).body.id;
    await B.json(`/api/sessions/${id}/utterances`, { method: 'POST', body: { text: 'why is the cart showing one' } });
    let item;
    for (let i = 0; i < 40 && !(item && item.utterance.edited); i++) {
      await new Promise((r) => setTimeout(r, 50));
      item = (await B.json(`/api/sessions/${id}`)).body.analysis.items[0];
    }
    assert.equal(item.utterance.text, 'the cart count should be 2');
    assert.equal(item.utterance.raw, 'why is the cart showing one', 'what was actually said is kept');
    assert.equal(item.checks[0].expectation.kind, 'text');
  } finally {
    await B.stop();
    await mock.close();
  }
});
