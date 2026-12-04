// One pass over a recording: line every utterance up with the timeline, judge it, summarise.
//
// Alignment is the heart of "said vs seen". For each expectation we decide:
//   trigger  the action it is about (normally the last one before you finished speaking;
//            the next one if you said "when I click pay, ...")
//   tBase    the moment just before that action - the "before" picture
//   tEval    the moment to judge: after the page has settled *and* you have finished speaking,
//            plus a short grace period so a toast that lands a beat late still counts
//
// analyze() is a pure function of the session, so it can be re-run on every new event
// while recording and gives the same answer in the report, the tests and the exports.

import { World, failedRequest, pathOf } from './world.js';
import { parseUtterance } from './parse.js';
import { evaluate } from './evaluate.js';
import { buildSteps, triggerPhrase } from './steps.js';
import { resolve, makeScene } from './resolve.js';
import { truncate, formatNumber, tokenize, stem as stemWord, capitalize } from './text.js';
import { SERVICE_NAMES, describeCall } from './services.js';
import { parseBody, pick } from './wire.js';
import { STATE_WORDS } from './lexicon.js';

export const GRACE_MS = 1200;      // how long after settling the page may still catch up
const SETTLE_WAIT_MS = 6000;       // how long to wait for a settle report before assuming one
// A service may answer at once and act later: a bot that acknowledges an event and replies when
// its model has finished. What it sends is watched for this long after a request has settled,
// or until the next action.
export const PATIENCE_MS = 45000;

const CLICKY = /^(?:double click|right click|click|press|tap|hit|push|select|choose|pick|submit|send|open|close|add|remove|delete|apply|save|place|pay|buy|toggle|check|uncheck|tick|untick|switch|confirm|cancel|login|signin|logout|signup|go|navigate|visit|refresh|reload|search|upload|increase|decrease)$/;
const TYPEY = /^(?:type|enter|input|fill|fill in|fill out|write|search|change|update|edit|clear)$/;

/** Rough length of an utterance when the recorder could not time it (dictation arrives as a paste). */
export function estimateSpeechMs(text) {
  const words = String(text || '').trim().split(/\s+/).filter(Boolean).length;
  return words * 380 + 900;
}

/** Does "when I click pay" describe the action that was just performed? */
const METHOD_VERB = { __proto__: null, post: 'POST', put: 'PUT', patch: 'PATCH', delete: 'DELETE', remove: 'DELETE', get: 'GET', fetch: 'GET' };
const REQUEST_NOISE = /^(?:requests?|endpoints?|apis?|calls?|routes?|url|again|it|this|that|one|new|another|same|second|first|data|payload|body|json|here|now)$/;

/** "When I post an order", "after I delete user 3": is that the request that was just sent? */
function requestMatches(action, cond) {
  const want = METHOD_VERB[cond.verb];
  if (want && (action.method || 'GET').toUpperCase() !== want) return false;
  const words = (cond.tokens || []).filter((t) => !REQUEST_NOISE.test(t));
  if (!words.length) return true;
  const sent = action.req && action.req.body ? String(action.req.body).slice(0, 2000) : '';
  let path = String(action.path || '');
  try { path = decodeURIComponent(path); } catch { /* as recorded */ }
  const hay = new Set(tokenize(`${path} ${sent}`).map(stemWord));
  const hits = words.filter((w) => hay.has(stemWord(w)));
  return hits.length >= Math.ceil(words.length / 2);
}

