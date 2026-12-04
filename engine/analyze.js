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
import { truncate, formatNumber, tokenize } from './text.js';
import { SERVICE_NAMES } from './services.js';
import { STATE_WORDS } from './lexicon.js';

export const GRACE_MS = 1200;      // how long after settling the page may still catch up
const SETTLE_WAIT_MS = 6000;       // how long to wait for a settle report before assuming one

const CLICKY = /^(?:double click|right click|click|press|tap|hit|push|select|choose|pick|submit|send|open|close|add|remove|delete|apply|save|place|pay|buy|toggle|check|uncheck|tick|untick|switch|confirm|cancel|login|signin|logout|signup|go|navigate|visit|refresh|reload|search|upload|increase|decrease)$/;
const TYPEY = /^(?:type|enter|input|fill|fill in|fill out|write|search|change|update|edit|clear)$/;

/** Rough length of an utterance when the recorder could not time it (dictation arrives as a paste). */
export function estimateSpeechMs(text) {
  const words = String(text || '').trim().split(/\s+/).filter(Boolean).length;
  return words * 380 + 900;
}

/** Does "when I click pay" describe the action that was just performed? */
function actionMatches(action, cond) {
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

  const build = (trig, tEval) => ({
    frame: {
      tBase: trig ? trig.t - 1 : world.t0 - 1,
      tEval,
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
      if (o.stopped) {
        return { unverified: true, reason: 'no-following-action', why: 'You said this would happen after your next action, but the recording ended before one.' };
      }
      return { pending: true, timed: false, why: 'Waiting for your next action…' };
    }
    const settle = world.settleOf(next);
    if (!settle.known && !o.stopped && o.now - next.t < SETTLE_WAIT_MS) return { pending: true, timed: true, why: 'Waiting for the page to settle…' };
    const following = world.actions[next.index + 1];
    const tEval = Math.min(settle.t + GRACE_MS, following ? following.t - 1 : Infinity);
    if (!o.stopped && o.now < tEval) return { pending: true, timed: true, why: 'Checking…' };
    return build(next, tEval);
  }

  const settle = world.settleOf(trigger);
  if (trigger && !settle.known && !o.stopped && o.now - trigger.t < SETTLE_WAIT_MS) return { pending: true, timed: true, why: trigger.type === 'request' ? 'Waiting for the response…' : 'Waiting for the page to settle…' };
  const following = world.firstActionAfter(t1);
  let tEval = Math.max(t1, settle.t) + GRACE_MS;
  if (following) tEval = Math.max(t1, Math.min(tEval, following.t - 1));
  if (!o.stopped && o.now < tEval) return { pending: true, timed: true, why: 'Checking…' };
  return build(trigger, tEval);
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

/** The traffic of a recorded service, for the studio: requests in, calls out, log lines. */
function wireView(world, stepOfAction) {
  const exchanges = world.net.filter((n) => n.dir).slice(-200).map((n) => ({
    id: n.id, t: n.t, dir: n.dir, method: n.method || 'GET', url: n.url, peer: n.peer, noun: n.noun, status: n.status, error: n.error,
    dur: n.dur, soft: n.soft, step: n.dir === 'in' ? stepOfAction.get(n.id) ?? null : null,
    reqBody: clipBody(n.reqBody, 4000), resBody: clipBody(n.resBody, 8000), reqNote: n.reqNote, resNote: n.resNote,
    resType: n.resType ? String(n.resType).split(';')[0] : undefined
  }));
  const logs = world.logs.filter((l) => l.surface === 'wire').slice(-300).map((l) => ({ t: l.t, level: l.level, text: truncate(l.text, 400), source: l.source }));
  return { service: world.service || null, exchanges, logs };
}

/**
 * @param {{ id?, events: object[], utterances: object[], startedAt?, stoppedAt?, target? }} session
 * @param {{ now?: number, final?: boolean, aliasOf?: Function, sourceLookup?: Function, basePath?: string }} opts
 */
export function analyze(session, opts = {}) {
  const world = new World(session.events || []);
  const stopped = Boolean(session.stoppedAt) || Boolean(opts.final);
  const now = opts.now ?? (session.stoppedAt || Date.now());
  const steps = buildSteps(world);
  const stepOfAction = new Map(steps.filter((s) => s.actionId != null).map((s) => [s.actionId, s.n]));
  const o = { now, stopped, aliasOf: opts.aliasOf, sourceLookup: opts.sourceLookup, basePath: opts.basePath ?? (session.target && session.target.basePath) };

  // What the parser should know about this recording: whether a service is part of it, and the
  // names of the other services it talks to ("it should call Slack" is then about a request).
  const peers = new Set(SERVICE_NAMES);
  for (const n of world.net) if (n.dir === 'out') for (const w of tokenize(`${n.peer || ''} ${n.label || ''}`)) peers.add(w);
  const heard = { wire: world.surfaces.has('wire'), wireOnly: world.wireOnly, peers: [...peers] };

  const items = [];
  const utterances = [...(session.utterances || [])].filter((u) => !u.deleted).sort((a, b) => a.t1 - b.t1);
  for (const u of utterances) {
    const parsed = parseUtterance(u.text ?? u.raw ?? '', heard);
    const checks = parsed.expectations.map((e, i) => {
      const id = `${u.id}.${i}`;
      if (e.kind === 'note') {
        return { id, status: 'note', expectation: publicExpectation(e), verdict: evaluate(e, world, {}) };
      }
      const f = frameFor(u, e, world, o);
      let verdict;
      if (f.pending) verdict = { status: 'pending', expected: e.understood, seen: f.why, timed: f.timed };
      else if (f.unverified) verdict = { status: 'unverified', expected: e.understood, seen: f.why, reason: f.reason };
      else verdict = evaluate(e, world, f.frame);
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
      if (verdict.status === 'mismatch') check.headline = headlineOf(check);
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
