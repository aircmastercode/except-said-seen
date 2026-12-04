// Judging what was said about a service rather than a page.
//
// Most of it needs nothing special: a response is projected into elements (see wire.js) and the
// ordinary evaluators read it. This file holds what is different about the wire:
//
//   - "the status should be 201" is the HTTP status unless the body has a status of its own
//   - "it should succeed" is decided by the answer to the request, and by what the calls it set
//     off came back with (a Slack call that answers 200 with ok: false did not succeed)
//   - "the user should be active" reads a field of the user, not a state of an element
//   - "before" is the last time the same field was seen, which is not always the last response
//   - a field can be asked what it is: a number, a date, an email address
//
// Everything here takes the same (expectation, scene) as evaluate.js and returns the same
// verdict shape. The helpers it shares with evaluate.js are passed in as `K`.

import { failedRequest, pathOf } from './world.js';
import { tokenize, stem, truncate, formatNumber, soleNumber, capitalize, joinList } from './text.js';
import { labelOf, shownText } from './describe.js';
import { statusText, MASK } from './wire.js';

const HTTP_WORDS = new Set(['status', 'code', 'http', 'response', 'statuscode']);

/** What the recording knows about the service side at the moment of judgement. */
export function wireOf(S) {
  const { world, frame } = S;
  if (!world.surfaces || !world.surfaces.has('wire')) return null;
  const inbound = world.net.filter((n) => n.dir === 'in' && n.t <= frame.tEval);
  let x = null;
  if (frame.trigger && frame.trigger.type === 'request') x = inbound.find((n) => n.id === frame.trigger.id) || null;
  else if (inbound.length) x = inbound[inbound.length - 1];
  const calls = world.net.filter((n) => n.dir === 'out' && n.t > frame.tBase && n.t <= (S.tWire ?? frame.tEval));
  return { only: world.wireOnly, x, calls, root: S.now.find((d) => d.eid === '~in:$') || null, waiting: Boolean(frame.trigger && frame.trigger.type === 'request' && !x) };
}