function actionMatches(action, cond) {
  if (action.type === 'request') return requestMatches(action, cond);
  // "When the order is placed", "once the coupon is applied": what was done is named by its verb,
  // which is usually what the button says. Submitting is also Enter in a field.
  if (cond.passive && /^(?:click|key|check|uncheck|select)$/.test(action.type)) {
    const submits = /^(?:submit|send|place|save|apply|confirm|pay|buy|search|login|signin|signup)$/.test(cond.verb);
    if (action.type === 'key') { if (submits && action.key === 'Enter') return true; } else {
      const words = `${action.el ? `${action.el.name || ''} ${action.el.text || ''} ${action.el.type || ''} ${action.el.testid || ''}` : ''}`.toLowerCase();
      if (words.includes(stemWord(cond.verb)) || (submits && /\bsubmit\b/.test(words))) return true;
    }
  }
  // A step the tester described ("I mentioned the bot") is whatever they then go on to talk about.
  if (action.type === 'said') return true;
  const typed = action.type === 'fill';
  if (typed ? !TYPEY.test(cond.verb) : !(CLICKY.test(cond.verb) || action.type === 'select' && /select|choose|pick|change/.test(cond.verb))) return false;
  const tokens = cond.tokens && cond.tokens.length ? cond.tokens : [cond.verb];
  if (!action.el) return false;
  const r = resolve({ phrase: cond.phrase, tokens, allTokens: tokens }, makeScene([action.el]), {});
  return Boolean(r.el);
}

function frameFor(u, e, world, o) {
  const t1 = u.t1;
  const t0 = u.t0 ?? t1 - estimateSpeechMs(u.text);
  let trigger = world.lastActionAtOrBefore(t1);
  let anchor = 'now';
  if (e.cond) {
    if (e.cond.tense === 'past') anchor = 'now';
    else if (trigger && t0 - trigger.t < 15000 && actionMatches(trigger, e.cond)) anchor = 'now';
    else anchor = 'next';
  }

  const wire = world.surfaces.has('wire');
  const end = o.stopped ? (o.end ?? o.now) : o.now;
  const build = (trig, tEval, settled, following) => ({
    frame: {
      tBase: trig ? trig.t - 1 : world.t0 - 1,
      tEval,
      // What a service sends in answer is watched for longer than a page takes to settle.
      tWire: wire ? Math.max(tEval, Math.min(following ? following.t - 1 : Infinity, (settled ?? tEval) + PATIENCE_MS, end)) : undefined,
      // Until then, something that has not been sent yet may still be.
      open: wire && !o.stopped && !following && o.now < (settled ?? tEval) + PATIENCE_MS,
      tSay: t1,
      trigger: trig || null,
      triggerLabel: triggerPhrase(trig),
      pointerEid: u.pointerEid,
      pointerDesc: u.pointer,
      lastEid: trig && trig.el ? trig.el.eid : undefined,
      aliasOf: o.aliasOf,
      sourceLookup: o.sourceLookup,
      basePath: o.basePath
    },
    anchor
  });

  if (anchor === 'next') {
    const next = world.firstActionAfter(t0 - 250);
    if (!next) {
      // With no page, what the tester does next may be out of sight (a message typed in Slack).
      // If the service did something after this was said, that is what it was about.
      if (!world.surfaces.has('screen') && world.wireActivityAfter(t1)) {
        const told = { id: `said:${u.id}`, t: t1, type: 'said', text: `${e.cond.verb} ${e.cond.phrase}`.trim(), index: world.actions.length };
        const tEval = Math.min(Math.max(world.wireQuietAfter(t1), t1) + GRACE_MS, end);
        if (!o.stopped && o.now < tEval) return { pending: true, timed: true, why: 'Checking…' };
        return build(told, tEval, Math.max(world.wireQuietAfter(t1), t1), null);
      }
      if (o.stopped) {
        return { unverified: true, reason: 'no-following-action', why: 'You said this would happen after your next action, but the recording ended before one.' };
      }
      return { pending: true, timed: false, why: wire && !world.surfaces.has('screen') ? 'Waiting for your next request, or for the service to do something…' : 'Waiting for your next action…' };
    }
    const settle = world.settleOf(next);
    if (!settle.known && !o.stopped && o.now - next.t < SETTLE_WAIT_MS) return { pending: true, timed: true, why: 'Waiting for the page to settle…' };
    const following = world.actions[next.index + 1];
    const tEval = Math.min(settle.t + GRACE_MS, following ? following.t - 1 : Infinity);
    if (!o.stopped && o.now < tEval) return { pending: true, timed: true, why: 'Checking…' };
    return build(next, tEval, settle.t, following);
  }

  const settle = world.settleOf(trigger);
  if (trigger && !settle.known && !o.stopped && o.now - trigger.t < SETTLE_WAIT_MS) return { pending: true, timed: true, why: trigger.type === 'request' ? 'Waiting for the response…' : 'Waiting for the page to settle…' };
  const following = world.firstActionAfter(t1);
  let tEval = Math.max(t1, settle.t) + GRACE_MS;
  if (following) tEval = Math.max(t1, Math.min(tEval, following.t - 1));
  if (!o.stopped && o.now < tEval) return { pending: true, timed: true, why: 'Checking…' };
  return build(trigger, tEval, Math.max(t1, settle.t), following);
}

