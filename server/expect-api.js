// Endpoints the in-page recorder talks to. They live under /__expect__/ on whichever origin
// the app under test is served from (the studio itself, or the proxy port), so the recorder
// never needs cross-origin access. CORS is open for the one-line-snippet mode.

import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from './config.js';
import { CORS, send, sendJSON, readJSON } from './http.js';

const RECORDER = path.join(ROOT, 'recorder', 'expect-recorder.js');

/** @returns {Promise<boolean>} whether the request was for a recorder endpoint */
export async function handleExpect(req, res, { hub, settings }) {
  const url = new URL(req.url, 'http://expect.local');
  if (!url.pathname.startsWith('/__expect__/')) return false;
  const route = url.pathname.slice('/__expect__/'.length);

  if (req.method === 'OPTIONS') { send(res, 204, '', CORS); return true; }

  if (route === 'recorder.js') {
    let body;
    try { body = fs.readFileSync(RECORDER); } catch { send(res, 500, '/* recorder missing */', { 'content-type': 'text/javascript' }); return true; }
    send(res, 200, body, { 'content-type': 'text/javascript; charset=utf-8', ...CORS });
    return true;
  }

  if (route === 'state') {
    const s = hub.active;
    sendJSON(res, 200, {
      recording: Boolean(s),
      session: s ? s.id : null,
      token: s ? s.token : null,
      startedAt: s ? s.startedAt : null,
      config: settings ? settings.recorder : {}
    }, CORS);
    return true;
  }

  if (route === 'events' && req.method === 'POST') {
    const body = await readJSON(req);
    hub.addEvents(String(body.session || ''), body);
    send(res, 204, '', CORS);
    return true;
  }

  if (route === 'utter' && req.method === 'POST') {
    const body = await readJSON(req, 512 * 1024);
    const id = String(body.session || '');
    const u = hub.addUtterance(id, body);
    if (!u) { sendJSON(res, 400, { error: 'No such recording, or nothing was said' }, CORS); return true; }
    sendJSON(res, 200, hub.utteranceResult(id, u.id), CORS);
    return true;
  }

  if (route === 'verdict') {
    const id = url.searchParams.get('session') || '';
    if (!hub.get(id)) { sendJSON(res, 404, { error: 'No such recording' }, CORS); return true; }
    sendJSON(res, 200, hub.utteranceResult(id, url.searchParams.get('u') || ''), CORS);
    return true;
  }

  sendJSON(res, 404, { error: 'Unknown recorder endpoint' }, CORS);
  return true;
}
