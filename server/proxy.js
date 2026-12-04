// A transparent reverse proxy for the app under test.
//
// It serves the target origin on its own port, so every relative and root-relative URL in
// the app keeps working with no rewriting. On the way through it:
//   - adds the recorder as the first script of every HTML document
//   - drops response headers that would stop the page being framed or the recorder loading
//   - keeps redirects and cookies on the proxy origin
//   - tunnels WebSockets (dev-server hot reload keeps working)
//
// This is meant for apps you own (local dev, staging). Sites that pin themselves to their
// own origin - strict bot protection, cross-site SSO - will not work through it.

import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import tls from 'node:tls';
import zlib from 'node:zlib';
import { injectRecorder, looksLikeHtml } from './inject.js';
import { handleExpect } from './expect-api.js';

const DROP_RESPONSE = [
  'content-security-policy', 'content-security-policy-report-only', 'x-frame-options', 'strict-transport-security',
  'cross-origin-opener-policy', 'cross-origin-embedder-policy', 'cross-origin-resource-policy', 'alt-svc'
];
const MAX_HTML = 12 * 1024 * 1024;

function escapeHtml(s) {
  return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}

function messagePage(res, status, title, detail) {
  const html = `<!doctype html><meta charset="utf-8"><title>EXPECT proxy</title>
<body style="font:15px/1.5 ui-sans-serif,system-ui,sans-serif;background:#0f1216;color:#e9edf3;display:grid;place-items:center;min-height:100vh;margin:0">
<div style="max-width:520px;padding:32px"><div style="font-weight:700;letter-spacing:.08em;color:#ffb454;font-size:12px">EXPECT PROXY</div>
<h1 style="font-size:22px;margin:8px 0 10px">${escapeHtml(title)}</h1><p style="color:#aab3c0;margin:0">${escapeHtml(detail)}</p></div></body>`;
  res.writeHead(status, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'content-length': Buffer.byteLength(html) });
  res.end(html);
}

function decode(buffer, encoding) {
  const enc = String(encoding || '').toLowerCase().trim();
  if (!enc || enc === 'identity') return buffer;
  if (enc === 'gzip' || enc === 'x-gzip') return zlib.gunzipSync(buffer);
  if (enc === 'deflate') { try { return zlib.inflateSync(buffer); } catch { return zlib.inflateRawSync(buffer); } }
  if (enc === 'br') return zlib.brotliDecompressSync(buffer);
  if (enc === 'zstd' && zlib.zstdDecompressSync) return zlib.zstdDecompressSync(buffer);
  throw new Error(`unsupported content-encoding: ${enc}`);
}

/** Point an absolute URL on the target origin back at the proxy. */
function toProxy(value, target, proxyOrigin) {
  try {
    const u = new URL(value, target.origin);
    if (u.origin === target.origin) return proxyOrigin + u.pathname + u.search + u.hash;
  } catch { /* leave as is */ }
  return value;
}

function toTarget(value, target, proxyOrigin) {
  if (typeof value !== 'string') return value;
  return value.startsWith(proxyOrigin) ? target.origin + value.slice(proxyOrigin.length) : value;
}

/**
 * The proxy as a pair of handlers, so it can be mounted on its own port or on a hostname
 * of the studio's port (app.localhost).
 * @param {{ hub: object, settings: object, getTarget: () => string }} deps
 */