function rollup(checks) {
  const s = checks.map((c) => c.status);
  if (!s.length) return 'note';
  if (s.includes('mismatch')) return 'mismatch';
  if (s.includes('pending')) return 'pending';
  if (s.every((x) => x === 'match')) return 'match';
  if (s.every((x) => x === 'note')) return 'note';
  if (s.includes('unverified')) return 'unverified';
  return 'match';
}

// Titles drop the timing detail ("(+0.4s after you clicked ...)"); the report body keeps it.
const stripEnd = (s) => String(s || '').replace(/\s*\([+-][\d.]+m?s?(?: \d+s)? after [^)]*\)/g, '').replace(/[.\s]+$/, '');

/** A one-line bug title for a mismatch. */
export function headlineOf(check) {
  const e = check.expectation;
  const v = check.verdict;
  const lbl = v.element && v.element.label;
  if (e.kind === 'text' && e.valueType === 'number' && v.actual != null && lbl && e.op === 'eq') {
    return `${lbl} shows ${formatNumber(v.actual)} instead of ${formatNumber(e.value)}`;
  }
  if (e.kind === 'state' && lbl && STATE_WORDS[e.op]) return `${stripEnd(v.seen)} - expected ${STATE_WORDS[e.op]}`;
  if (e.kind === 'count' && v.actual != null) return `${v.actual} × "${e.target.head || e.target.phrase}"${e.target.scope ? ` in "${e.target.scope}"` : ''} instead of ${e.value}`;
  if (e.kind === 'exists' && e.op === 'present' && v.instead) return stripEnd(v.seen.replace(/^No /, 'No ').replace(/\. Instead, /, ' - instead '));
  return stripEnd(v.seen);
}

function publicExpectation(e) {
  // Drop parser internals; keep what the UI and exporters need.
  const { index, _split, ...rest } = e;
  return rest;
}

const clipBody = (s, n) => (typeof s === 'string' && s.length > n ? `${s.slice(0, n)}…` : s);

/** For a call that carries words for a person (a message, an email): what it says and where it goes. */
function sentWords(n) {
  let path = '';
  try { path = new URL(n.url).pathname; } catch { path = String(n.url || ''); }
  const info = describeCall({ host: n.host, path, label: n.label });
  if (!info.message || !n.reqBody) return {};
  const body = parseBody(n.reqBody, n.reqType);
  if (body.kind !== 'json' && body.kind !== 'form') return {};
  const first = (paths) => { for (const p of paths) { const v = pick(body.value, p); if ((typeof v === 'string' && v.trim()) || typeof v === 'number') return String(v); } return undefined; };
  return { says: clipBody(first(info.text), 400), to: first(info.to) };
}

