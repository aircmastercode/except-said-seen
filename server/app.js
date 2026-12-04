// Wires the servers together.
//
//   :PORT        the studio, its API, the recorder endpoints, and the demo shop under /shop/
//   :PROXY_PORT  any other app, proxied with the recorder injected
//   :SHOP_PORT   the demo shop on its own, as a separate app would run
//
// Only the first is needed to see EXPECT work end to end.

import http from 'node:http';
import path from 'node:path';
import { ROOT } from './config.js';
import { Hub } from './hub.js';
import { guard, sendJSON, sendText, serveStatic } from './http.js';
import { handleExpect } from './expect-api.js';
import { handleApi } from './api.js';
import { createProxyHandlers, isProxyHost } from './proxy.js';
import { createWire } from './wire.js';
import { injectRecorder } from './inject.js';
import { scanLocal } from './xray/index.js';
import { rewriteExpectation } from './integrations/llm.js';
import { parseUtterance } from '../engine/index.js';
import { createShop, startShop } from '../demo-shop/server.js';
import { createChat } from '../demo-shop/chat-stub.js';

const STUDIO = path.join(ROOT, 'studio');
const ENGINE = path.join(ROOT, 'engine');

function listen(server, port, host) {
  return new Promise((resolve, reject) => {
    const onError = (err) => {
      if (err.code === 'EADDRINUSE') reject(Object.assign(new Error(`Port ${port} is already in use. Stop whatever is using it, or set another port.`), { code: err.code }));
      else reject(err);
    };
    server.once('error', onError);
    server.listen(port, host, () => { server.off('error', onError); resolve(server.address().port); });
  });
}

function close(server) {
  return new Promise((resolve) => {
    if (!server || !server.listening) return resolve();
    server.close(() => resolve());
    if (server.closeAllConnections) server.closeAllConnections();
    // Upgraded connections (WebSocket tunnels) are no longer the http server's; end them too.
    for (const socket of server.expectTunnels || []) socket.destroy();
  });
}

/** Remember sockets that were upgraded, so shutdown can close them. */
function trackTunnels(server) {
  server.expectTunnels = new Set();
  server.prependListener('upgrade', (req, socket) => {
    server.expectTunnels.add(socket);
    socket.once('close', () => server.expectTunnels.delete(socket));
  });
  return server;
}

