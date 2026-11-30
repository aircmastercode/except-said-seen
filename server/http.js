// Small HTTP helpers. The server has no dependencies, so these stand in for a framework.

import fs from 'node:fs';
import path from 'node:path';

export const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.woff2': 'font/woff2',
  '.pdf': 'application/pdf',
  '.ts': 'text/plain; charset=utf-8'
};

export const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, POST, PATCH, DELETE, OPTIONS',
  'access-control-allow-headers': 'content-type',
  'access-control-max-age': '600'
};

export function send(res, status, body, headers = {}) {
  if (res.headersSent) { try { res.end(); } catch { /* socket already gone */ } return; }
  const data = body == null ? '' : body;
  res.writeHead(status, { 'cache-control': 'no-store', ...headers, 'content-length': Buffer.byteLength(data) });
  res.end(data);
}

export function sendJSON(res, status, value, headers = {}) {
  send(res, status, JSON.stringify(value), { 'content-type': MIME['.json'], ...headers });
}

export function sendText(res, status, text, headers = {}) {
  send(res, status, text, { 'content-type': 'text/plain; charset=utf-8', ...headers });
}

export function notFound(res, what = 'Not found') {
  sendJSON(res, 404, { error: what });
}

/** Read a request body, refusing anything larger than `limit` bytes. */
export function readBody(req, limit = 12 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let done = false;
    req.on('data', (c) => {
      if (done) return;
      size += c.length;
      if (size > limit) {
        done = true;
        reject(Object.assign(new Error('Request body too large'), { status: 413 }));
        req.resume();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => { if (!done) { done = true; resolve(Buffer.concat(chunks)); } });
    req.on('error', (err) => { if (!done) { done = true; reject(err); } });
  });
}

/** Parse a JSON body regardless of content-type (the recorder posts text/plain to avoid a CORS preflight). */
export async function readJSON(req, limit) {
  const buf = await readBody(req, limit);
  if (!buf.length) return {};
  try {
    return JSON.parse(buf.toString('utf8'));
  } catch {
    throw Object.assign(new Error('Body is not valid JSON'), { status: 400 });
  }
}

/**
 * Serve a file from `root`, never from outside it.
 * @returns {boolean} whether a file was served
 */
export function serveStatic(req, res, root, relPath, headers = {}) {
  let rel;
  try { rel = decodeURIComponent(relPath); } catch { return false; }
  const file = path.resolve(root, '.' + path.posix.normalize('/' + rel));
  if (file !== root && !file.startsWith(root + path.sep)) return false;
  let stat;
  try { stat = fs.statSync(file); } catch { return false; }
  if (!stat.isFile()) return false;
  const type = MIME[path.extname(file).toLowerCase()] || 'application/octet-stream';
  const head = { 'content-type': type, 'content-length': stat.size, 'cache-control': 'no-store', ...headers };
  res.writeHead(200, head);
  if (req.method === 'HEAD') { res.end(); return true; }
  fs.createReadStream(file).on('error', () => res.destroy()).pipe(res);
  return true;
}

export function parseCookies(req) {
  const out = {};
  for (const part of String(req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i === -1) continue;
    const k = part.slice(0, i).trim();
    if (!k) continue;
    try { out[k] = decodeURIComponent(part.slice(i + 1).trim()); } catch { out[k] = part.slice(i + 1).trim(); }
  }
  return out;
}

/** Server-Sent Events: returns a function that writes one event, or null once the client is gone. */
export function openSSE(req, res) {
  res.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-cache, no-transform',
    connection: 'keep-alive',
    'x-accel-buffering': 'no'
  });
  res.write('retry: 1500\n\n');
  let open = true;
  const beat = setInterval(() => { if (open) res.write(': keep-alive\n\n'); }, 15000);
  const close = () => { if (!open) return; open = false; clearInterval(beat); };
  req.on('close', close);
  res.on('error', close);
  return {
    send(event, data) {
      if (!open) return false;
      res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
      return true;
    },
    onClose(fn) { req.on('close', fn); },
    get open() { return open; }
  };
}

/** Wrap an async route so a thrown error becomes a JSON response instead of a crashed request. */
export function guard(handler) {
  return async (req, res, ...rest) => {
    try {
      await handler(req, res, ...rest);
    } catch (err) {
      const status = err && err.status ? err.status : 500;
      if (status >= 500) console.error('[expect] request failed:', req.method, req.url, err);
      if (!res.headersSent) sendJSON(res, status, { error: err && err.message ? err.message : 'Internal error' });
      else try { res.end(); } catch { /* socket already gone */ }
    }
  };
}
