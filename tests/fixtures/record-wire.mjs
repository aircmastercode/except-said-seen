// Records the fixture backend through EXPECT's real gateway and relay, and saves each recording
// with its named checkpoints to tests/fixtures/recordings/. No browser is involved.
//
//   node tests/fixtures/record-wire.mjs        (takes about half a minute)
//
// "api" is a REST API on its own. "bot" is the same backend calling out to a chat service and
// a payment provider through the relay, and answering chat events after it has replied.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig } from '../../server/config.js';
import { createExpect } from '../../server/app.js';
import { startLedgerApi } from './service/ledger-api.js';
import { startThirdParties } from './service/third-parties.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const MARK = '@@';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const TOKEN = 'tok_live_9f8e7d6c5b4a';

/** Each flow gets (send, mark) and exercises the service the way a tester would. */
export const WIRE_FLOWS = {
  api: async (send, mark) => {
    await send('GET', '/api/health'); await mark('health');
    await send('GET', '/api/users'); await mark('users');
    await send('GET', '/api/users?role=editor'); await mark('users-editors');
    await send('GET', '/api/users/1'); await mark('user-1');
    await send('GET', '/api/users/2'); await mark('user-2');
    await send('GET', '/api/users/3'); await mark('user-3');
    await send('GET', '/api/users/99'); await mark('user-missing');
    await send('POST', '/api/users', { name: '', email: 'nope' }); await mark('create-invalid');
    await send('POST', '/api/users', { name: 'Asha', email: 'asha@ledger.test' }); await mark('create-duplicate');
    await send('POST', '/api/users', { name: 'Farhan Ali', email: 'farhan@ledger.test', role: 'editor' }); await mark('created');
    await send('GET', '/api/users'); await mark('users-after');
    await send('GET', '/api/users?limit=10'); await mark('users-all');
    await send('PATCH', '/api/users/2', { role: 'admin' }); await mark('patched');
    await send('DELETE', '/api/users/3'); await mark('deleted');
    await send('POST', '/api/login', { email: 'asha@ledger.test', password: 'wrong' }); await mark('login-bad');
    await send('POST', '/api/login', { email: 'asha@ledger.test', password: 'chai1234' }); await mark('login-ok');
    await send('GET', '/api/me'); await mark('me-anon');
    await send('GET', '/api/me', undefined, { authorization: `Bearer ${TOKEN}` }); await mark('me');
    await send('GET', '/api/orders'); await mark('orders');
    await send('GET', '/api/orders/1041'); await mark('order-1041');
    await send('GET', '/api/stats'); await mark('stats');
    await send('GET', '/api/stats'); await mark('stats-again');
    await send('GET', '/api/slow'); await mark('slow');
    await send('GET', '/api/crash'); await mark('crash');
    await send('POST', '/graphql', { query: '{ viewer { name plan } }' }); await mark('graphql-ok');
    await send('POST', '/graphql', { query: '{ foo }' }); await mark('graphql-bad');
    await send('GET', '/api/nope'); await mark('not-found');
  },

  bot: async (send, mark) => {
    await send('POST', '/api/orders', { customer: 'Asha Rao', items: [{ sku: 'chai', qty: 2 }] }); await mark('order-placed');
    await send('POST', '/api/orders', { customer: 'Dev Patel', items: [{ sku: 'coffee', qty: 1 }, { sku: 'samosa', qty: 2 }], notify: '#kitchen' }); await mark('order-bad-channel');
    await send('POST', '/api/orders', { items: [] }); await mark('order-empty');
    await send('POST', '/api/orders', { items: [{ sku: 'pizza' }] }); await mark('order-unknown');
    await send('POST', '/slack/events', { type: 'event_callback', event: { type: 'app_mention', channel: 'C024BE91L', ts: '1733300100.000200', text: '<@U1> status of 1041' } }); await mark('mention');
    await send('POST', '/slack/events', { type: 'event_callback', event: { type: 'app_mention', channel: 'C024BE91L', ts: '1733300200.000300', text: '<@U1> status of 9999' } }); await mark('mention-unknown');
    await send('POST', '/slack/events', { type: 'event_callback', event: { type: 'app_mention', channel: 'C404', ts: '1733300300.000400', text: '<@U1> status of 1040' } }); await mark('mention-bad-channel');
    await send('POST', '/slack/commands', 'command=%2Forder-status&text=1040&user_name=asha&token=verif123', { 'content-type': 'application/x-www-form-urlencoded' }); await mark('command');
    await send('POST', '/slack/commands', 'command=%2Forder-status&text=7777&user_name=asha&token=verif123', { 'content-type': 'application/x-www-form-urlencoded' }); await mark('command-unknown');
    await send('POST', '/slack/events', { type: 'url_verification', challenge: 'abc123' }); await mark('verification');
  }
};

