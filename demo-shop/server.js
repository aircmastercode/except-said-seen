// Tapri: a small storefront used as the app under test.
//
// It knows nothing about EXPECT. It can run on its own port like any other app, or be
// mounted under a path prefix. It ships with real bugs (see BUGS.md); the "fixed" build
// swaps in corrected versions of the affected modules, as a later release would.

import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import { PRODUCTS, COUPONS } from './products.js';
import * as released from './notify.js';
import * as fixed from './fixed/notify.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC = path.join(HERE, 'public');
const FIXED = path.join(HERE, 'fixed');
const BUILDS = { buggy: 'v1.4.2', fixed: 'v1.4.3' };

const TYPES = { '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.html': 'text/html; charset=utf-8' };

function json(res, status, value, headers = {}) {
  const body = JSON.stringify(value);
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'content-length': Buffer.byteLength(body), ...headers });
  res.end(body);
}

function readJson(req) {
  return new Promise((resolve) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => { size += c.length; if (size < 100000) chunks.push(c); });
    req.on('end', () => { try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')); } catch { resolve(null); } });
    req.on('error', () => resolve(null));
  });
}

function buildOf(req, fallback) {
  const m = /(?:^|;\s*)tapri_build=(buggy|fixed)/.exec(req.headers.cookie || '');
  return m ? m[1] : fallback;
}

function validateOrder(order) {
  const fields = {};
  const c = (order && order.customer) || {};
  if (!c.name || String(c.name).trim().length < 2) fields.name = 'Enter your full name';
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(String(c.email || ''))) fields.email = 'Enter a valid email address';
  if (!c.address || String(c.address).trim().length < 5) fields.address = 'Enter your delivery address';
  if (!/^\d{6}$/.test(String(c.pincode || ''))) fields.pincode = 'Enter a 6-digit PIN code';
  return fields;
}

/**
 * @param {{ basePath?: string, build?: 'buggy'|'fixed', chat?: { url?: string|(() => string), token?: string }, log?: (line: string) => void }} options
 *   basePath  URL prefix the shop is served under ('' for the root)
 *   build     which release to serve when the visitor has not chosen one (default: the buggy one)
 *   chat      the team's chat service, where the kitchen hears about new orders (CHAT_API_URL, CHAT_BOT_TOKEN)
 *   log       where the server writes its log lines
 * @returns {(req, res, opts?: { transformHtml?: (html: string) => string }) => Promise<boolean>}
 */