// Voice input is Wispr Flow: its desktop app by default, its API when WISPR_API_KEY is set.
// (voice: 'wispr' keeps the browser's own speech recogniser switched off.)
export function createExpect(config, { log = () => {} } = {}) {
  const settings = { recorder: { hotkeys: true, wakeWord: true, autoCommit: true, cursor: true, voice: 'wispr', lang: '' } };
  const state = { target: config.target, targetLabel: config.target, maps: { demo: null, user: null } };

  // The demo shop's source is in the image, so its X-ray is ready before the first recording.
  try {
    // (chat-stub.js stands in for someone else's chat service; it is not the shop's code.)
    state.maps.demo = scanLocal(config.xrayDir, { ignore: ['fixed', 'chat-stub.js'], name: 'Tapri demo shop' });
  } catch (err) {
    log(`x-ray of ${config.xrayDir} skipped: ${err.message}`);
  }

  const hub = new Hub({
    dataDir: config.dataDir,
    getAppMap: (s) => (s.target && (s.target.mode === 'demo' || s.target.demo) ? state.maps.demo : state.maps.user),
    log
  });

  // Optional LLM assist: only for sentences the parser could not read, and only as a rewrite.
  if (config.llmApiKey) {
    const add = hub.addUtterance.bind(hub);
    hub.addUtterance = (id, u) => {
      const utter = add(id, u);
      if (utter && !parseUtterance(utter.text).expectations.some((e) => e.kind !== 'note')) {
        const s = hub.get(id);
        const map = hub.getAppMap(s);
        rewriteExpectation(config, utter.text, { vocabulary: map ? map.vocabulary(60) : [] })
          .then((text) => { if (text) { const edited = hub.editUtterance(id, utter.id, text); if (edited) edited.rewritten = true; } })
          .catch(() => {});
      }
      return utter;
    };
  }

  // The wire: requests to a service under test, the calls it makes to others, its logs.
  const wire = createWire({ hub, config, log });
  // The demo shop tells its kitchen about new orders in a chat service. Its CHAT_API_URL points
  // at the relay, as any backend's would while it is being tested; behind the relay is a
  // stand-in for that chat service, so the demo needs no account anywhere.
  const chatConfig = {
    url: () => `http://127.0.0.1:${config.port}/__expect__/relay/~slack/http/127.0.0.1:${config.port}/demo-chat/api`,
    token: 'xoxb-demo-tapri-kitchen-bot'
  };
  const shopLog = (line) => wire.logLine(line, 'shop');
  const shop = createShop({ basePath: '/shop', build: config.shopBuild, chat: chatConfig, log: shopLog });
  const chat = createChat({ basePath: '/demo-chat' });
  const ctx = { hub, config, state, settings, wire };

  // The same proxy answers on app.localhost:<studio port>, so one published port is enough.
  const vhost = createProxyHandlers({ hub, settings, config, wire, getTarget: () => state.target });

  /**
   * On the app's origin the studio is also served, under /__expect__/. The studio page and the
   * app in its frame are then one origin, so the app's cookies, logins and storage behave as
   * they do in a tab of their own. (In a frame on another site, browsers withhold them.)
   */
  const studioOnAppOrigin = async (req, res) => {
    const m = /^\/__expect__\/(studio|engine|api)(?=[/?]|$)/.exec(req.url);
    if (!m) return false;
    let rest = req.url.slice(m[0].length);
    if (!rest.startsWith('/')) rest = '/' + rest;
    req.url = m[1] === 'studio' ? rest : `/${m[1]}${rest}`;
    await route(req, res);
    return true;
  };

  const main = http.createServer(guard(async (req, res) => {
    if (isProxyHost(req)) { if (!(await studioOnAppOrigin(req, res))) await vhost.onRequest(req, res); return; }
    await route(req, res);
  }));

  async function route(req, res) {
    const url = new URL(req.url, 'http://expect.local');
    const p = url.pathname;
    if (p === '/healthz') { sendText(res, 200, 'ok'); return; }
    if (await wire.handle(req, res, { getTarget: () => state.target })) return;
    if (await handleExpect(req, res, ctx)) return;
    if (await handleApi(req, res, ctx)) return;

    if (p.startsWith('/demo-chat/')) { if (await chat(req, res)) return; }
    if (p === '/shop') { res.writeHead(302, { location: '/shop/' + url.search }); res.end(); return; }
    if (p.startsWith('/shop/')) {
      if (await shop(req, res, { transformHtml: (html) => injectRecorder(html) })) return;
    }

    if (req.method === 'GET' || req.method === 'HEAD') {
      if (p === '/' || p === '/index.html') { if (serveStatic(req, res, STUDIO, 'index.html')) return; }
      if (p.startsWith('/engine/')) { if (serveStatic(req, res, ENGINE, p.slice('/engine/'.length))) return; }
      if (p === '/favicon.ico') { if (serveStatic(req, res, STUDIO, 'favicon.svg', { 'content-type': 'image/svg+xml' })) return; }
      if (serveStatic(req, res, STUDIO, p)) return;
    }
    sendJSON(res, 404, { error: 'Not found' });
  }

  trackTunnels(main);
  main.on('upgrade', (req, socket, head) => {
    if (isProxyHost(req)) vhost.onUpgrade(req, socket, head); else socket.destroy();
  });

  // The same thing on a port of its own, for browsers that do not resolve app.localhost.
  let proxy = null;
  if (config.proxyPort || (config.proxyPort === 0 && config.enableProxy)) {
    proxy = trackTunnels(http.createServer(guard(async (req, res) => {
      if (!(await studioOnAppOrigin(req, res))) await vhost.onRequest(req, res);
    })));
    proxy.on('upgrade', vhost.onUpgrade);
  }
  let shopServer = null;

  return {
    hub, state, settings, config, main, proxy, wire,
    async start() {
      config.port = await listen(main, config.port, config.host);
      if (proxy) config.proxyPort = await listen(proxy, config.proxyPort, config.host);
      if (config.shopPort || config.enableShop) {
        shopServer = await startShop({ port: config.shopPort, host: config.host, build: config.shopBuild, chat: chatConfig, log: shopLog });
        const actual = shopServer.address().port;
        // The default proxy target follows the shop to whichever port it actually got.
        if (!config.targetExplicit) { state.target = `http://127.0.0.1:${actual}`; state.targetLabel = `http://localhost:${actual}`; }
        config.shopPort = actual;
      }
      return this;
    },
    async stop() {
      hub.close();
      await Promise.all([close(main), close(proxy), close(shopServer)]);
    }
  };
}
