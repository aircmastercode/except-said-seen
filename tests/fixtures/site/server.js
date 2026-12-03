// A small site of fixture apps for testing EXPECT against markup it was not written for:
// a data table (admin.html), a sign-in form (login.html), a task list (tasks.html) and a
// settings form (settings.html). None of them knows about EXPECT.

import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const json = (res, status, body) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };

function readBody(req) {
  return new Promise((resolve) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => { try { resolve(JSON.parse(raw || '{}')); } catch { resolve({}); } });
  });
}

export function startFixtureSite(port = 0) {
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://fixture.local');
    const p = url.pathname;
    if (p === '/api/login' && req.method === 'POST') {
      const body = await readBody(req);
      if (body.email === 'asha@ledger.test' && body.password === 'chai1234') return json(res, 200, { ok: true, name: 'Asha' });
      return json(res, 401, { error: 'Invalid email or password' });
    }
    if (/^\/api\/users\/\d+$/.test(p) && req.method === 'DELETE') {
      // One user cannot be deleted, so there is a failing request to talk about.
      if (p.endsWith('/8')) return json(res, 500, { error: 'Could not delete user' });
      return json(res, 200, { ok: true });
    }
    if (p === '/api/settings' && req.method === 'PUT') {
      const body = await readBody(req);
      if (!body.displayName) return json(res, 422, { error: 'Display name is required' });
      return json(res, 200, { ok: true });
    }
    const file = path.join(ROOT, p === '/' ? 'admin.html' : p.slice(1));
    if (!file.startsWith(ROOT) || !file.endsWith('.html') || !fs.existsSync(file)) { res.writeHead(404, { 'content-type': 'text/html' }); res.end('<h1>Not found</h1>'); return; }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    res.end(fs.readFileSync(file));
  });
  const sockets = new Set();
  server.on('connection', (s) => { sockets.add(s); s.once('close', () => sockets.delete(s)); });
  return new Promise((resolve) => {
    server.listen(port, '127.0.0.1', () => resolve({
      url: `http://127.0.0.1:${server.address().port}`,
      close: () => new Promise((r) => { for (const s of sockets) s.destroy(); server.close(() => r()); })
    }));
  });
}