export function createShop({ basePath = '', build: defaultBuild = 'buggy', chat = {}, log = () => {} } = {}) {
  const chatUrl = () => String((typeof chat.url === 'function' ? chat.url() : chat.url) || '').replace(/\/+$/, '');
  const orders = new Map();
  let nextOrder = 1042;
  const shell = fs.readFileSync(path.join(PUBLIC, 'index.html'), 'utf8');

  return async function handle(req, res, opts = {}) {
    const url = new URL(req.url, 'http://shop.local');
    if (basePath && url.pathname !== basePath && !url.pathname.startsWith(basePath + '/')) return false;
    const route = url.pathname.slice(basePath.length) || '/';
    const build = buildOf(req, defaultBuild === 'fixed' ? 'fixed' : 'buggy');

    // ---- API ----
    if (route === '/api/products' && req.method === 'GET') {
      json(res, 200, { products: PRODUCTS });
      return true;
    }
    const coupon = /^\/api\/coupons\/([^/]+)$/.exec(route);
    if (coupon && req.method === 'GET') {
      const code = decodeURIComponent(coupon[1]).trim().toUpperCase();
      const found = COUPONS[code];
      if (!found) json(res, 404, { error: `"${code}" is not a valid coupon code` });
      else json(res, 200, { code, ...found });
      return true;
    }
    if (route === '/api/orders' && req.method === 'POST') {
      const order = await readJson(req);
      if (!order || !Array.isArray(order.items) || !order.items.length) {
        json(res, 400, { error: 'Your cart is empty' });
        return true;
      }
      const fields = validateOrder(order);
      if (Object.keys(fields).length) {
        json(res, 400, { error: 'Please check the highlighted fields', fields });
        return true;
      }
      // Delivery is limited to Bengaluru PIN codes for now.
      if (!String(order.customer.pincode).startsWith('56')) {
        json(res, 422, { error: `Sorry, we do not deliver to ${order.customer.pincode} yet`, fields: { pincode: 'Outside our delivery area' } });
        return true;
      }
      let subtotal = 0;
      for (const line of order.items) {
        const p = PRODUCTS.find((x) => x.id === line.id);
        const qty = Number(line.qty);
        if (!p || !Number.isInteger(qty) || qty < 1 || qty > 20) {
          json(res, 400, { error: 'One of the items in your cart is no longer available' });
          return true;
        }
        subtotal += p.price * qty;
      }
      const c = order.coupon && COUPONS[String(order.coupon).toUpperCase()];
      const discount = c ? Math.round(subtotal * c.percent / 100) : 0;
      const saved = { id: nextOrder++, items: order.items, customer: { name: order.customer.name }, subtotal, discount, total: subtotal - discount, placedAt: Date.now() };
      orders.set(String(saved.id), saved);
      log(`order ${saved.id} placed total=${saved.total}`);
      // Tell the kitchen. The order stands whether or not they hear about it.
      const lines = order.items.map((line) => ({ qty: Number(line.qty), name: PRODUCTS.find((x) => x.id === line.id).name }));
      try {
        await (build === 'fixed' ? fixed : released).notifyKitchen({ ...saved, lines }, { chatUrl: chatUrl(), token: chat.token });
      } catch (err) {
        log(`ERROR ${err.message}`);
      }
      json(res, 201, { order: saved });
      return true;
    }
    const orderRoute = /^\/api\/orders\/(\d+)$/.exec(route);
    if (orderRoute && req.method === 'GET') {
      const found = orders.get(orderRoute[1]);
      if (found) json(res, 200, { order: found }); else json(res, 404, { error: 'Order not found' });
      return true;
    }
    if (route === '/api/build') {
      if (req.method === 'POST') {
        const body = await readJson(req);
        const next = body && body.build === 'fixed' ? 'fixed' : 'buggy';
        json(res, 200, { build: next, version: BUILDS[next] }, { 'set-cookie': `tapri_build=${next}; Path=/; Max-Age=86400; SameSite=Lax` });
      } else json(res, 200, { build, version: BUILDS[build] });
      return true;
    }
    if (route.startsWith('/api/')) {
      json(res, 404, { error: 'Unknown endpoint' });
      return true;
    }

    // ---- static assets ----
    if (route.startsWith('/assets/')) {
      const rel = path.posix.normalize(route.slice('/assets/'.length));
      if (rel.startsWith('..')) { res.writeHead(403); res.end(); return true; }
      let file = path.join(PUBLIC, rel);
      // The fixed build replaces only the modules that changed.
      if (build === 'fixed' && fs.existsSync(path.join(FIXED, rel))) file = path.join(FIXED, rel);
      if (!fs.existsSync(file) || !fs.statSync(file).isFile()) { res.writeHead(404, { 'content-type': 'text/plain' }); res.end('Not found'); return true; }
      const body = fs.readFileSync(file);
      res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-store', 'content-length': body.length });
      res.end(req.method === 'HEAD' ? undefined : body);
      return true;
    }

    // ---- everything else is the app shell (client-side routing) ----
    if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405); res.end(); return true; }
    if (path.extname(route)) { res.writeHead(404, { 'content-type': 'text/plain' }); res.end('Not found'); return true; }
    let html = shell.replace('__BASE__', basePath).replace(/__BUILD__/g, build).replace(/__VERSION__/g, BUILDS[build]);
    if (opts.transformHtml) html = opts.transformHtml(html);
    res.writeHead(200, { 'content-type': TYPES['.html'], 'cache-control': 'no-store', 'content-length': Buffer.byteLength(html) });
    res.end(req.method === 'HEAD' ? undefined : html);
    return true;
  };
}

/** Run the shop as its own server. */
export function startShop({ port = 4000, host = '0.0.0.0', build = 'buggy', chat, log } = {}) {
  const handle = createShop({ basePath: '', build, chat, log });
  const server = http.createServer((req, res) => {
    handle(req, res).then((handled) => {
      if (!handled && !res.headersSent) { res.writeHead(404); res.end('Not found'); }
    }).catch(() => { if (!res.headersSent) { res.writeHead(500); res.end('Server error'); } });
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => resolve(server));
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT || 4000);
  startShop({
    port, build: process.env.SHOP_BUILD === 'fixed' ? 'fixed' : 'buggy',
    chat: { url: process.env.CHAT_API_URL, token: process.env.CHAT_BOT_TOKEN }, log: (line) => console.log(line)
  }).then(() => console.log(`Tapri demo shop on http://localhost:${port}`));
}
