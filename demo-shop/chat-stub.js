// Kettle: a stand-in for the team's chat service, so the demo needs no account anywhere.
//
// It answers the way Slack's Web API does in the ways that matter for testing. In particular,
// a message to a channel that does not exist comes back 200 with { ok: false }, not as an HTTP
// error - which is exactly why integrations fail without anyone noticing.

function readJson(req) {
  return new Promise((resolve) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => { size += c.length; if (size < 100000) chunks.push(c); });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      if (/x-www-form-urlencoded/.test(String(req.headers['content-type'] || ''))) { resolve(Object.fromEntries(new URLSearchParams(raw))); return; }
      try { resolve(JSON.parse(raw || '{}')); } catch { resolve({}); }
    });
    req.on('error', () => resolve({}));
  });
}

function json(res, status, value) {
  const body = JSON.stringify(value);
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'content-length': Buffer.byteLength(body) });
  res.end(body);
}

/**
 * @param {{ basePath?: string, channels?: string[] }} options
 * @returns {(req, res) => Promise<boolean>} a handler that answers true when the request was for the chat service
 */
export function createChat({ basePath = '', channels = ['#kitchen', '#general'] } = {}) {
  const known = new Set(channels);
  const history = new Map(channels.map((c) => [c, []]));
  let ts = 1733300000;

  return async function handle(req, res) {
    const url = new URL(req.url, 'http://chat.local');
    if (basePath && !url.pathname.startsWith(basePath + '/')) return false;
    const route = url.pathname.slice(basePath.length);

    if (route === '/api/chat.postMessage' && req.method === 'POST') {
      const body = await readJson(req);
      if (!/^Bearer xoxb-/.test(String(req.headers.authorization || ''))) { json(res, 200, { ok: false, error: 'not_authed' }); return true; }
      if (!known.has(body.channel)) { json(res, 200, { ok: false, error: 'channel_not_found' }); return true; }
      if (!String(body.text || '').trim()) { json(res, 200, { ok: false, error: 'no_text' }); return true; }
      ts += 1;
      const message = { ts: `${ts}.000100`, text: String(body.text), user: 'tapri-bot' };
      const list = history.get(body.channel);
      list.push(message);
      if (list.length > 50) list.shift();
      json(res, 200, { ok: true, channel: body.channel, ts: message.ts, message });
      return true;
    }
    if (route === '/api/conversations.history' && req.method === 'GET') {
      const channel = url.searchParams.get('channel') || '';
      if (!known.has(channel)) json(res, 200, { ok: false, error: 'channel_not_found' });
      else json(res, 200, { ok: true, messages: [...history.get(channel)].reverse() });
      return true;
    }
    if (route === '/api/conversations.list' && req.method === 'GET') {
      json(res, 200, { ok: true, channels: [...known].map((name) => ({ name, messages: history.get(name).length })) });
      return true;
    }
    if (route === '/api/auth.test') { json(res, 200, { ok: true, team: 'Tapri', user: 'tapri-bot' }); return true; }
    json(res, 404, { ok: false, error: 'unknown_method' });
    return true;
  };
}