/** The traffic of a recorded service, for the studio: requests in, calls out, log lines. */
function wireView(world, stepOfAction) {
  const exchanges = world.net.filter((n) => n.dir).slice(-200).map((n) => ({
    id: n.id, t: n.t, dir: n.dir, method: n.method || 'GET', url: n.url, peer: n.peer, noun: n.noun, status: n.status, error: n.error,
    dur: n.dur, soft: n.soft, step: n.dir === 'in' ? stepOfAction.get(n.id) ?? null : null,
    reqBody: clipBody(n.reqBody, 4000), resBody: clipBody(n.resBody, 8000), reqNote: n.reqNote, resNote: n.resNote,
    resType: n.resType ? String(n.resType).split(';')[0] : undefined,
    ...(n.dir === 'out' ? sentWords(n) : {})
  }));
  const logs = world.logs.filter((l) => l.surface === 'wire').slice(-300).map((l) => ({ t: l.t, level: l.level, text: truncate(l.text, 400), source: l.source }));
  return { service: world.service || null, exchanges, logs };
}

/**
 * @param {{ id?, events: object[], utterances: object[], startedAt?, stoppedAt?, target? }} session
 * @param {{ now?: number, final?: boolean, aliasOf?: Function, sourceLookup?: Function, basePath?: string }} opts
 */
/**
 * "When the cart is empty, the button should be disabled": is the cart empty? What follows is
 * only judged if it is. Otherwise there is nothing to judge, and EXPECT says so.
 */
function conditionHolds(e, world, frame) {
  const w = e.when;
  const said = `"${w.text}"`;
  if (!w.expectations || !w.expectations.length) {
    return { ok: false, verdict: { status: 'unverified', expected: e.understood, seen: `EXPECT could not check the condition ${said}, so it did not judge what follows from it.`, reason: 'condition-unreadable' } };
  }
  const got = w.expectations.map((k) => evaluate(k, world, frame));
  const unsure = got.find((v) => v.status !== 'match' && v.status !== 'mismatch');
  if (unsure) return { ok: false, verdict: { status: 'unverified', expected: e.understood, seen: `EXPECT could not tell whether ${said} holds: ${unsure.seen}`, reason: 'condition-unverified' } };
  const all = got.every((v) => v.status === 'match');
  const holds = w.negated ? !all : all;
  const seen = (w.negated ? got.find((v) => v.status === 'mismatch') || got[0] : got.find((v) => v.status === 'mismatch') || got[0]).seen;
  if (holds) return { ok: true, seen };
  return { ok: false, verdict: { status: 'unverified', expected: e.understood, seen: `This applies ${w.negated ? 'unless' : 'when'} ${w.text}, and that is ${w.negated ? '' : 'not '}so now: ${seen}. So there was nothing to check.`, reason: 'condition-not-met' } };
}

