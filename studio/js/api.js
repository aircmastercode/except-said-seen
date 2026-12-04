// Calls to the EXPECT server.

// While recording an app through the proxy, the studio is loaded from the app's own origin,
// where everything of EXPECT's lives under /__expect__/ (see server/app.js).
export const MOUNT = location.pathname.startsWith('/__expect__/studio') ? '/__expect__' : '';

async function request(method, path, body) {
  const res = await fetch(MOUNT + path, {
    method,
    headers: body === undefined ? undefined : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  const type = res.headers.get('content-type') || '';
  const data = type.includes('json') ? await res.json().catch(() => ({})) : await res.text();
  if (!res.ok) throw new Error((data && data.error) || `Request failed (${res.status})`);
  return data;
}

export const api = {
  status: () => request('GET', '/api/status'),
  sessions: () => request('GET', '/api/sessions').then((d) => d.sessions),
  session: (id) => request('GET', `/api/sessions/${id}`),
  create: (body) => request('POST', '/api/sessions', { ...body, t: Date.now() }),
  stop: (id) => request('POST', `/api/sessions/${id}/stop`, { t: Date.now() }),
  remove: (id) => request('DELETE', `/api/sessions/${id}`),
  say: (id, text, source = 'typed') => request('POST', `/api/sessions/${id}/utterances`, { text, t1: Date.now(), sentAt: Date.now(), source }),
  edit: (id, uid, text) => request('PATCH', `/api/sessions/${id}/utterances/${uid}`, { text }),
  unsay: (id, uid) => request('DELETE', `/api/sessions/${id}/utterances/${uid}`),
  markdown: (id) => request('GET', `/api/sessions/${id}/report.md`),
  playwright: (id) => request('GET', `/api/sessions/${id}/test.spec.ts`),
  sessionJson: (id) => request('GET', `/api/sessions/${id}/session.json`),
  demoScript: (kind) => request('GET', `/api/demo-script${kind ? `?kind=${kind}` : ''}`),
  /** Send a recorded service's requests again and say the same things: a new recording. */
  rerun: (id, body) => request('POST', `/api/sessions/${id}/rerun`, body || {}),
  xray: (which) => request('GET', `/api/xray?which=${which}`),
  scan: (source) => request('POST', '/api/xray', { source }),
  unscan: () => request('DELETE', '/api/xray'),
  shopBuild: (build) => request('POST', '/shop/api/build', { build }),
  getShopBuild: () => request('GET', '/shop/api/build')
};

/** Live updates for one recording. Returns a function that closes the stream. */
export function openStream(id, onSession, onError) {
  const es = new EventSource(`${MOUNT}/api/sessions/${id}/stream`);
  es.addEventListener('session', (e) => {
    try { onSession(JSON.parse(e.data)); } catch { /* ignore a malformed frame */ }
  });
  es.onerror = () => { if (onError) onError(); };
  return () => es.close();
}
