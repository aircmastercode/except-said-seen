// A fixture backend for testing EXPECT against services it was not written for: a REST API
// with lists, nested objects, validation, auth and errors; a chat bot that answers events
// after it has replied; and calls out to a chat service and a payment provider.
//
// It knows nothing about EXPECT. Where it sends its outbound calls is ordinary configuration
// (CHAT_API_URL, PAYMENTS_API_URL), as it would be in any backend.

import http from 'node:http';

const json = (res, status, body, headers = {}) => {
  const text = body === undefined ? '' : JSON.stringify(body);
  res.writeHead(status, { ...(text ? { 'content-type': 'application/json; charset=utf-8' } : {}), 'x-request-id': `req-${++json.n}`, ...headers });
  res.end(text);
};
json.n = 0;

function readBody(req) {
  return new Promise((resolve) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => resolve(raw));
  });
}

async function readInput(req) {
  const raw = await readBody(req);
  const type = String(req.headers['content-type'] || '');
  if (/x-www-form-urlencoded/.test(type)) return Object.fromEntries(new URLSearchParams(raw));
  try { return JSON.parse(raw || '{}'); } catch { return null; }
}

const USERS = () => [
  { id: 1, name: 'Asha Rao', email: 'asha@ledger.test', role: 'admin', active: true, address: { city: 'Bengaluru', pin: '560001' }, tags: ['founder', 'billing'], lastLogin: '2026-12-01T09:30:00Z', loginCount: 42 },
  { id: 2, name: 'Bilal Khan', email: 'bilal@ledger.test', role: 'editor', active: true, address: { city: 'Mumbai', pin: '400001' }, tags: ['support'], lastLogin: null, loginCount: 0 },
  { id: 3, name: 'Chitra Iyer', email: 'chitra@ledger.test', role: 'viewer', active: false, address: { city: 'Chennai', pin: '600001' }, tags: [], lastLogin: '2026-11-20T18:05:00Z', loginCount: 7 },
  { id: 4, name: 'Dev Patel', email: 'dev@ledger.test', role: 'editor', active: true, address: { city: 'Ahmedabad', pin: '380001' }, tags: ['beta'], lastLogin: '2026-12-02T11:00:00Z', loginCount: 19 },
  { id: 5, name: 'Esha Gupta', email: 'esha@ledger.test', role: 'viewer', active: true, address: { city: 'Delhi', pin: '110001' }, tags: ['beta', 'newsletter'], lastLogin: '2026-12-03T08:45:00Z', loginCount: 3 }
];

const MENU = { chai: { name: 'Masala Chai', price: 150 }, samosa: { name: 'Samosa', price: 90 }, coffee: { name: 'Filter Coffee', price: 120 } };

/**
 * @param {{ chatUrl?: string, paymentsUrl?: string, log?: (line: string) => void, port?: number }} options
 */