/** A running EXPECT with its own data folder, on ports the OS picks. */
export async function startExpectServer(env = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'expect-wire-'));
  const config = loadConfig({ PORT: '0', PROXY_PORT: '0', SHOP_PORT: '0', DATA_DIR: dataDir, EXPECT_QUIET: '1', ...env });
  config.enableProxy = true;
  const app = await createExpect(config).start();
  const url = `http://127.0.0.1:${config.port}`;
  const api = async (p, init) => {
    const res = await fetch(url + p, init && init.body && typeof init.body !== 'string' ? { ...init, headers: { 'content-type': 'application/json', ...(init.headers || {}) }, body: JSON.stringify(init.body) } : init);
    const type = res.headers.get('content-type') || '';
    return type.includes('json') ? res.json() : res.text();
  };
  return { app, config, url, api, async stop() { await app.stop(); fs.rmSync(dataDir, { recursive: true, force: true }); } };
}

/**
 * Record every wire flow (or the named ones) and return { name: recording }.
 * @param {{ only?: string[], log?: (line: string) => void }} opts
 */
export async function recordWire({ only, log = () => {} } = {}) {
  const expect = await startExpectServer();
  const third = await startThirdParties();
  const out = {};
  try {
    for (const [name, flow] of Object.entries(WIRE_FLOWS)) {
      if (only && !only.includes(name)) continue;
      // The backend is started the way its owner would: outbound base URLs point at EXPECT's
      // relay, which forwards to the real thing (here, the stand-ins) and writes down both sides.
      const relay = `${expect.url}/__expect__/relay`;
      const service = await startLedgerApi({
        chatUrl: `${relay}/~slack/http/${third.host}/api`,
        paymentsUrl: `${relay}/~stripe/http/${third.host}`,
        log: (line) => { fetch(`${expect.url}/__expect__/log`, { method: 'POST', body: `${line}\n` }).catch(() => {}); }
      });
      const session = await expect.api('/api/sessions', { method: 'POST', body: { mode: 'service', url: service.url } });
      const marks = {};
      const send = async (method, p, body, headers = {}) => {
        const init = { method, headers: { ...headers } };
        if (body !== undefined) {
          init.body = typeof body === 'string' ? body : JSON.stringify(body);
          if (!init.headers['content-type']) init.headers['content-type'] = 'application/json';
        }
        const res = await fetch(`${expect.url}/__expect__/in${p}`, init);
        await res.arrayBuffer();
        return res;
      };
      const mark = async (label) => {
        await sleep(620);                                   // the response has settled, and what it set off has finished
        await expect.api(`/api/sessions/${session.id}/utterances`, { method: 'POST', body: { text: MARK + label } });
        await sleep(160);
      };
      await flow(send, mark);
      await sleep(300);
      await expect.api(`/api/sessions/${session.id}/stop`, { method: 'POST', body: {} });
      const raw = await expect.api(`/api/sessions/${session.id}/session.json`);
      for (const u of raw.utterances) if (String(u.text).startsWith(MARK)) marks[u.text.slice(MARK.length)] = { t: u.t1 };
      // Ports differ on every run; the recording should not.
      const scrub = (s) => s.replace(/"port":\d+/g, "\"port\":3001").split(third.host).join('127.0.0.1:9100').split(new URL(service.url).host).join('127.0.0.1:8080').split(new URL(expect.url).host).join('127.0.0.1:3000');
      const events = JSON.parse(scrub(JSON.stringify(raw.events)));
      out[name] = { app: name, target: JSON.parse(scrub(JSON.stringify(raw.target))), startedAt: raw.startedAt, stoppedAt: raw.stoppedAt, events, marks };
      log(`${name}: ${raw.events.length} events, ${Object.keys(marks).length} marks`);
      await service.close();
    }
  } finally {
    await third.close();
    await expect.stop();
  }
  return out;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const only = process.argv.slice(2).filter((a) => !a.startsWith('-'));
  const dir = path.join(HERE, 'recordings');
  fs.mkdirSync(dir, { recursive: true });
  const recordings = await recordWire({ only: only.length ? only : undefined, log: (l) => console.log(l) });
  for (const [name, rec] of Object.entries(recordings)) {
    const file = path.join(dir, `${name}.json`);
    fs.writeFileSync(file, JSON.stringify(rec));
    console.log(`saved ${path.relative(process.cwd(), file)} (${(fs.statSync(file).size / 1024).toFixed(0)} KB)`);
  }
}