/** "POST /api/orders" for a request to the service; "POST Slack chat.postMessage" for a call out of it. */
export function wireLabel(n) {
  if (n.dir === 'out') {
    let p = '';
    try { p = new URL(n.url).pathname; } catch { p = pathOf(n.url); }
    const tail = p.split('/').filter(Boolean).slice(-2).join('/').replace(/^api\//, '');
    return `${n.method || 'GET'} ${n.peer || n.host || ''} ${truncate(tail, 50)}`.replace(/\s+/g, ' ').trim();
  }
  return `${n.method || 'GET'} ${truncate(pathOf(n.url), 70)}`;
}

/** "returned 404 Not Found", "returned 200, but the body says ok is false: channel_not_found". */
export function wireOutcome(n) {
  if (n.error) return `got no response (${truncate(n.error, 50)})`;
  if (n.pending) return 'had not finished';
  const text = statusText(n.status);
  return `returned ${n.status}${text && n.status >= 400 ? ` ${text}` : ''}${n.soft ? `, but ${n.soft}` : ''}`;
}

/** For the middle of a sentence: "came back 200 saying ok is false: channel_not_found". */
function softBrief(n) {
  const m = n.soft && !n.error ? /^the body (says|lists|carries) (.*)$/.exec(n.soft) : null;
  return m ? `came back ${n.status} ${m[1] === 'says' ? 'saying' : 'with'} ${m[2]}` : wireOutcome(n);
}

/** The words a request answers to when someone names it: its path, the service it went to, what kind of call it is. */
export function requestWords(n) {
  const out = new Set();
  let p = '';
  try { p = decodeURIComponent(n.dir === 'out' ? new URL(n.url).pathname : pathOf(n.url)); } catch { p = String(n.url || ''); }
  for (const w of tokenize(p)) out.add(stem(w));
  for (const w of n.words || []) out.add(stem(w));
  for (const w of tokenize(`${n.peer || ''} ${n.noun || ''} ${n.label || ''}`)) out.add(stem(w));
  return out;
}

/**
 * Which requests a sentence about "the request" means, on a recording that includes a service.
 * With nothing named it is the request the tester sent, not the calls it set off; a name
 * ("the Slack call", "the orders request") picks by path, service and kind of call.
 */
export function scopeRequests(e, S, reqs, sim) {
  const w = S.wire;
  if (!w) return null;
  const t = e.target;
  const named = t && ((t.tokens && t.tokens.length) || t.path);
  if (named && !t.path) {
    const want = t.tokens.map(stem);
    // "It should call Slack": the request the tester sent to /slack/events is not a call to Slack.
    const pool = /^(?:called|notCalled)$/.test(e.op) ? reqs.filter((n) => n.dir !== 'in') : reqs;
    return pool.filter((n) => { const have = requestWords(n); return want.every((q) => [...have].some((h) => sim(q, h) >= 0.9)); });
  }
  if (named) return null;                                   // a literal path: the ordinary matcher handles it
  if (e.op === 'none' || e.op === 'notCalled' || e.op === 'called') {
    // "No request should be sent", "a request should be sent": the tester's own request is the
    // action. What is meant is what the service did because of it.
    const out = reqs.filter((n) => n.dir === 'out');
    return w.only || out.length ? out : null;
  }
  if (e.op === 'allOk') return null;
  const mine = reqs.filter((n) => n.dir === 'in');
  if (w.x && mine.includes(w.x)) return [w.x];
  return mine.length ? mine : (w.only ? [] : null);
}

// ---------------------------------------------------------------------------
// Text
// ---------------------------------------------------------------------------

const isContainer = (d) => d.jt === 'object' || d.jt === 'array';

/** Everything a container holds, as words: keys and values, in order. */
export function deepText(d, S, limit = 20000) {
  if (!d.wire || !isContainer(d)) return shownText(d);
  const parts = [];
  let size = 0;
  const visit = (node) => {
    for (const c of S.scene.childrenOf(node)) {
      if (size > limit) return;
      if (c.wire && c.wire.part !== node.wire.part) continue;
      if (isContainer(c)) { if (c.key && !/^\d*$/.test(c.key) && c.role !== 'listitem') { parts.push(c.key); size += c.key.length; } visit(c); continue; }
      const text = shownText(c);
      if (c.key && c.role !== 'listitem') parts.push(c.key);
      if (text) { parts.push(text); size += text.length; }
    }
  };
  visit(d);
  return parts.join(' ');
}

/**
 * Checks that are about the wire before any element is looked for.
 * Returns a verdict, a changed expectation ({ redo }), or null to carry on as usual.
 */
export function textBeforeResolving(e, S, K) {
  const w = S.wire;
  if (!w) return null;
  const t = e.target;
  const words = t ? (t.allTokens || t.tokens || []) : [];
  const bare = !t || (t.deictic && !words.length);
  // "The status should be 201", "it should be 404": the HTTP status, unless the body has a
  // numeric status of its own to mean.
  if (e.valueType === 'number' && Number.isInteger(e.value) && e.value >= 100 && e.value <= 599 && /^(?:eq|ne)$/.test(e.op) && w.x) {
    const aboutStatus = bare || (words.length > 0 && words.every((q) => HTTP_WORDS.has(q)) && !t.scope);
    const own = S.now.some((d) => d.wire && d.wire.dir === 'in' && d.wire.part === 'body' && /^(?:status|code|statuscode|status_code)$/i.test(d.key || '') && soleNumber(shownText(d)) !== null);
    if (aboutStatus && (!own || bare)) return K.evalNetwork({ kind: 'network', op: 'status', value: e.value, negated: e.op === 'ne' || undefined, target: null }, S);
  }
  // "It should say order placed" was handled as words on the page; "it should be X" about a
  // response is about the response as a whole.
  if (bare && w.only && w.root && t && t.deictic) return { redo: { ...e, target: { phrase: 'response', tokens: ['response'], allTokens: ['response'], article: true } } };
  return null;
}

/** A value that was hidden when it was recorded cannot be compared. */
export function maskedVerdict(e, S, d, K) {
  if (!d.wire || !(d.masked || shownText(d) === MASK)) return null;
  return K.verdict('unverified', e.understood || '', `${capitalize(labelOf(d))} is a secret, so EXPECT recorded only that it is set, not what it is.`, { reason: 'masked', element: K.evidenceOf(d) });
}

/**
 * "The order should be delivered", "the user should be an admin": said of an object, it is
 * about one of its fields. Returns { ok, seen, el } or null when no field speaks to it.
 */
export function objectSays(d, value, S, K) {
  if (!d.wire || !isContainer(d)) return null;
  const want = K.canon(String(value)).replace(/^(?:an?|the) /, '');
  if (!want) return null;
  const kids = S.scene.childrenOf(d).filter((c) => c.wire && c.wire.part === d.wire.part);
  // A flag named for the word: { "delivered": true }, { "is_admin": false }.
  for (const c of kids) {
    if (c.jt !== 'boolean') continue;
    const key = tokenize(c.key || '').filter((x) => !/^(?:is|has|was|are)$/.test(x)).join(' ');
    if (key && (key === want || stem(key) === stem(want))) return { ok: shownText(c) === 'true', seen: `${labelOf(c)} is ${shownText(c)}`, el: c };
  }
  // A field that says the word: { "status": "delivered" }, { "role": "admin" }.
  const says = kids.filter((c) => !isContainer(c) && c.jt === 'string' && K.compareString(shownText(c), 'equals', want, true).ok);
  if (says.length) return { ok: true, seen: `${labelOf(says[0])} says "${truncate(shownText(says[0]), 60)}"`, el: says[0] };
  // Fields that hold this kind of word: say what they hold instead.
  const status = kids.find((c) => !isContainer(c) && /^(?:status|state|role|type|kind|stage|phase|plan|level|tier)$/i.test(c.key || ''));
  if (status) return { ok: false, seen: `${labelOf(status)} says "${truncate(shownText(status), 60)}"`, el: status };
  return null;
}

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------

const FLAG_FOR = {
  __proto__: null,
  active: ['active', 'enabled'], inactive: ['active', 'enabled'], enabled: ['enabled', 'active'], disabled: ['disabled'],
  checked: ['checked', 'selected', 'done', 'completed'], unchecked: ['checked', 'selected', 'done', 'completed'], selected: ['selected', 'chosen', 'default'],
  unselected: ['selected', 'chosen', 'default'], on: ['on', 'enabled', 'active'], off: ['on', 'enabled', 'active'], open: ['open'], closed: ['closed', 'open'],
  required: ['required', 'mandatory'], optional: ['required', 'optional', 'mandatory'], readonly: ['readonly', 'locked'], editable: ['editable', 'readonly', 'locked'],
  valid: ['valid'], invalid: ['valid', 'invalid'], busy: ['busy', 'loading', 'pending', 'processing'], idle: ['busy', 'loading', 'pending', 'processing'],
  visible: ['visible', 'hidden'], hidden: ['hidden', 'visible']
};
// Which of those flags mean the opposite of the state that was asked about.
const OPPOSES = { __proto__: null, inactive: ['active', 'enabled'], unchecked: ['checked', 'selected', 'done', 'completed'], unselected: ['selected', 'chosen', 'default'], off: ['on', 'enabled', 'active'], closed: ['open'], optional: ['required', 'mandatory'], editable: ['readonly', 'locked'], invalid: ['valid'], idle: ['busy', 'loading', 'pending', 'processing'], visible: ['hidden'], hidden: ['visible'], disabled: [] };

/**
 * "The user should be active": on the wire a state is a field. A flag with that name, or a
 * status that says the word. Returns a verdict, or null when nothing here speaks to it.
 */
export function stateOnWire(e, S, d, K) {
  if (!d.wire) return null;
  const word = e.word || e.op;
  const expected = `${labelOf(d)} is ${e.not ? 'not ' : ''}${word}`;
  const done = (holds, seen, el) => K.verdict(holds !== Boolean(e.not) ? 'match' : 'mismatch', expected, seen, {
    element: K.evidenceOf(el), assertion: { type: 'text', el, mode: holds !== Boolean(e.not) ? 'equals' : 'ne', value: shownText(el) }
  });
  // What was actually asked, with "not" taken back out: op is the state after negation.
  const asked = e.not ? (K.opposite[e.op] || e.op) : e.op;

  if (!isContainer(d)) {
    // A field on its own: a flag is true or false, anything else is read as words.
    if (d.jt === 'boolean') {
      const keyWords = tokenize(d.key || '');
      const flags = FLAG_FOR[asked] || [];
      const named = flags.find((f) => keyWords.includes(f));
      if (!named) return null;
      const on = shownText(d) === 'true';
      const holds = (OPPOSES[asked] || []).includes(named) ? !on : on;
      return done(holds, `${labelOf(d)} is ${shownText(d)}`, d);
    }
    if (d.jt === 'null' || d.jt === 'number') return null;
    return done(K.saysWord(shownText(d), word), `${labelOf(d)} says "${truncate(shownText(d), 60)}"`, d);
  }

  const kids = S.scene.childrenOf(d).filter((c) => c.wire && c.wire.part === d.wire.part && !isContainer(c));
  for (const flag of FLAG_FOR[asked] || []) {
    const c = kids.find((k) => k.jt === 'boolean' && tokenize(k.key || '').filter((x) => !/^(?:is|has|was)$/.test(x)).join('') === flag);
    if (!c) continue;
    const on = shownText(c) === 'true';
    const holds = (OPPOSES[asked] || []).includes(flag) ? !on : on;
    return done(holds, `${labelOf(c)} is ${shownText(c)}`, c);
  }
  const status = kids.find((c) => c.jt === 'string' && /^(?:status|state)$/i.test(c.key || '')) || kids.find((c) => c.jt === 'string' && K.saysWord(shownText(c), word));
  if (status) return done(K.saysWord(shownText(status), word), `${labelOf(status)} says "${truncate(shownText(status), 60)}"`, status);
  return K.verdict('unverified', expected, `${capitalize(labelOf(d))} has no field that says whether it is ${word}. Name the field instead, for example "the status should be ${word}".`, { reason: 'not-applicable', element: K.evidenceOf(d) });
}

/** "The response should be empty", "the tags should be empty", "last login should be null". */
export function emptinessOnWire(e, S, d, K) {
  if (!d.wire) return null;
  const lbl = labelOf(d);
  const expected = `${capitalize(lbl)} is ${e.op === 'empty' ? 'empty' : 'not empty'}`;
  let empty;
  let seen;
  if (d.jt === 'array') {
    const n = typeof d.count === 'number' ? d.count : S.scene.childrenOf(d).length;
    empty = n === 0;
    seen = n ? `${lbl} has ${n} ${n === 1 ? 'entry' : 'entries'}` : `${lbl} is an empty list`;
  } else if (d.jt === 'object') {
    const n = S.scene.childrenOf(d).filter((c) => c.wire && c.wire.part === d.wire.part).length;
    empty = n === 0;
    seen = n ? `${lbl} has ${n} ${n === 1 ? 'field' : 'fields'}: ${truncate(shownText(d), 70)}` : `${lbl} is an empty object`;
  } else if (d.jt === 'null' || d.jt === 'empty') {
    empty = true;
    seen = d.jt === 'null' ? `${lbl} is null` : `${lbl} has no body`;
  } else {
    const text = shownText(d);
    empty = text === '';
    seen = empty ? `${lbl} is an empty string` : `${lbl} ${d.jt === 'number' || d.jt === 'boolean' ? 'is' : 'says'} ${d.jt === 'string' || d.jt === 'text' ? `"${truncate(text, 70)}"` : text}`;
  }
  return K.verdict((e.op === 'empty') === empty ? 'match' : 'mismatch', expected, capitalize(seen), {
    element: K.evidenceOf(d), assertion: { type: 'state', el: d, op: e.op, wire: true }
  });
}

// ---------------------------------------------------------------------------
// Messages that were sent, errors that came back
// ---------------------------------------------------------------------------

// An id that says nothing about which channel or person it is: C024BE91L, 1234567890.
const OPAQUE = /^(?:[CDGUWT][A-Z0-9]{6,}|\d{5,}|[0-9a-f]{8}-[0-9a-f-]{20,})$/;
const quoteOf = (d) => `"${truncate(shownText(d), 120)}"`;

/**
 * "A message should be sent to the orders channel", "it should return an error".
 * A message counts when the service it was sent to accepted it; an error that "came back" is
 * one in the answer to the request, not one from a call it made on the way.
 * Returns a verdict, or null to leave it to the ordinary reading (a toast on a page).
 */
export function kindOnWire(e, S, K) {
  const w = S.wire;
  const t = e.target;
  if (!w || !t) return null;
  if (w.only && /^(?:dialog|spinner|tooltip|menu|popup)$/.test(t.kindOf)) {
    return K.verdict('unverified', e.understood || '', 'This is a recording of a service, which has no dialogs, menus or loading indicators. Say what the response should be instead.', { reason: 'no-page' });
  }
  if (e.op === 'gone') return null;
  // "I expect success", "it should return a success response": whether the request worked.
  if (w.only && t.kindOf === 'success' && !e.text && (!t.kindRest || /^(?:response|status|result|reply|answer)$/.test(t.kindRest))) {
    return outcomeOnWire({ kind: 'outcome', op: e.op === 'present' ? 'success' : 'failure' }, S, K);
  }
  const message = t.kindOf === 'toast' || t.kindOf === 'popup';
  if (!message && t.kindOf !== 'error') return null;
  const entries = [...S.win.values()].filter((x) => (x.visibleAtEnd || x.appearedAt !== null) && x.desc.wire);
  const textTest = e.text ? (d) => K.compareString(shownText(d), 'contains', e.text, e.quoted).ok : undefined;
  const saying = e.text ? ` saying "${truncate(e.text, 60)}"` : '';

  if (t.kindOf === 'error') {
    const pool = e.inResponse ? entries.filter((x) => x.desc.wire.dir === 'in') : entries;
    const hit = K.findKind(t, pool, S.sceneAll, textTest)[0];
    // On a page as well as a service, an error on the page is the page's business.
    if (!hit && !w.only) return null;
    const where = (d) => (d.wire.dir === 'in' ? 'An error came back' : `${capitalize(d.wire.peer || 'Another service')} answered with an error`);
    const recipe = { type: 'kind', kindOf: 'error', text: e.text, el: hit ? hit.desc : undefined, wire: true };
    if (e.op === 'present') {
      const expected = `An error${saying} ${e.inResponse ? 'comes back' : 'is reported'}`;
      if (hit) return K.verdict('match', expected, `${where(hit.desc)}: ${quoteOf(hit.desc)}`, { element: K.evidenceOf(hit.desc), assertion: { ...recipe, present: true } });
      const other = e.text ? K.findKind(t, pool, S.sceneAll)[0] : null;
      const seen = other ? `${where(other.desc)}, but it says ${quoteOf(other.desc)}`
        : w.x ? `No error came back: ${wireLabel(w.x)} ${wireOutcome(w.x)}` : 'No error came back';
      return K.verdict('mismatch', expected, seen, { element: K.evidenceOf(other ? other.desc : null), requests: w.x ? [w.x] : undefined, assertion: { ...recipe, present: true } });
    }
    const expected = `No error${saying} ${e.inResponse ? 'comes back' : 'is reported'}`;
    if (!hit) return K.verdict('match', expected, w.x ? `No error: ${wireLabel(w.x)} ${wireOutcome(w.x)}` : 'No error came back', { requests: w.x ? [w.x] : undefined, assertion: { ...recipe, present: false } });
    return K.verdict('mismatch', expected, `${where(hit.desc)}: ${quoteOf(hit.desc)}`, { element: K.evidenceOf(hit.desc), assertion: { ...recipe, present: false } });
  }

  // A message: something the service sent for a person to read.
  const all = K.findKind(t, entries, S.sceneAll, textTest, { undelivered: true }).filter((x) => x.desc.tag === 'message');
  const anyMessage = entries.some((x) => x.desc.tag === 'message');
  if (!all.length && !anyMessage && !w.only) return null;        // nothing was sent: on a page, a toast may still be meant
  const delivered = all.filter((x) => !x.desc.failed);
  const refused = all.filter((x) => x.desc.failed);
  const to = (d) => (d.to ? ` to "${d.to}"` : '');
  const dest = t.dest ? ` to ${t.dest.join(' ')}` : '';
  const what = `A message${saying}${dest}`;
  const recipe = { type: 'kind', kindOf: 'toast', text: e.text, wire: true, to: t.dest };
  const notes = [];

  if (e.op === 'present') {
    const expected = `${what} is sent`;
    if (delivered.length) {
      const d = delivered[delivered.length - 1].desc;
      return K.verdict('match', expected, `${capitalize(labelOf(d))}${to(d)} says ${quoteOf(d)}`, { element: K.evidenceOf(d), assertion: { ...recipe, el: d, present: true } });
    }
    if (refused.length) {
      const d = refused[refused.length - 1].desc;
      return K.verdict('mismatch', expected, `${capitalize(labelOf(d))}${to(d)} was not delivered: ${d.wire.peer || 'the service'} answered ${d.failed}. It would have said ${quoteOf(d)}`, {
        element: K.evidenceOf(d), instead: K.evidenceOf(d), assertion: { ...recipe, el: d, present: true },
        headline: `${capitalize(labelOf(d))}${to(d)} was not delivered (${String(d.failed).replace(/^ok is false: /, '')})`
      });
    }
    // One was sent, but somewhere else, or saying something else.
    const others = K.findKind({ ...t, dest: undefined, destRest: undefined, kindRest: '', scope: undefined, scopeTokens: undefined }, entries, S.sceneAll, undefined, { undelivered: true }).filter((x) => x.desc.tag === 'message');
    const other = others.length ? others[others.length - 1].desc : null;
    if (other && t.dest && (!textTest || textTest(other))) {
      // An id says nothing about which channel it is, so a name cannot be checked against it.
      if (OPAQUE.test(String(other.to || ''))) {
        return K.verdict('unverified', expected, `${capitalize(labelOf(other))} went to "${other.to}". EXPECT cannot tell from an id whether that is ${t.dest.join(' ')}; say the id instead, or check what the message says.`, { reason: 'opaque-destination', element: K.evidenceOf(other) });
      }
      return K.verdict('mismatch', expected, `${capitalize(labelOf(other))} went to "${other.to || 'somewhere else'}", not to ${t.dest.join(' ')}: ${quoteOf(other)}`, { element: K.evidenceOf(other), instead: K.evidenceOf(other), assertion: { ...recipe, el: other, present: true } });
    }
    if (other) return K.verdict('mismatch', expected, `${capitalize(labelOf(other))}${to(other)} says ${quoteOf(other)}${other.failed ? `, and was not delivered (${other.failed})` : ''}`, { element: K.evidenceOf(other), instead: K.evidenceOf(other), assertion: { ...recipe, el: other, present: true } });
    const made = w.calls.slice(0, 3).map((n) => wireLabel(n));
    return K.verdict('mismatch', expected, `No message was sent${made.length ? `. Calls that were made: ${joinList(made)}` : w.x ? ` after ${wireLabel(w.x)}` : ''}`, { requests: w.calls.slice(0, 4), assertion: { ...recipe, present: true, open: true } });
  }

  const expected = `No message${saying}${dest} is sent`;
  if (delivered.length) {
    const d = delivered[delivered.length - 1].desc;
    return K.verdict('mismatch', expected, `${capitalize(labelOf(d))}${to(d)} says ${quoteOf(d)}`, { element: K.evidenceOf(d), assertion: { ...recipe, el: d, present: false } });
  }
  if (refused.length) notes.push(`one was attempted${to(refused[0].desc)}, but ${refused[0].desc.wire.peer || 'the service'} refused it (${refused[0].desc.failed})`);
  const v = K.verdict('match', expected, refused.length ? 'No message was delivered' : 'No message was sent', { assertion: { ...recipe, present: false } });
  if (notes.length) v.notes = notes;
  return v;
}

/** The figure a response gives beside a list: { "users": [...], "total": 5 }. */
export function totalBeside(nounTarget, S, resolveGroup) {
  const g = resolveGroup(nounTarget, S.scene);
  const holder = g.container || (g.members[0] && g.members[0].p ? S.scene.byEid.get(g.members[0].p) : null);
  if (!holder || !holder.wire || holder.jt !== 'array') return null;
  const beside = S.now.filter((d) => d.wire && d.p === holder.p && d.eid !== holder.eid && soleNumber(shownText(d)) !== null && /^(?:total|count|total[-_ ]?count|total[-_ ]?results|total[-_ ]?items|totalcount|size|length)$/i.test(d.key || ''));
  if (beside.length !== 1) return null;
  // { users: [...], total: 5, page: 1 } counts the users; { items: [...], total: 300 } is money.
  const siblings = S.now.filter((d) => d.wire && d.p === holder.p).map((d) => String(d.key || '').toLowerCase());
  const paged = siblings.some((k) => /^(?:page|pages|limit|offset|per_?page|page_?size|next|next_?page|cursor|has_?more|skip|take)$/.test(k));
  const plain = /count|results|items|size|length/i.test(beside[0].key || '');
  return paged || plain ? beside[0] : null;
}

/**
 * "An email should be sent", "it should add a reaction": something went out, to whoever it was
 * for. Looked for among what the service sent, never among what it answered; and it counts
 * only if the other side took it.
 */
export function sentOnWire(e, S, K) {
  const w = S.wire;
  const t = e.target;
  const out = S.now.filter((d) => d.wire && d.wire.dir !== 'in');
  const r = K.resolve(t, K.makeScene(out, {}), {});
  const what = capitalize(K.targetWords(t));
  const present = e.op === 'present';
  const expected = `${what} is ${present ? '' : 'not '}sent`;
  const hit = r.el && (!e.text || K.compareString(deepText(r.el, S), 'contains', e.text, e.quoted).ok) ? r.el : null;
  if (hit) {
    const n = S.world.net.find((x) => x.id === hit.wire.x);
    const refused = n ? failedRequest(n) : false;
    const label = n ? wireLabel(n) : labelOf(hit);
    const said = truncate(deepText(hit, S), 110);
    if (present) {
      if (refused) return K.verdict('mismatch', expected, `${label} was sent, but it ${wireOutcome(n)}`, { element: K.evidenceOf(hit), requests: [n], assertion: { type: 'sent', el: hit, present: true } });
      return K.verdict('match', expected, `${label} was sent${said ? `: ${said}` : ''}`, { element: K.evidenceOf(hit), requests: n ? [n] : undefined, assertion: { type: 'sent', el: hit, present: true } });
    }
    if (refused) {
      const v = K.verdict('match', expected, `Nothing was delivered: ${label} ${wireOutcome(n)}`, { element: K.evidenceOf(hit), assertion: { type: 'sent', el: hit, present: false } });
      v.notes = ['it was attempted, and refused'];
      return v;
    }
    return K.verdict('mismatch', expected, `${label} was sent${said ? `: ${said}` : ''}`, { element: K.evidenceOf(hit), requests: n ? [n] : undefined, assertion: { type: 'sent', el: hit, present: false } });
  }
  const made = w.calls.slice(0, 3).map((n) => wireLabel(n));
  if (present) {
    return K.verdict('mismatch', expected, `Nothing answering to ${K.targetWords(t)} was sent${made.length ? `. Calls that were made: ${joinList(made)}` : w.x ? ` after ${wireLabel(w.x)}` : ''}`, { requests: w.calls.slice(0, 4), assertion: { type: 'sent', present: true, open: true } });
  }
  return K.verdict('match', expected, made.length ? `Nothing like that was sent. Calls that were made: ${joinList(made)}` : 'Nothing was sent', { assertion: { type: 'sent', present: false } });
}

// ---------------------------------------------------------------------------
// Outcome
// ---------------------------------------------------------------------------

/** "It should succeed", "the request should fail": the answer to the request, and to the calls it set off. */
export function outcomeOnWire(e, S, K) {
  const w = S.wire;
  if (!w || !w.x || !S.frame.trigger || S.frame.trigger.type !== 'request') return null;
  const x = w.x;
  const subject = e.about ? capitalize(e.about) : 'The request';
  const expected = `${subject} ${e.op === 'success' ? 'succeeds' : 'fails'}`;
  const failed = failedRequest(x);
  const brokenCalls = w.calls.filter(failedRequest);
  const mine = `${wireLabel(x)} ${wireOutcome(x)}`;
  const recipe = { type: 'network', mode: 'status', value: e.op === 'success' ? 'ok' : 'fail', urlPart: pathOf(x.url).split('?')[0], method: x.method, status: x.status };
  if (e.op === 'failure') {
    return K.verdict(failed ? 'match' : 'mismatch', expected, failed ? capitalize(mine) : `${capitalize(mine)}${brokenCalls.length ? `, although ${wireLabel(brokenCalls[0])} ${wireOutcome(brokenCalls[0])}` : ''}`, {
      requests: [x, ...brokenCalls.slice(0, 2)], actual: x.status, assertion: recipe
    });
  }
  if (failed) return K.verdict('mismatch', expected, capitalize(mine), { requests: [x], actual: x.status, assertion: recipe });
  if (brokenCalls.length) {
    // The service said yes, but something it depends on said no.
    return K.verdict('mismatch', expected, `${capitalize(mine)}, but ${brokenCalls.slice(0, 2).map((n) => `${wireLabel(n)} ${softBrief(n)}`).join(' and ')}`, {
      requests: [x, ...brokenCalls.slice(0, 2)], actual: x.status, assertion: { ...recipe, behind: true }
    });
  }
  return K.verdict('match', expected, capitalize(mine), { requests: [x], actual: x.status, assertion: recipe });
}

// ---------------------------------------------------------------------------
// Before and after
// ---------------------------------------------------------------------------

/**
 * What a field showed the last time it was seen before the request. Responses replace one
 * another, so "before" is not simply the previous one: it is the last answer from the same
 * endpoint that had this field, or failing that the last answer that had it at all.
 */
export function beforeOnWire(d, S) {
  const { world, frame } = S;
  if (!d || !d.wire || !frame.trigger) return null;
  // The same resource: the same path, whatever was done to it (GET /users/2, then PATCH /users/2).
  // Another endpoint's field of the same name is another thing, and is never compared with.
  const urlOf = (desc) => { const n = desc && desc.wire ? world.net.find((x) => x.id === desc.wire.x) : null; return n ? pathOf(n.url) : ''; };
  const mine = urlOf(d);
  const earlier = (world.hist.get(d.eid) || []).filter((v) => v.t < frame.trigger.t && v.d && v.d.vis && urlOf(v.d).split('?')[0] === mine.split('?')[0]);
  if (!earlier.length) return null;
  const exact = earlier.filter((v) => urlOf(v.d) === mine);
  return (exact.length ? exact : earlier).pop().d;
}

// ---------------------------------------------------------------------------
// What a value is
// ---------------------------------------------------------------------------

const ISO_DATE = /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/;
const FORMAT_NOUN = {
  __proto__: null, number: 'a number', integer: 'a whole number', string: 'a string', boolean: 'true or false', array: 'a list', object: 'an object',
  date: 'a date', uuid: 'a UUID', email: 'an email address', url: 'a URL', positive: 'positive', negative: 'negative'
};

function formatOf(d, format) {
  const text = shownText(d);
  const wire = Boolean(d.wire);
  const num = wire ? (d.jt === 'number' ? Number(text) : null) : soleNumber(text);
  switch (format) {
    case 'number': return wire ? d.jt === 'number' : num !== null && /^[\s₹$€£]*-?[\d.,]+\s*%?$/.test(text);
    case 'integer': return num !== null && Number.isInteger(num) && (wire || /^[\s₹$€£]*-?[\d,]+$/.test(text));
    case 'string': return wire ? d.jt === 'string' : null;
    case 'boolean': return wire ? d.jt === 'boolean' : /^(?:true|false|yes|no)$/i.test(text.trim());
    case 'array': return wire ? d.jt === 'array' : (/^(?:list|table|grid|listbox)$/.test(d.role || '') || /^(?:ul|ol|table)$/.test(d.tag || ''));
    case 'object': return wire ? d.jt === 'object' : null;
    case 'date': return wire && d.jt !== 'string' ? false : ISO_DATE.test(text.trim()) || (!wire && /\d/.test(text) && !Number.isNaN(Date.parse(text)));
    case 'uuid': return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(text.trim());
    case 'email': return /^[^@\s]+@[^@\s]+\.[^@\s]{2,}$/.test(text.trim());
    case 'url': return /^https?:\/\/[^\s/$.?#].[^\s]*$/i.test(text.trim());
    case 'positive': return num === null ? (wire ? false : null) : num > 0;
    case 'negative': return num === null ? (wire ? false : null) : num < 0;
    default: return null;
  }
}

function describeValue(d) {
  const text = shownText(d);
  if (!d.wire) return text ? `says "${truncate(text, 60)}"` : 'is empty';
  switch (d.jt) {
    case 'number': return `is the number ${formatNumber(Number(text))}`;
    case 'boolean': return `is ${text}`;
    case 'null': return 'is null';
    case 'array': return `is a list of ${typeof d.count === 'number' ? d.count : 'several'}`;
    case 'object': return 'is an object';
    case 'empty': return 'has no body';
    default: return `is the string "${truncate(text, 60)}"`;
  }
}

/** "The id should be a number", "created at should be a date", "the balance should be positive". */
export function evalFormat(e, S, K) {
  const r = K.resolveTarget(e.target, S, /^(?:number|integer|positive|negative)$/.test(e.format) ? 'number' : undefined);
  if (!r.el) return K.notFound(e, S, r);
  const noun = FORMAT_NOUN[e.format] || e.format;
  const judge = (d) => {
    const is = formatOf(d, e.format);
    const lbl = labelOf(d);
    const expected = `${lbl} is ${e.negated ? 'not ' : ''}${noun}`;
    if (is === null) return K.verdict('unverified', expected, `EXPECT cannot tell whether ${lbl} is ${noun} from what a page shows.`, { reason: 'not-applicable', element: K.evidenceOf(d) });
    return K.verdict(is !== Boolean(e.negated) ? 'match' : 'mismatch', expected, `${capitalize(lbl)} ${describeValue(d)}`, {
      element: K.evidenceOf(d), assertion: { type: 'format', el: d, format: e.format, negated: e.negated }
    });
  };
  if (e.target.quant === 'all' && r.group && r.group.length > 1) return K.evalAll(e, S, r, judge);
  const first = judge(r.el);
  const unclear = K.peersDisagree(e, S, r, judge, first);
  return unclear || K.withNotes(first, r);
}

// ---------------------------------------------------------------------------
// Logs
// ---------------------------------------------------------------------------

/** "The log should say user created", "nothing about the password should be logged". */
export function evalLogText(e, S, K) {
  const logs = S.world.logs.filter((l) => l.t <= (S.tWire ?? S.frame.tEval));
  // "The log should say order placed now": with or without the last word, which may only be an adverb.
  const says = (l) => K.compareString(`${l.text || ''}`, 'contains', e.text, e.quoted).ok || Boolean(e.textAlt && K.compareString(`${l.text || ''}`, 'contains', e.textAlt, false).ok);
  const hit = logs.filter(says).pop();
  const where = S.world.wireOnly ? 'The log' : 'The console';
  const expected = `${where} ${e.op === 'says' ? 'says' : 'does not say'} "${truncate(e.text, 80)}"`;
  const seen = hit ? `${where} has "${truncate(hit.text, 120)}"` : logs.length ? `No line says that. ${logs.length} line${logs.length === 1 ? ' was' : 's were'} written; the last is "${truncate(logs[logs.length - 1].text, 100)}"` : 'Nothing was logged';
  return K.verdict(Boolean(hit) === (e.op === 'says') ? 'match' : 'mismatch', expected, seen, { logs: hit ? [hit] : logs.slice(-4), assertion: { type: 'console', text: e.text, none: e.op !== 'says', open: !hit && e.op === 'says' ? true : undefined } });
}

/** What happened because of a request, in words: the calls it set off and what was logged. */
export function wireActivity(S) {
  const w = S.wire;
  const out = [];
  for (const n of w.calls) out.push({ t: n.t, text: `${wireLabel(n)} was sent` });
  return out;
}

export { joinList };