export function createProxyHandlers({ hub, settings, config, wire, getTarget }) {
  const onRequest = async (req, res) => {
    try {
      if (wire && await wire.handle(req, res, { getTarget })) return;
      if (await handleExpect(req, res, { hub, settings, config })) return;
      // While a service (not a page) is being recorded, this port is its front door: every
      // request is passed on unchanged and written down.
      if (wire && await wire.gateway(req, res)) return;
    } catch (err) {
      if (!res.headersSent) { res.writeHead(err.status || 500, { 'content-type': 'application/json' }); res.end(JSON.stringify({ error: err.message })); }
      return;
    }

    let target;
    try { target = new URL(getTarget()); } catch { target = null; }
    if (!target || !/^https?:$/.test(target.protocol)) {
      messagePage(res, 502, 'No app to proxy yet', 'Enter the URL of the app you want to test in the EXPECT studio, then reload.');
      return;
    }

    const proxyOrigin = `http://${req.headers.host}`;
    const secure = target.protocol === 'https:';
    const headers = { ...req.headers, host: target.host };
    if (headers.origin) headers.origin = toTarget(headers.origin, target, proxyOrigin);
    if (headers.referer) headers.referer = toTarget(headers.referer, target, proxyOrigin);
    headers['accept-encoding'] = 'gzip, deflate, br';
    delete headers['proxy-connection'];
    // Documents are always fetched fresh, so the recorder is always injected.
    const wantsHtml = /text\/html/.test(String(req.headers.accept || '')) && req.method === 'GET';
    if (wantsHtml) { delete headers['if-none-match']; delete headers['if-modified-since']; }

    const upstream = (secure ? https : http).request({
      protocol: target.protocol,
      hostname: target.hostname,
      port: target.port || (secure ? 443 : 80),
      method: req.method,
      path: req.url,
      headers,
      servername: secure ? target.hostname : undefined
    }, (up) => {
      const out = { ...up.headers };
      for (const h of DROP_RESPONSE) delete out[h];
      if (out.location) out.location = toProxy(out.location, target, proxyOrigin);
      if (out['set-cookie']) {
        out['set-cookie'] = [].concat(out['set-cookie']).map((c) => c
          .replace(/;\s*Domain=[^;]*/i, '')
          .replace(/;\s*Secure/i, '')
          .replace(/;\s*SameSite=None/i, '; SameSite=Lax')
          .replace(/;\s*Partitioned/i, ''));
      }

      const status = up.statusCode || 502;
      const inject = looksLikeHtml(out['content-type']) && req.method !== 'HEAD' && status !== 304 && status !== 204;
      if (!inject) {
        res.writeHead(status, up.statusMessage, out);
        up.pipe(res);
        return;
      }

      const chunks = [];
      let size = 0;
      let tooBig = false;
      up.on('data', (c) => {
        size += c.length;
        if (size > MAX_HTML) tooBig = true;
        if (!tooBig) chunks.push(c);
      });
      up.on('end', () => {
        let body = Buffer.concat(chunks);
        try {
          if (tooBig) throw new Error('document too large to inject into');
          // latin1 is byte-for-byte reversible, so the page's own charset is never disturbed.
          const html = decode(body, out['content-encoding']).toString('latin1');
          body = Buffer.from(injectRecorder(html), 'latin1');
          delete out['content-encoding'];
          delete out.etag;
        } catch {
          // Could not decode it: pass the original through untouched rather than break the page.
        }
        delete out['transfer-encoding'];
        out['content-length'] = String(body.length);
        out['cache-control'] = 'no-store';
        res.writeHead(status, up.statusMessage, out);
        res.end(body);
      });
      up.on('error', () => { if (!res.headersSent) messagePage(res, 502, 'The app stopped responding', 'The connection to the app was lost while loading this page.'); else res.destroy(); });
    });

    upstream.setTimeout(30000, () => upstream.destroy(new Error('timed out')));
    upstream.on('error', (err) => {
      if (res.headersSent) { res.destroy(); return; }
      messagePage(res, 502, `EXPECT cannot reach ${target.origin}`, `${err.code || err.message}. Check that the app is running and reachable from where EXPECT runs. Inside Docker, an app on your machine is at http://host.docker.internal:<port>, not localhost.`);
    });
    req.pipe(upstream);
  };

  // WebSockets: replay the upgrade request to the target and join the two sockets.
  const onUpgrade = (req, socket, head) => {
    let target;
    try { target = new URL(getTarget()); } catch { socket.destroy(); return; }
    const secure = target.protocol === 'https:';
    const port = Number(target.port || (secure ? 443 : 80));
    const proxyOrigin = `http://${req.headers.host}`;
    const upstream = secure
      ? tls.connect({ host: target.hostname, port, servername: target.hostname })
      : net.connect({ host: target.hostname, port });
    const fail = () => { socket.destroy(); upstream.destroy(); };
    upstream.once(secure ? 'secureConnect' : 'connect', () => {
      const lines = [`${req.method} ${req.url} HTTP/${req.httpVersion}`];
      for (let i = 0; i < req.rawHeaders.length; i += 2) {
        const name = req.rawHeaders[i];
        let value = req.rawHeaders[i + 1];
        if (/^host$/i.test(name)) value = target.host;
        else if (/^origin$/i.test(name)) value = toTarget(value, target, proxyOrigin);
        lines.push(`${name}: ${value}`);
      }
      upstream.write(lines.join('\r\n') + '\r\n\r\n');
      if (head && head.length) upstream.write(head);
      socket.pipe(upstream);
      upstream.pipe(socket);
    });
    upstream.on('error', fail);
    socket.on('error', fail);
    socket.on('close', () => upstream.destroy());
    upstream.on('close', () => socket.destroy());
  };

  return { onRequest, onUpgrade };
}

/**
 * Requests addressed to app.localhost on the studio port are for the app under test.
 * Only that exact name: under any other host name (an IP address, a tunnel, a domain that
 * happens to start with "app.") the port shows the studio.
 */
export function isProxyHost(req) {
  return /^app\.localhost(?::\d+)?$/i.test(String(req.headers.host || ''));
}
