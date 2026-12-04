// The wire: what a service said over HTTP, described the same way as what a page shows.
//
// A page is a tree of elements with names and text. So is a JSON body:
//
//   { "order": { "id": 1042, "total": 270 }, "items": [ { "name": "Masala Chai", "qty": 2 } ] }
//
//   "order.total"      a field that shows 270
//   "items"            a list of one item
//   "items[0].name"    a field that shows "Masala Chai", inside the item called Masala Chai
//
// Projected like this, "the order total should be 270", "there should be one item" and "the
// first item should be Masala Chai" are resolved and judged by exactly the code that judges a
// web page. Nothing here decides a verdict; it only describes.

import { describeCall } from './services.js';

/** Every element that comes from the wire has an id starting with this. */
export const WIRE = '~';
export const isWireId = (eid) => typeof eid === 'string' && eid.charCodeAt(0) === 126;

const MAX_NODES = 600;
const MAX_ITEMS = 100;
const MAX_DEPTH = 10;
const MAX_TEXT = 600;
const MAX_SUMMARY = 400;

const STATUS_TEXT = {
  __proto__: null,
  200: 'OK', 201: 'Created', 202: 'Accepted', 204: 'No Content', 301: 'Moved Permanently', 302: 'Found', 303: 'See Other',
  304: 'Not Modified', 307: 'Temporary Redirect', 308: 'Permanent Redirect', 400: 'Bad Request', 401: 'Unauthorized',
  402: 'Payment Required', 403: 'Forbidden', 404: 'Not Found', 405: 'Method Not Allowed', 406: 'Not Acceptable',
  408: 'Request Timeout', 409: 'Conflict', 410: 'Gone', 413: 'Payload Too Large', 415: 'Unsupported Media Type',
  422: 'Unprocessable Entity', 429: 'Too Many Requests', 500: 'Internal Server Error', 501: 'Not Implemented',
  502: 'Bad Gateway', 503: 'Service Unavailable', 504: 'Gateway Timeout'
};
export const statusText = (code) => STATUS_TEXT[code] || '';

const clip = (s, n) => { const t = String(s); return t.length > n ? t.slice(0, n - 1) + '…' : t; };
const squash = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
const keyWords = (k) => String(k).replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);

// ---------------------------------------------------------------------------
// Bodies
// ---------------------------------------------------------------------------