export function startLedgerApi({ chatUrl = process.env.CHAT_API_URL || '', paymentsUrl = process.env.PAYMENTS_API_URL || '', log = () => {}, port = 0 } = {}) {
  const users = USERS();
  const orders = [
    { id: 1040, customer: 'Asha Rao', status: 'delivered', total: 300, items: [{ sku: 'chai', name: 'Masala Chai', qty: 2, price: 150 }] },
    { id: 1041, customer: 'Dev Patel', status: 'preparing', total: 210, items: [{ sku: 'coffee', name: 'Filter Coffee', qty: 1, price: 120 }, { sku: 'samosa', name: 'Samosa', qty: 1, price: 90 }] }
  ];
  let nextUser = 6;
  let nextOrder = 1042;
  let hits = 0;

  const post = async (base, path, body, { form = false, token = '' } = {}) => {
    if (!base) return null;
    try {
      const res = await fetch(base.replace(/\/+$/, '') + path, {
        method: 'POST',
        headers: { 'content-type': form ? 'application/x-www-form-urlencoded' : 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
        body: form ? new URLSearchParams(body).toString() : JSON.stringify(body)
      });
      return await res.json().catch(() => null);
    } catch (err) {
      log(`ERROR outbound call to ${path} failed: ${err.message}`);
      return null;
    }
  };

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://ledger.local');
    const p = url.pathname;
    const m = req.method;
    let r;

    if (p === '/api/health' && m === 'GET') { res.writeHead(200, { 'content-type': 'text/plain' }); res.end('ok'); return; }

    if (p === '/api/users' && m === 'GET') {
      let list = users;
      const role = url.searchParams.get('role');
      if (role) list = list.filter((u) => u.role === role);
      const size = Number(url.searchParams.get('limit') || 3);
      const page = Number(url.searchParams.get('page') || 1);
      const shown = list.slice((page - 1) * size, page * size).map(({ address, tags, lastLogin, loginCount, ...rest }) => rest);
      json(res, 200, { users: shown, total: list.length, page, pages: Math.max(1, Math.ceil(list.length / size)) }, { 'x-total-count': String(list.length), 'cache-control': 'no-store' });
      return;
    }
    if ((r = /^\/api\/users\/(\d+)$/.exec(p)) && m === 'GET') {
      const u = users.find((x) => x.id === Number(r[1]));
      if (!u) json(res, 404, { error: 'User not found' }); else json(res, 200, u);
      return;
    }
    if (p === '/api/users' && m === 'POST') {
      const body = await readInput(req);
      const errors = [];
      if (!body || !String(body.name || '').trim()) errors.push({ field: 'name', message: 'Name is required' });
      if (!body || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(String(body.email || ''))) errors.push({ field: 'email', message: 'Email is invalid' });
      if (errors.length) { json(res, 422, { error: 'Validation failed', errors }); return; }
      if (users.some((u) => u.email === body.email)) { json(res, 409, { error: 'A user with that email already exists' }); return; }
      const u = { id: nextUser++, name: body.name, email: body.email, role: body.role || 'viewer', active: true, address: null, tags: [], lastLogin: null, loginCount: 0 };
      users.push(u);
      log(`user created id=${u.id} email=${u.email}`);
      json(res, 201, u, { location: `/api/users/${u.id}` });
      return;
    }
    if ((r = /^\/api\/users\/(\d+)$/.exec(p)) && m === 'PATCH') {
      const u = users.find((x) => x.id === Number(r[1]));
      if (!u) { json(res, 404, { error: 'User not found' }); return; }
      const body = (await readInput(req)) || {};
      for (const k of ['name', 'role', 'active']) if (k in body) u[k] = body[k];
      json(res, 200, u);
      return;
    }
    if ((r = /^\/api\/users\/(\d+)$/.exec(p)) && m === 'DELETE') {
      const i = users.findIndex((x) => x.id === Number(r[1]));
      if (i === -1) { json(res, 404, { error: 'User not found' }); return; }
      users.splice(i, 1);
      res.writeHead(204, { 'x-request-id': `req-${++json.n}` });
      res.end();
      return;
    }

    if (p === '/api/login' && m === 'POST') {
      const body = (await readInput(req)) || {};
      if (body.email === 'asha@ledger.test' && body.password === 'chai1234') {
        json(res, 200, { token: 'tok_live_9f8e7d6c5b4a', expiresIn: 3600, user: { id: 1, name: 'Asha Rao', role: 'admin' } }, { 'set-cookie': 'session=s3cr3t; Path=/; HttpOnly' });
      } else {
        log('WARN login rejected for ' + body.email);
        json(res, 401, { error: 'Invalid email or password' });
      }
      return;
    }
    if (p === '/api/me' && m === 'GET') {
      if (req.headers.authorization !== 'Bearer tok_live_9f8e7d6c5b4a') { json(res, 401, { error: 'Authentication required' }, { 'www-authenticate': 'Bearer' }); return; }
      json(res, 200, { id: 1, name: 'Asha Rao', email: 'asha@ledger.test', role: 'admin' });
      return;
    }

    if (p === '/api/orders' && m === 'GET') { json(res, 200, orders); return; }
    if ((r = /^\/api\/orders\/(\d+)$/.exec(p)) && m === 'GET') {
      const o = orders.find((x) => x.id === Number(r[1]));
      if (!o) json(res, 404, { error: 'Order not found' }); else json(res, 200, { order: o });
      return;
    }
    if (p === '/api/orders' && m === 'POST') {
      const body = await readInput(req);
      if (!body || !Array.isArray(body.items) || !body.items.length) { json(res, 400, { error: 'An order needs at least one item' }); return; }
      const items = [];
      for (const line of body.items) {
        const found = MENU[line.sku];
        if (!found) { json(res, 422, { error: `Unknown item "${line.sku}"` }); return; }
        items.push({ sku: line.sku, name: found.name, qty: Number(line.qty) || 1, price: found.price });
      }
      const total = items.reduce((sum, it) => sum + it.qty * it.price, 0);
      const order = { id: nextOrder++, customer: body.customer || 'Guest', status: 'placed', total, items };
      orders.push(order);
      log(`order ${order.id} placed total=${total}`);
      // Charge first, then tell the kitchen. Both go to other services.
      const charge = await post(paymentsUrl, '/v1/charges', { amount: total * 100, currency: 'inr', description: `Order ${order.id}` }, { form: true, token: 'sk_test_123' });
      order.payment = charge ? { id: charge.id, status: charge.status } : null;
      const channel = body.notify || '#orders';
      const said = await post(chatUrl, '/chat.postMessage', { channel, text: `New order #${order.id} from ${order.customer}: ₹${total}` }, { token: 'xoxb-test-token' });
      if (said && said.ok === false) log(`ERROR chat notification failed: ${said.error}`);
      json(res, 201, { order }, { location: `/api/orders/${order.id}` });
      return;
    }

    if (p === '/api/stats' && m === 'GET') {
      hits += 1;
      json(res, 200, { counters: { users: users.length, orders: orders.length, hits }, uptime: 3600, version: '2.4.1', healthy: true });
      return;
    }
    if (p === '/api/slow' && m === 'GET') { setTimeout(() => json(res, 200, { done: true }), 320); return; }
    if (p === '/api/crash' && m === 'GET') {
      log('ERROR Unhandled exception in GET /api/crash\n    at computeReport (/srv/ledger/reports.js:41:13)\n    at handler (/srv/ledger/server.js:120:9)');
      json(res, 500, { error: 'Internal server error' });
      return;
    }
    if (p === '/graphql' && m === 'POST') {
      const body = (await readInput(req)) || {};
      if (/\bviewer\b/.test(String(body.query))) json(res, 200, { data: { viewer: { name: 'Asha Rao', plan: 'Pro' } } });
      else json(res, 200, { data: null, errors: [{ message: 'Cannot query field "foo" on type "Query"', path: ['foo'] }] });
      return;
    }

    // ---- the bot: events and slash commands from a chat service ----
    if (p === '/slack/events' && m === 'POST') {
      const body = (await readInput(req)) || {};
      if (body.type === 'url_verification') { json(res, 200, { challenge: body.challenge }); return; }
      // Acknowledge at once, as chat services require, and answer afterwards.
      json(res, 200, { ok: true });
      const ev = body.event || {};
      if (ev.type === 'app_mention') {
        setTimeout(async () => {
          const id = (/\b(\d{4})\b/.exec(ev.text || '') || [])[1];
          const o = orders.find((x) => String(x.id) === id);
          const text = o ? `Order ${o.id} is ${o.status}. Total ₹${o.total}.` : 'I could not find that order.';
          await post(chatUrl, '/reactions.add', { channel: ev.channel, name: 'eyes', timestamp: ev.ts }, { token: 'xoxb-test-token' });
          const said = await post(chatUrl, '/chat.postMessage', { channel: ev.channel, thread_ts: ev.ts, text }, { token: 'xoxb-test-token' });
          if (said && said.ok === false) log(`ERROR could not reply in ${ev.channel}: ${said.error}`);
        }, 60);
      }
      return;
    }
    if (p === '/slack/commands' && m === 'POST') {
      const body = (await readInput(req)) || {};
      const o = orders.find((x) => String(x.id) === String(body.text || '').trim());
      if (!o) json(res, 200, { response_type: 'ephemeral', text: `No order ${body.text} was found.` });
      else json(res, 200, { response_type: 'ephemeral', text: `Order ${o.id} is ${o.status}.`, attachments: [{ title: 'Total', text: `₹${o.total}` }] });
      return;
    }

    json(res, 404, { error: 'Not found' });
  });

  const sockets = new Set();
  server.on('connection', (s) => { sockets.add(s); s.once('close', () => sockets.delete(s)); });
  return new Promise((resolve) => {
    server.listen(port, '127.0.0.1', () => resolve({
      url: `http://127.0.0.1:${server.address().port}`,
      close: () => new Promise((done) => { for (const s of sockets) s.destroy(); server.close(() => done()); })
    }));
  });
}

if (process.argv[1] && process.argv[1].endsWith('ledger-api.js')) {
  startLedgerApi({ port: Number(process.env.PORT || 8080), log: (line) => console.log(line) }).then((s) => console.log(`Ledger API on ${s.url}`));
}
