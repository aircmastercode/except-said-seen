// Stand-ins for the services a backend calls: a chat service that answers like Slack's Web
// API, and a payment provider that answers like Stripe's. They behave as the real ones do in
// the ways that matter for testing: a chat call to a channel that does not exist comes back
// 200 with { ok: false }, not as an HTTP error.

import http from 'node:http';

function readBody(req) {
  return new Promise((resolve) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => resolve(raw));
  });
}

async function input(req) {
  const raw = await readBody(req);
  if (/x-www-form-urlencoded/.test(String(req.headers['content-type'] || ''))) return Object.fromEntries(new URLSearchParams(raw));
  try { return JSON.parse(raw || '{}'); } catch { return {}; }
}

const json = (res, status, body) => { res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(body)); };

export function startThirdParties(port = 0) {
  const seen = [];
  const channels = new Set(['#orders', '#general', 'C024BE91L', 'D0G9QPY56']);
  let ts = 1733300000;
  let charge = 1;

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://third.local');
    const body = req.method === 'GET' ? Object.fromEntries(url.searchParams) : await input(req);
    seen.push({ method: req.method, path: url.pathname, body, authorization: req.headers.authorization || '' });

    // ---- chat (Slack Web API shape) ----
    if (url.pathname === '/api/chat.postMessage' || url.pathname === '/api/chat.postEphemeral') {
      if (!/^Bearer xoxb-/.test(String(req.headers.authorization || ''))) { json(res, 200, { ok: false, error: 'not_authed' }); return; }
      if (!channels.has(body.channel)) { json(res, 200, { ok: false, error: 'channel_not_found' }); return; }
      ts += 1;
      json(res, 200, { ok: true, channel: body.channel, ts: `${ts}.000100`, message: { text: body.text, thread_ts: body.thread_ts } });
      return;
    }
    if (url.pathname === '/api/reactions.add') { json(res, 200, { ok: true }); return; }
    if (url.pathname === '/api/auth.test') { json(res, 200, { ok: true, team: 'Tapri', user: 'ledger-bot' }); return; }

    // ---- payments (Stripe shape) ----
    if (url.pathname === '/v1/charges' && req.method === 'POST') {
      const amount = Number(body.amount);
      if (!amount || amount < 50) { json(res, 400, { error: { type: 'invalid_request_error', message: 'Amount must be at least 50', param: 'amount' } }); return; }
      if (amount > 5000000) { json(res, 402, { error: { type: 'card_error', code: 'card_declined', message: 'Your card was declined.' } }); return; }
      json(res, 200, { id: `ch_${charge++}`, object: 'charge', amount, currency: body.currency || 'usd', status: 'succeeded', paid: true });
      return;
    }
    json(res, 404, { error: 'not found' });
  });

  const sockets = new Set();
  server.on('connection', (s) => { sockets.add(s); s.once('close', () => sockets.delete(s)); });
  return new Promise((resolve) => {
    server.listen(port, '127.0.0.1', () => resolve({
      url: `http://127.0.0.1:${server.address().port}`,
      host: `127.0.0.1:${server.address().port}`,
      seen,
      close: () => new Promise((done) => { for (const s of sockets) s.destroy(); server.close(() => done()); })
    }));
  });
}