// "I mentioned the bot in the orders channel", "I've just run the import": something the tester
// did where EXPECT could not see it.
const NARRATED = /^(?:(?:now|then|so|okay|ok|and|alright|right|next|well|um|uh)[, ]+)*i(?: have|'ve| just| already| now| then| also)* (mentioned|sent|typed|ran|run|clicked|pressed|opened|posted|called|triggered|submitted|scanned|tapped|entered|uploaded|started|restarted|deployed|invoked|created|deleted|updated|added|removed|logged in|signed in|logged out|replied|messaged|pinged|queued|published|reacted|invited|joined|left|installed|scheduled|approved|rejected|cancelled|canceled|paid|refunded|merged|pushed|committed|saved|closed|reloaded|refreshed|said|asked|told|dmed|texted|emailed|used|chose|selected|picked|filled|pasted|dragged|dropped|swiped|shook|plugged|unplugged|switched|turned|booted|connected|disconnected)\b(.*)$/i;

/**
 * Steps the tester only described. With no page being recorded there is nothing to see them
 * do, so "I mentioned the bot" is taken as the step it reports.
 */
function narratedSteps(utterances, world) {
  const out = [];
  if (world.surfaces.has('screen')) return out;
  for (const u of utterances) {
    const text = String(u.text ?? u.raw ?? '').trim().replace(/[.!]+$/, '');
    const m = NARRATED.exec(text);
    if (!m || /\b(?:should|must|expect|supposed|ought|needs? to|has to|have to|shouldn't|mustn't)\b/i.test(text)) continue;
    // A request sent through the gateway a moment ago is that step already; describing it adds nothing.
    const last = world.lastActionAtOrBefore(u.t1);
    if (last && last.type === 'request' && u.t1 - last.t < 15000) continue;
    const did = `${m[1]}${m[2]}`.trim();
    out.push({ k: 'action', t: u.t1, id: `said:${u.id}`, type: 'said', surface: 'said', text: capitalize(did), utterance: u.id });
  }
  return out;
}

export function analyze(session, opts = {}) {
  let world = new World(session.events || []);
  const spoken = [...(session.utterances || [])].filter((u) => !u.deleted);
  const told = narratedSteps(spoken, world);
  if (told.length) world = new World([...(session.events || []), ...told]);
  const toldBy = new Map(told.map((a) => [a.utterance, a]));
  const stopped = Boolean(session.stoppedAt) || Boolean(opts.final);
  const now = opts.now ?? (session.stoppedAt || Date.now());
  const steps = buildSteps(world);
  const stepOfAction = new Map(steps.filter((s) => s.actionId != null).map((s) => [s.actionId, s.n]));
  const o = { now, stopped, end: session.stoppedAt || world.t1 || now, aliasOf: opts.aliasOf, sourceLookup: opts.sourceLookup, basePath: opts.basePath ?? (session.target && session.target.basePath) };

  // What the parser should know about this recording: whether a service is part of it, and the
  // names of the other services it talks to ("it should call Slack" is then about a request).
  const peers = new Set(SERVICE_NAMES);
  for (const n of world.net) if (n.dir === 'out') for (const w of tokenize(`${n.peer || ''} ${n.label || ''}`)) peers.add(w);
  const heard = { wire: world.surfaces.has('wire'), wireOnly: world.wireOnly, peers: [...peers] };

  const items = [];
  const utterances = [...(session.utterances || [])].filter((u) => !u.deleted).sort((a, b) => a.t1 - b.t1);
  for (const u of utterances) {
    const parsed = parseUtterance(u.text ?? u.raw ?? '', heard);
    const step = toldBy.get(u.id);
    // Something the tester said they did is a step, whatever else its words could be read as.
    if (step) parsed.expectations = [{ kind: 'note', text: u.text ?? u.raw ?? '', why: 'a step you described', understood: '', index: 0 }];
    const checks = parsed.expectations.map((e, i) => {
      const id = `${u.id}.${i}`;
      if (e.kind === 'note') {
        if (step) return { id, status: 'note', expectation: publicExpectation(e), verdict: { status: 'note', expected: '', seen: `Taken as a step you did: "${step.text}". What you say next is checked against what the service does after it.`, step: true } };
        return { id, status: 'note', expectation: publicExpectation(e), verdict: evaluate(e, world, {}) };
      }
      const f = frameFor(u, e, world, o);
      let verdict;
      if (f.pending) verdict = { status: 'pending', expected: e.understood, seen: f.why, timed: f.timed };
      else if (f.unverified) verdict = { status: 'unverified', expected: e.understood, seen: f.why, reason: f.reason };
      else if (e.when && !conditionHolds(e, world, f.frame).ok) {
        verdict = conditionHolds(e, world, f.frame).verdict;
      } else {
        verdict = evaluate(e, world, f.frame);
        if (e.when) verdict.notes = [...(verdict.notes || []), `checked because ${e.when.negated ? 'it is not so that ' : ''}${e.when.text}: ${conditionHolds(e, world, f.frame).seen}`];
        // Not sent yet is not the same as not sent: while the recording runs and the tester has
        // not moved on, something a service has still to do is waited for.
        if (verdict.open && f.frame.open) verdict = { status: 'pending', expected: verdict.expected, seen: `Not yet. ${String(verdict.seen).replace(/[.\s]+$/, '')}. Still watching for it…`, timed: true, waiting: true };
      }
      const check = { id, status: verdict.status, expectation: publicExpectation(e), verdict };
      if (f.frame) {
        const trig = f.frame.trigger;
        check.timing = {
          anchor: f.anchor,
          tEval: f.frame.tEval,
          tBase: f.frame.tBase,
          triggerId: trig ? trig.id : null,
          triggerLabel: f.frame.triggerLabel,
          afterStep: trig ? stepOfAction.get(trig.id) ?? null : (steps.length ? 1 : null)
        };
      }
      if (verdict.status === 'mismatch') check.headline = verdict.headline || headlineOf(check);
      return check;
    });
    const timed = checks.find((c) => c.timing);
    items.push({
      utterance: { id: u.id, t0: u.t0 ?? null, t1: u.t1, raw: u.raw ?? u.text, text: u.text ?? u.raw, source: u.source || 'typed', edited: Boolean(u.edited) },
      lang: parsed.lang,
      normalized: parsed.normalized,
      checks,
      status: rollup(checks),
      afterStep: timed ? timed.timing.afterStep : (world.lastActionAtOrBefore(u.t1) ? stepOfAction.get(world.lastActionAtOrBefore(u.t1).id) ?? null : (steps.length ? 1 : null))
    });
  }

  const all = items.flatMap((it) => it.checks);
  const count = (s) => all.filter((c) => c.status === s).length;
  const summary = {
    checks: all.length, match: count('match'), mismatch: count('mismatch'), unverified: count('unverified'),
    pending: count('pending'), notes: count('note'), utterances: items.length, steps: steps.length
  };

  const mismatches = all.filter((c) => c.status === 'mismatch');
  let title;
  if (mismatches.length) {
    title = truncate(mismatches[0].headline, 110) + (mismatches.length > 1 ? ` (+${mismatches.length - 1} more)` : '');
  } else if (summary.match) {
    title = `All ${summary.match} expectation${summary.match === 1 ? '' : 's'} matched`;
  } else {
    title = steps.length > 1 ? `Recording of ${steps.length} steps` : 'New recording';
  }

  const firstPage = world.pages[0] || {};
  const end = session.stoppedAt || world.t1 || now;
  return {
    title,
    summary,
    surface: world.wireOnly ? 'wire' : world.surfaces.has('wire') ? 'both' : 'screen',
    wire: world.surfaces.has('wire') ? wireView(world, stepOfAction) : undefined,
    steps: steps.map(({ action, ...s }) => ({ ...s, el: action && action.el ? { sel: action.el.sel, loc: action.el.loc, label: undefined, eid: action.el.eid } : undefined, value: action ? action.value : undefined, key: action ? action.key : undefined, mods: action ? action.mods : undefined, optionText: action ? action.text : undefined, masked: action ? action.masked : undefined })),
    items,
    observations: {
      failedRequests: world.net.filter(failedRequest).map((n) => ({ t: n.t, method: n.method, url: pathOf(n.url), status: n.status, error: n.error, resBody: n.resBody ? truncate(String(n.resBody), 300) : undefined, dir: n.dir, peer: n.peer, soft: n.soft })),
      consoleErrors: world.logsIn(world.t0 - 1, world.t1 + 1, 'error').map((l) => ({ t: l.t, text: truncate(l.text, 300), uncaught: Boolean(l.uncaught), source: l.source, line: l.line, stack: l.stack ? truncate(l.stack, 600) : undefined })),
      requests: world.net.length
    },
    env: {
      url: world.startUrl,
      userAgent: firstPage.ua || '',
      viewport: firstPage.vw ? `${firstPage.vw}×${firstPage.vh}` : '',
      startedAt: session.startedAt || world.t0 || null,
      durationMs: Math.max(0, end - (session.startedAt || world.t0 || end)),
      t0: world.t0
    }
  };
}