function setPath(obj, key, value) {
  // "a[b][c]" and "a[]" as form libraries write nested fields.
  const parts = key.split(/\[|\]\[|\]/).filter((p, i, all) => !(p === '' && i === all.length - 1));
  if (parts.length === 1 || !/\[/.test(key)) {
    if (key in obj) obj[key] = [].concat(obj[key], value); else obj[key] = value;
    return;
  }
  let at = obj;
  for (let i = 0; i < parts.length - 1; i++) {
    const p = parts[i] === '' ? String(Object.keys(at).length) : parts[i];
    if (typeof at[p] !== 'object' || at[p] === null) at[p] = {};
    at = at[p];
  }
  const last = parts[parts.length - 1];
  if (last === '') at[String(Object.keys(at).length)] = value; else at[last] = value;
}

function formToObject(text) {
  const out = {};
  let params;
  try { params = new URLSearchParams(text); } catch { return out; }
  for (const [k, raw] of params) {
    if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
    let v = raw;
    // Slack and others put JSON inside a form field ("payload", "blocks", "attachments").
    if (/^\s*[[{]/.test(raw)) { try { v = JSON.parse(raw); } catch { v = raw; } }
    setPath(out, k, v);
  }
  return out;
}

/**
 * Read a request or response body.
 * @returns {{ kind: 'json'|'form'|'text'|'empty', value: any }}
 */
export function parseBody(raw, type) {
  if (raw === null || raw === undefined) return { kind: 'empty', value: undefined };
  const text = typeof raw === 'string' ? raw : String(raw);
  if (!text.trim()) return { kind: 'empty', value: undefined };
  const ct = String(type || '').toLowerCase();
  const form = /x-www-form-urlencoded/.test(ct);
  if (!form && (/json/.test(ct) || /^\s*[[{]/.test(text))) {
    try { return { kind: 'json', value: JSON.parse(text) }; } catch { /* not JSON after all */ }
  }
  if (form || (!ct && /^[^\s=&{}[\]<>"]+=[^&\s]*(?:&[^\s=&]+=[^&\s]*)*$/.test(text.trim()))) return { kind: 'form', value: formToObject(text) };
  return { kind: 'text', value: text };
}

const SECRET_WORDS = new Set(['password', 'passwd', 'passphrase', 'pwd', 'secret', 'token', 'tokens', 'apikey', 'authorization', 'credential', 'credentials', 'signature', 'cvv', 'cvc', 'ssn', 'otp']);
const NOT_SECRET_LAST = new Set(['type', 'expires', 'expiry', 'expiration', 'in', 'at', 'ttl', 'count', 'length', 'url', 'uri', 'name', 'hint', 'policy', 'required', 'enabled', 'strength', 'field', 'label', 'id', 'error', 'status', 'valid', 'present']);
export const MASK = '•••';

/** Is this the name of something that should never be written into a recording? */
export function isSecretKey(key) {
  const w = keyWords(key);
  if (!w.length || NOT_SECRET_LAST.has(w[w.length - 1])) return false;
  if (w.some((x) => SECRET_WORDS.has(x))) return true;
  const joined = w.join(' ');
  return /\b(?:api key|private key|secret key|access key|card number|client secret)\b/.test(joined);
}

/** A copy of a parsed body with passwords, tokens and keys replaced by dots. */
export function maskSecrets(value, depth = 0) {
  if (value === null || typeof value !== 'object' || depth > MAX_DEPTH) return value;
  if (Array.isArray(value)) return value.map((v) => maskSecrets(v, depth + 1));
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    if (k === '__proto__') continue;
    if (isSecretKey(k) && v !== null && v !== '' && typeof v !== 'boolean') out[k] = typeof v === 'object' ? MASK : MASK;
    else out[k] = maskSecrets(v, depth + 1);
  }
  return out;
}

const SECRET_HEADER = /^(?:authorization|proxy-authorization|cookie|set-cookie|x-api-key|x-auth-token|x-csrf-token|x-xsrf-token|x-slack-signature|stripe-signature|x-hub-signature(?:-256)?|x-twilio-signature|x-amz-security-token|api-key)$/i;

/** Headers worth keeping, with credentials replaced by dots. */
export function maskHeaders(headers) {
  const out = {};
  for (const [name, raw] of Object.entries(headers || {})) {
    const k = String(name).toLowerCase();
    const v = Array.isArray(raw) ? raw.join(', ') : String(raw ?? '');
    if (!v) continue;
    if (k === 'set-cookie') out[k] = [].concat(raw).map((c) => String(c).replace(/^([^=;]+)=[^;]*/, `$1=${MASK}`)).join(', ');
    else if (k === 'authorization' || k === 'proxy-authorization') out[k] = v.replace(/^(\w+)\s+.+$/, `$1 ${MASK}`).replace(/^[^\s]+$/, MASK);
    else if (SECRET_HEADER.test(k)) out[k] = MASK;
    else out[k] = clip(v, 300);
  }
  return out;
}

const MESSAGE_KEYS = ['message', 'error_description', 'detail', 'title', 'reason', 'msg', 'description', 'error_message', 'errorMessage', 'statusMessage'];

/** The words a failed response gives as its reason, and where they are. Returns { text, path } or null. */
export function errorMessage(value) {
  if (typeof value === 'string') return value.trim() ? { text: clip(squash(value), 300), path: '' } : null;
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const str = (v) => (typeof v === 'string' && v.trim() ? clip(squash(v), 300) : null);
  if (str(value.error)) return { text: str(value.error), path: 'error' };
  if (value.error && typeof value.error === 'object' && !Array.isArray(value.error)) {
    for (const k of MESSAGE_KEYS) if (str(value.error[k])) return { text: str(value.error[k]), path: `error.${k}` };
    if (str(value.error.code)) return { text: str(value.error.code), path: 'error.code' };
  }
  if (Array.isArray(value.errors) && value.errors.length) {
    const first = value.errors[0];
    if (str(first)) return { text: str(first), path: 'errors[0]' };
    if (first && typeof first === 'object') for (const k of MESSAGE_KEYS) if (str(first[k])) return { text: str(first[k]), path: `errors[0].${k}` };
  }
  // FastAPI: { "detail": [ { "msg": "field required", "loc": [...] } ] }
  if (Array.isArray(value.detail) && value.detail[0] && typeof value.detail[0] === 'object' && str(value.detail[0].msg)) return { text: str(value.detail[0].msg), path: 'detail[0].msg' };
  for (const k of MESSAGE_KEYS) if (str(value[k])) return { text: str(value[k]), path: k };
  return null;
}

/**
 * A response that arrived with a success status but says in its body that it failed:
 * Slack's { ok: false, error: "channel_not_found" }, GraphQL's { errors: [...] }.
 * @returns {string|null} what the body says, in words
 */
export function softFailure(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const msg = errorMessage(value);
  const why = msg ? `: ${msg.text}` : '';
  if (value.ok === false) return `the body says ok is false${why}`;
  if (value.success === false) return `the body says success is false${why}`;
  if (typeof value.status === 'string' && /^(?:error|fail|failed|failure)$/i.test(value.status)) return `the body says status is "${value.status}"${why}`;
  if (Array.isArray(value.errors) && value.errors.length) return `the body lists ${value.errors.length === 1 ? 'an error' : `${value.errors.length} errors`}${why}`;
  if (value.error && (typeof value.error === 'string' || typeof value.error === 'object') && value.data == null && value.result == null && value.ok !== true && value.success !== true) return `the body carries an error${why}`;
  return null;
}

// ---------------------------------------------------------------------------
// Projection
// ---------------------------------------------------------------------------

const LABEL_KEYS = ['name', 'title', 'label', 'display_name', 'displayName', 'full_name', 'fullName', 'username', 'email', 'subject', 'slug', 'code', 'sku', 'key', 'id', 'uuid', '_id'];

function labelOfItem(v) {
  if (v === null || typeof v !== 'object' || Array.isArray(v)) return '';
  for (const k of LABEL_KEYS) {
    const x = v[k];
    if ((typeof x === 'string' && x.trim()) || typeof x === 'number') return clip(squash(x), 60);
  }
  return '';
}

function summarize(value, limit = MAX_SUMMARY) {
  const parts = [];
  let size = 0;
  const push = (s) => { if (size > limit) return; const t = squash(s); if (!t) return; parts.push(t); size += t.length + 1; };
  const visit = (v, depth) => {
    if (size > limit || v === null || v === undefined || depth > 5) return;
    if (typeof v !== 'object') { push(String(v)); return; }
    if (Array.isArray(v)) { for (const x of v.slice(0, 40)) visit(x, depth + 1); return; }
    for (const [k, x] of Object.entries(v)) {
      if (x === null || x === undefined || x === '') continue;
      if (typeof x === 'object' && !Object.keys(x).length) continue;
      push(k);
      visit(x, depth + 1);
    }
  };
  visit(value, 0);
  return clip(parts.join(' '), limit);
}

const singular = (w) => {
  const s = String(w).toLowerCase();
  if (/ies$/.test(s)) return s.slice(0, -3) + 'y';
  if (/(?:ses|xes|zes|ches|shes)$/.test(s)) return s.slice(0, -2);
  if (/s$/.test(s) && !/ss$/.test(s)) return s.slice(0, -1);
  return s;
};

const GENERIC_LIST = 'list array collection results items entries records rows elements objects';
const GENERIC_ITEM = 'item entry record result row element object';

/**
 * Walk a parsed body into element descriptions.
 * @param {any} value
 * @param {object} o
 *   ns        id namespace, e.g. "~in" or "~o3"
 *   prefix    path prefix for ids and names ("reply" for what a third party answered)
 *   root      description of the root node (merged in)
 *   parent    eid the root hangs under
 *   as        (path) => how to refer to a field in a sentence
 *   where     words for where this lives, added to every node's context ("user", "Slack chat.postMessage")
 *   meta      copied onto every node as `wire`
 *   y         first row of the synthetic layout (reading order)
 */
function walkBody(value, o) {
  const out = [];
  let y = o.y || 0;
  const arraysAtTop = value && typeof value === 'object' && !Array.isArray(value) ? Object.values(value).filter(Array.isArray).length : 0;

  const visit = (v, path, key, parent, depth, ctx, inList) => {
    if (out.length >= MAX_NODES || depth > MAX_DEPTH) return null;
    const full = o.prefix ? (path ? `${o.prefix}.${path}` : o.prefix) : path;
    const isRoot = path === '';
    const d = { eid: `${o.ns}:${full || '$'}`, vis: 1, wire: o.meta, name: full || 'response', box: [depth * 16, y * 22, 240, 20] };
    y += 1;
    if (parent) d.p = parent;
    if (key !== undefined && key !== null) d.key = String(key);
    if (ctx) d.ctx = clip(ctx, 90);
    if (o.as) d.as = o.as(full, d);
    if (isRoot && o.root) Object.assign(d, o.root);
    out.push(d);

    if (Array.isArray(v)) {
      d.tag = d.tag || 'list';
      d.role = 'list';
      d.jt = 'array';
      d.count = v.length;
      d.text = summarize(v);
      const one = key !== undefined && key !== null && !/^\d+$/.test(String(key)) ? singular(key) : (o.itemNoun || '');
      // "results", "entries": said of the list a response is mainly about.
      if (isRoot || (depth === 1 && arraysAtTop === 1)) d.aka = [d.aka, GENERIC_LIST, isRoot ? o.listNoun : ''].filter(Boolean).join(' ');
      const where = [ctx, isRoot ? '' : keyWords(key).join(' ')].filter(Boolean).join(' › ');
      v.slice(0, MAX_ITEMS).forEach((x, i) => {
        const child = visit(x, `${path}[${i}]`, i, d.eid, depth + 1, where, { noun: one, generic: isRoot || (depth === 1 && arraysAtTop === 1) });
        // Each one is "a user", "a role": the same kind of thing as its neighbours, not "0" and "1".
        if (child) { child.key = one || ''; child.index = i; }
      });
      return d;
    }
    if (v !== null && typeof v === 'object') {
      d.tag = d.tag || (inList ? 'item' : 'object');
      d.jt = 'object';
      d.text = summarize(v);
      const label = labelOfItem(v);
      if (inList) {
        d.role = 'listitem';
        d.aka = [d.aka, inList.noun, inList.generic ? GENERIC_ITEM : ''].filter(Boolean).join(' ');
        if (label) d.ilabel = label;
      }
      // What the fields inside answer to: the object's key, and for a list item its own name.
      const own = isRoot ? '' : (inList ? [inList.noun, label].filter(Boolean).join(' ') : keyWords(key).join(' '));
      const where = [ctx, own].filter(Boolean).join(' › ');
      for (const [k, x] of Object.entries(v)) {
        if (k === '__proto__') continue;
        visit(x, path ? `${path}.${k}` : k, k, d.eid, depth + 1, where, null);
      }
      return d;
    }
    d.tag = d.tag || (inList ? 'item' : 'field');
    if (inList) { d.role = 'listitem'; d.aka = [d.aka, inList.noun].filter(Boolean).join(' '); }
    d.jt = v === null || v === undefined ? 'null' : typeof v;
    d.text = v === null || v === undefined ? '' : clip(typeof v === 'string' ? v : String(v), MAX_TEXT);
    if (v === MASK) d.masked = true;
    return d;
  };

  const root = visit(value, '', undefined, o.parent, o.depth || 0, o.where || '', null);
  return { els: out, root, y };
}

/** The last word of a path that is a noun, not an id: "/api/v2/users/42/orders" -> "orders". */
export function resourceOf(urlPath) {
  const segs = String(urlPath || '').split('?')[0].split('/').filter(Boolean);
  for (let i = segs.length - 1; i >= 0; i--) {
    const s = segs[i];
    if (/^[\d-]+$/.test(s) || /^[0-9a-f]{8,}$/i.test(s) || /^v\d+$/i.test(s) || /^(?:api|rest|graphql)$/i.test(s) || s.length > 40) continue;
    if (/[a-z]/i.test(s)) return decodeURIComponent(s).replace(/\.(?:json|xml)$/i, '');
  }
  return '';
}

const SHOWN_HEADERS = /^(?:content-type|location|set-cookie|cache-control|www-authenticate|retry-after|etag|content-disposition|allow|link|access-control-allow-origin|access-control-allow-credentials|content-language|x-[\w-]+|ratelimit-[\w-]+)$/;
const DULL_HEADERS = /^(?:x-powered-by|x-content-type-options|x-xss-protection|x-frame-options|x-dns-prefetch-control|x-download-options|x-permitted-cross-domain-policies|x-accel-buffering)$/;

function mark(list, path, ns, prefix, change) {
  const full = prefix ? (path ? `${prefix}.${path}` : prefix) : path;
  const d = list.find((e) => e.eid === `${ns}:${full || '$'}`);
  if (d) Object.assign(d, change);
  return d || null;
}

/**
 * The response to a request the tester sent to the service.
 * @param {object} x  { id, method, url, status, resBody, resType, resHeaders, soft, error }
 * @returns {object[]} element descriptions, root first
 */
export function projectResponse(x) {
  const ns = `${WIRE}in`;
  const meta = { x: x.id, dir: 'in', part: 'body' };
  const body = parseBody(x.resBody, x.resType || (x.resHeaders && x.resHeaders['content-type']));
  const value = body.kind === 'empty' ? undefined : body.value;
  const noun = resourceOf(x.url);
  const failed = Boolean(x.error) || x.status >= 400 || x.status === 0 || Boolean(x.soft);
  const rootAka = `body payload result reply answer output json ${noun} ${noun ? singular(noun) : ''}`;
  const { els, root, y } = walkBody(value === undefined ? null : value, {
    ns, meta, y: 0,
    // Every field answers to "the response ..." and to what the endpoint returns ("the user ...").
    where: ['response', noun ? singular(noun) : ''].filter(Boolean).join(' '),
    listNoun: noun,
    itemNoun: noun ? singular(noun) : '',
    as: (p) => (p ? `"${p}"` : 'the response'),
    root: { tag: 'response', role: 'region', name: 'response', aka: rootAka, ctx: undefined }
  });
  if (value === undefined) { root.text = ''; root.jt = 'empty'; }
  if (body.kind === 'text') root.jt = 'text';
  root.status = x.status;
  let row = y;

  // What it gives as its reason when it failed; what it says when it worked.
  const msg = value !== undefined ? errorMessage(value) : null;
  if (failed) {
    const leaf = msg && msg.path ? mark(els, msg.path, ns, '', { kinds: ['error'], role: 'alert' }) : null;
    if (!leaf) {
      const text = x.error ? `no response (${x.error})` : (msg && msg.text) || [x.status, statusText(x.status)].filter(Boolean).join(' ');
      els.push({ eid: `${ns}:#error`, p: root.eid, vis: 1, wire: { ...meta, part: 'status' }, tag: 'status', role: 'alert', kinds: ['error'], name: 'error', text, as: 'the response', box: [0, (row++) * 22, 240, 20] });
    }
  } else if (msg && msg.path && /^(?:message|msg|detail|description|statusMessage)$/.test(msg.path)) {
    mark(els, msg.path, ns, '', { kinds: ['toast'], role: 'status' });
  }

  for (const [k, v] of Object.entries(x.resHeaders || {})) {
    if (!SHOWN_HEADERS.test(k) || DULL_HEADERS.test(k) || els.length >= MAX_NODES) continue;
    els.push({
      eid: `${ns}:#h:${k}`, p: root.eid, vis: 1, wire: { ...meta, part: 'head' }, tag: 'header', name: `${k} header`, key: k,
      aka: keyWords(k.replace(/^x-/, '')).join(' '), text: clip(v, 300), as: `the "${k}" header`, box: [16, (row++) * 22, 240, 20]
    });
  }
  return els;
}

/** A dotted path into a parsed body: "blocks[0].text.text". */
export function pick(value, path) {
  let at = value;
  for (const part of String(path).split(/\.|\[(\d+)\]/).filter((p) => p !== undefined && p !== '')) {
    if (at === null || at === undefined) return undefined;
    at = at[part];
  }
  return at;
}

/**
 * A call the service made to something else (Slack, a payment provider, another service).
 * What it sent is the main thing; what it was told in reply hangs underneath.
 * @param {object} x  { id, seq, host, label, method, url, status, reqBody, reqType, resBody, resType, soft, error }
 */
export function projectCall(x) {
  const ns = `${WIRE}o${x.seq}`;
  let path = '';
  try { path = new URL(x.url, 'http://x').pathname; } catch { path = String(x.url || ''); }
  const info = describeCall({ host: x.host, path, label: x.label });
  const endpoint = path.split('/').filter(Boolean).slice(-2).join('/').replace(/^api\//, '') || '/';
  const what = `${info.peer} ${endpoint}`;
  const meta = { x: x.id, dir: 'out', part: 'sent', peer: info.peer };
  const y0 = 100000 + x.seq * 2000;
  const sent = parseBody(x.reqBody, x.reqType);
  // A GET carries what it sends in its query string.
  let sentValue = sent.kind === 'empty' ? undefined : sent.value;
  if (sentValue === undefined) {
    try { const q = Object.fromEntries(new URL(x.url, 'http://x').searchParams); if (Object.keys(q).length) sentValue = maskSecrets(q); } catch { /* no query */ }
  }
  const words = info.words.join(' ');
  const { els, root, y } = walkBody(sentValue === undefined ? null : sentValue, {
    ns, meta, y: y0, where: `${info.peer} ${endpoint} ${info.noun}`.trim(),
    as: (p) => (p ? `"${p}" sent to ${info.peer}` : `the call to ${what}`),
    root: { tag: 'call', role: 'region', name: what, aka: `call request payload ${words}`, ctx: undefined }
  });
  root.peer = info.peer;
  if (sentValue === undefined) { root.text = ''; root.jt = 'empty'; }
  for (const d of els) if (d.key && info.minor.includes(d.key) && d.p === root.eid) d.minor = true;
  let row = y;

  // The words a person will read on the other side: the message, the email, the SMS.
  if (info.message && sentValue !== undefined) {
    let text = '';
    for (const p of info.text) { const v = pick(sentValue, p); if (typeof v === 'string' && v.trim()) { text = v; break; } }
    let to = '';
    for (const p of info.to) { const v = pick(sentValue, p); if (typeof v === 'string' || typeof v === 'number') { to = String(v); break; } }
    // Refused by the other side, it reached nobody: it was sent, not delivered.
    const refused = x.error ? `no response (${x.error})` : x.soft ? x.soft.replace(/^the body says /, '') : x.status >= 400 || x.status === 0 ? [x.status, statusText(x.status)].filter(Boolean).join(' ') : '';
    els.push({
      eid: `${ns}:#message`, p: root.eid, vis: 1, wire: { ...meta, part: 'message' }, tag: 'message', role: 'status', kinds: ['toast'], failed: refused || undefined,
      name: `${info.peer} ${info.noun}`, aka: words, text: clip(text, MAX_TEXT), to: to || undefined, ctx: to ? `${info.peer} › ${to}` : info.peer,
      as: `the ${info.noun} sent to ${info.peer}`, box: [16, (row++) * 22, 240, 20]
    });
  }

  // What the other side answered.
  const reply = parseBody(x.resBody, x.resType);
  const replyValue = reply.kind === 'empty' ? undefined : reply.value;
  const failed = Boolean(x.error) || x.status >= 400 || x.status === 0 || Boolean(x.soft);
  if (replyValue !== undefined && typeof replyValue === 'object') {
    const r = walkBody(replyValue, {
      ns, meta: { ...meta, part: 'reply' }, y: row, prefix: 'reply', parent: root.eid, depth: 1,
      where: `${info.peer} reply`, as: (p) => (p === 'reply' ? `${info.peer}'s reply` : `"${p.replace(/^reply\./, '')}" in ${info.peer}'s reply`),
      root: { tag: 'reply', role: 'region', name: 'reply', aka: 'response answer result', key: 'reply' }
    });
    els.push(...r.els);
    row = r.y;
  }
  if (failed) {
    const msg = replyValue !== undefined ? errorMessage(replyValue) : null;
    const leaf = msg && msg.path ? mark(els, msg.path, ns, 'reply', { kinds: ['error'], role: 'alert' }) : null;
    if (!leaf) {
      const text = x.error ? `no response (${x.error})` : (msg && msg.text) || [x.status, statusText(x.status)].filter(Boolean).join(' ');
      els.push({ eid: `${ns}:#error`, p: root.eid, vis: 1, wire: { ...meta, part: 'status' }, tag: 'status', role: 'alert', kinds: ['error'], name: `${info.peer} error`, aka: words, text, as: `${info.peer}'s reply`, ctx: info.peer, box: [16, (row++) * 22, 240, 20] });
    }
  }
  return els;
}

/**
 * Something another system reported about itself: a job that ran, a row that was written, an
 * email that was queued. Any JSON object with a name.
 * @param {object} o  { id, seq, name, data }
 */
export function projectObservation(o) {
  const ns = `${WIRE}e${o.seq}`;
  const name = squash(o.name || 'event');
  const meta = { x: o.id, dir: 'event', part: 'sent', peer: name };
  const { els, root } = walkBody(o.data === undefined ? null : o.data, {
    ns, meta, y: 300000 + o.seq * 2000, where: keyWords(name).join(' '),
    as: (p) => (p ? `"${p}" of ${name}` : `the ${name} event`),
    root: { tag: 'event', role: 'region', name, aka: 'event observation', ctx: undefined }
  });
  if (o.data === undefined || o.data === null) { root.text = ''; root.jt = 'empty'; }
  return els;
}

/** What the request was, as the "element" an action is performed on. */
export function requestElement(x) {
  let path = String(x.url || '/');
  try { const u = new URL(path, 'http://x'); path = u.pathname + u.search; } catch { /* keep as given */ }
  return { eid: `${WIRE}req:${x.id}`, tag: 'request', name: `${x.method || 'GET'} ${clip(path, 80)}`, text: '', vis: 1 };
}
