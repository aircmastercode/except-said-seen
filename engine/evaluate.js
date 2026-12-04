// Said vs Seen: judge one expectation against what the recorder observed.
//
// Every verdict is one of:
//   match       what was said is what was seen
//   mismatch    what was said is not what was seen (this is the bug)
//   unverified  EXPECT could not check it, and says why; it never guesses
//
// "Seen" is assembled only from recorded facts - element text and state, the URL,
// network statuses, console output - so a verdict can always be traced to evidence.

import { failedRequest, pathOf } from './world.js';
import {
  resolve, makeScene, findKind, associatedNumber, resolveGroup, alternatives, isCollectionLike, scoreElement, nameCoverage,
  wordSequences, sameKindOf, allWordsOf, isItemLike, ACCEPT, NAME_FLOOR, TIE
} from './resolve.js';
import { labelOf, nameOf, shownText, isFormControl, isInteractive, isCheckable, sameThing, isGeneratedId } from './describe.js';
import {
  norm, squash, truncate, wordsToNumbers, extractNumbers, soleNumber, formatNumber, numbersEqual, tokenize, stem,
  wordSimilarity, editDistance, relTime, joinList, capitalize
} from './text.js';
import { STATE_WORDS, STATE_OPPOSITE, KIND_NOUN, COMPOUNDS, areSynonyms, lookupState, TARGET_STOPWORDS } from './lexicon.js';
import { describeExpectation, makeTarget } from './parse.js';
import { SERVICE_NAMES } from './services.js';
import {
  wireOf, wireLabel, wireOutcome, scopeRequests, deepText, textBeforeResolving, maskedVerdict, objectSays, stateOnWire, emptinessOnWire,
  outcomeOnWire, beforeOnWire, evalFormat, evalLogText, wireActivity, kindOnWire, totalBeside, sentOnWire
} from './evaluate-wire.js';

const UI_TYPE = /^(?:button|link|checkbox|radio|combobox|switch|tab|img|heading|slider)$/;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const verdict = (status, expected, seen, extra = {}) => ({ status, expected, seen, ...extra });

/** Text as compared: lower case, digits for number words, joined compounds, light punctuation. */
export function canon(s) {
  let out = wordsToNumbers(norm(s));
  for (const [rx, to] of COMPOUNDS) out = out.replace(rx, to);
  // "10% off" on the page is "10 percent off" when spoken; "₹1,499" is "1499 rupees".
  out = out.replace(/(\d)\s*%/g, '$1 percent ');
  out = out.replace(/(\d),(?=\d{2,3}(?:\D|$))/g, '$1');
  out = out.replace(/(?:₹|\brs\.?|\binr)\s?(\d+(?:\.\d+)?)/g, '$1 rupees ').replace(/\$\s?(\d+(?:\.\d+)?)/g, '$1 dollars ')
    .replace(/€\s?(\d+(?:\.\d+)?)/g, '$1 euros ').replace(/£\s?(\d+(?:\.\d+)?)/g, '$1 pounds ');
  // "1–5 of 12" on the page is "1 to 5 of 12" when spoken. A plain hyphen is a range only between
  // two short numbers that rise ("1-5"), not inside a date or a phone number.
  out = out.replace(/(\d)\s*[\u2012-\u2015]\s*(?=\d)/g, '$1 to ');
  out = out.replace(/(?<![\d.,-])(\d{1,4})\s?-\s?(\d{1,4})(?![\d.,-])/g, (all, a, b) => (Number(b) > Number(a) ? `${a} to ${b}` : all));
  return out.replace(/[^\p{L}\p{N}%₹$€£./@+\- ]+/gu, ' ').replace(/\s+/g, ' ').trim();
}
const loose = (s) => canon(s).replace(/[^\p{L}\p{N}]/gu, '');

const rxEscape = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Are the words of `b` in `a`, as whole words and in that order? "active" is not in "inactive",
 * "10" is not in "110" or "10.50"; "check out" is in "Checkout now" (compounds may be joined).
 * Both arguments are already canon().
 */
function containsWords(a, b) {
  const words = b.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  if (!words.length) return false;
  const head = /^\d/.test(words[0]) ? '(?<![\\p{L}\\p{N}])(?<!\\d[.,])' : '(?<![\\p{L}\\p{N}])';
  const tail = /\d$/.test(words[words.length - 1]) ? '(?![\\p{L}\\p{N}])(?![.,]\\d)' : '(?![\\p{L}\\p{N}])';
  // Punctuation that was said is kept ("asha@ledger.test", "12/40", "3.2"): match the text as written first.
  if (new RegExp(head + rxEscape(b) + tail, 'u').test(a)) return true;
  return new RegExp(head + words.map(rxEscape).join('[^\\p{L}\\p{N}]*') + tail, 'u').test(a);
}

/**
 * Could `said` be a mis-hearing of `shown`? One letter apart, and not simply another form of
 * the same word: "Add" and "Added", "Apply" and "Applied" are different messages, and telling
 * them apart is often the whole point of the check.
 */
function misheard(shown, said) {
  if (shown === said) return true;
  if (/\d/.test(shown) || /\d/.test(said)) return false;
  if (Math.min(shown.length, said.length) < 4) return false;
  if (stem(shown) === stem(said) || shown.startsWith(said) || said.startsWith(shown)) return false;
  return editDistance(shown, said, 1) <= 1;
}

function fuzzyContains(haystack, needle) {
  const hw = canon(haystack).split(' ').filter(Boolean);
  const nw = canon(needle).split(' ').filter(Boolean);
  if (!nw.length || nw.length > hw.length) return false;
  for (let i = 0; i + nw.length <= hw.length; i++) {
    let ok = true;
    let slips = 0;
    for (let j = 0; j < nw.length; j++) {
      const a = hw[i + j].replace(/[^\p{L}\p{N}]/gu, '');
      const b = nw[j].replace(/[^\p{L}\p{N}]/gu, '');
      if (a === b) continue;
      if (!misheard(a, b)) { ok = false; break; }
      slips += 1;
    }
    // One slip in a phrase is a mis-hearing; a single word that differs is a different word.
    if (ok && slips <= 1 && nw.length > slips) return true;
  }
  return false;
}

/** Compare a shown string with an expected one. Returns { ok, fuzzy }. */
export function compareString(shown, op, value, quoted = false) {
  const a = canon(shown);
  const b = canon(value);
  const la = loose(shown);
  const lb = loose(value);
  const wordAligned = () => containsWords(a, b) || (lb.length >= 4 && la === lb);
  let ok = false;
  let fuzzy = false;
  switch (op) {
    case 'equals': ok = a === b || la === lb; break;
    case 'ne': return { ok: !(a === b || la === lb), fuzzy: false };
    case 'contains': ok = wordAligned(); break;
    case 'notContains': return { ok: !wordAligned(), fuzzy: false };
    case 'startsWith': ok = a.startsWith(b) || la.startsWith(lb); break;
    case 'endsWith': ok = a.endsWith(b) || la.endsWith(lb); break;
    default: ok = a === b;
  }
  if (!ok && !quoted && (op === 'equals' || op === 'contains')) {
    // Tolerate a mis-heard word ("oder placed" for "order placed").
    if (op === 'contains' && fuzzyContains(shown, value)) { ok = true; fuzzy = true; }
    if (op === 'equals' && a.split(' ').length === b.split(' ').length && fuzzyContains(shown, value)) { ok = true; fuzzy = true; }
  }
  return { ok, fuzzy };
}

function compareNumber(actual, e) {
  const v = e.value;
  switch (e.op) {
    case 'ne': return !numbersEqual(actual, v);
    case 'gt': return actual > v;
    case 'gte': return actual >= v;
    case 'lt': return actual < v;
    case 'lte': return actual <= v;
    case 'between': return actual >= Math.min(v, e.value2) && actual <= Math.max(v, e.value2);
    case 'approx': return Math.abs(actual - v) <= Math.max(Math.abs(v) * 0.05, 0.5);
    default: return numbersEqual(actual, v);
  }
}

const UNIT_PREFIX = { __proto__: null, INR: '₹', USD: '$', EUR: '€', GBP: '£' };
function fmtValue(n, unit) {
  const s = formatNumber(n);
  if (!unit) return s;
  if (UNIT_PREFIX[unit]) return `${UNIT_PREFIX[unit]}${s}`;
  if (unit === '%') return `${s}%`;
  return `${s} ${unit}`;
}

const NUM_OP = { __proto__: null, eq: 'is', ne: 'is not', gt: 'is more than', gte: 'is at least', lt: 'is less than', lte: 'is at most', approx: 'is about' };
function numberPhrase(e) {
  if (e.op === 'between') return `is between ${fmtValue(e.value, e.unit)} and ${fmtValue(e.value2, e.unit)}`;
  return `${NUM_OP[e.op] || 'is'} ${fmtValue(e.value, e.unit)}`;
}

const STR_OP = { __proto__: null, equals: 'says', contains: 'contains', notContains: 'does not contain', ne: 'does not say', startsWith: 'starts with', endsWith: 'ends with' };

function evidenceOf(d) {
  if (!d) return undefined;
  if (d.wire) return { eid: d.eid, label: labelOf(d), path: d.name, text: truncate(shownText(d), 120), wire: d.wire, tag: d.tag, to: d.to };
  return {
    eid: d.eid, label: labelOf(d), name: nameOf(d), sel: d.sel, loc: d.loc, role: d.role, tag: d.tag,
    testid: d.testid, id: d.id, cls: d.cls, text: truncate(shownText(d), 200), ctx: d.ctx, kinds: d.kinds
  };
}

function when(S, t) {
  if (!S.frame.trigger || t == null) return '';
  return `${relTime(t - S.frame.trigger.t)} after ${S.frame.triggerLabel}`;
}

function sim(a, b) {
  if (a === b) return 1;
  if (areSynonyms(a, b) || areSynonyms(stem(a), stem(b))) return 0.9;
  return wordSimilarity(a, b);
}

// ---------------------------------------------------------------------------
// Scene preparation
// ---------------------------------------------------------------------------

function prepare(world, frame) {
  let all = world.stateAt(frame.tEval);
  let now = all.filter((d) => d.vis);
  const win = world.window(frame.tBase, frame.tEval);
  const recent = new Set();
  for (const [eid, w] of win) if (w.appearedAt !== null || w.touched) recent.add(eid);
  // "this" and "it" follow the element even when the app rebuilt that part of the page:
  // the same thing, as a new DOM element.
  const find = (eid, recorded) => {
    const live = eid == null ? null : world.descAt(eid, frame.tEval);
    if (live) return live;
    const was = (eid == null ? null : world.descAt(eid, frame.tSay ?? frame.tEval)) || recorded || null;
    return (was && now.find((d) => sameThing(was, d))) || was;
  };
  const pointer = find(frame.pointerEid, frame.pointerDesc);
  const last = find(frame.lastEid, frame.trigger ? frame.trigger.el : null);
  // A service may act after it has answered. What it sends before the tester moves on counts.
  if (frame.tWire && frame.tWire > frame.tEval) {
    const have = new Set(now.map((d) => d.eid));
    for (const [eid, w] of world.window(frame.tBase, frame.tWire)) {
      const d = w.desc;
      if (!d || !d.wire || d.wire.dir === 'in') continue;
      win.set(eid, w);
      if (w.appearedAt !== null || w.touched) recent.add(eid);
      if (!have.has(eid) && d.vis && w.visibleAtEnd) { now.push(d); all.push(d); have.add(eid); }
    }
  }
  // A call a service made is something that happened, not something that is on show. One that
  // was made before the action in question says nothing about that action.
  const stale = (d) => Boolean(d.wire && d.wire.dir !== 'in' && !(win.get(d.eid) && (win.get(d.eid).appearedAt !== null || win.get(d.eid).touched)));
  if (now.some(stale)) {
    for (const d of now) if (stale(d)) win.delete(d.eid);
    all = all.filter((d) => !stale(d));
    now = now.filter((d) => !stale(d));
  }
  const opt = { aliasOf: frame.aliasOf, pointer, last, recent };
  const S = { world, frame, all, now, win, recent, scene: makeScene(now, opt), sceneAll: makeScene(all, opt) };
  // Until when what the service sends is looked at.
  S.tWire = frame.tWire && frame.tWire > frame.tEval ? frame.tWire : frame.tEval;
  // What a recorded service contributes: the request this is about, the calls it set off.
  S.wire = wireOf(S);
  return S;
}

/** Where things are, in words: a page for an app, a response for a service. */
const place = (S) => (S.world.wireOnly ? 'in the response' : 'on the page');

/** Resolve against what is visible; fall back to elements that exist but are hidden. */
function resolveTarget(target, S, want) {
  let r = resolve(target, S.scene, { want });
  if (r.el) return r;
  const hidden = resolve(target, S.sceneAll, { want });
  if (hidden.el) return { ...hidden, hidden: !hidden.el.vis };
  if (!r.near.length) r = { ...r, near: hidden.near };
  return r;
}

/**
 * What a phrase names, judged against everything shown at any point in this recording.
 * Used when it is not on the page now: knowing what it was turns "could not verify" into
 * "it is not there".
 */
function knownEarlier(target, S) {
  const shown = S.world.everShown();
  if (!shown.length) return null;
  return resolve(target, makeScene(shown, { aliasOf: S.frame.aliasOf }), {}).el || null;
}

function targetWords(t) {
  if (!t) return 'that';
  if (t.deictic && !(t.tokens && t.tokens.length)) return t.deictic === 'pointer' ? 'what you pointed at' : 'what you just used';
  return `"${t.phrase}"`;
}

function notFound(e, S, r) {
  const near = (r.near || []).map((d) => `"${nameOf(d)}"`).filter((v, i, a) => a.indexOf(v) === i).slice(0, 3);
  const deictic = e.target && e.target.deictic && !(e.target.tokens && e.target.tokens.length);
  let seen;
  if (deictic) {
    seen = e.target.deictic === 'pointer'
      ? 'EXPECT could not tell what you were pointing at. Hover the element while you speak, or name it.'
      : 'There was no earlier action for "it" to refer to. Name the element instead.';
  } else if (r.via === 'ordinal-out-of-range') {
    seen = `Only ${r.groupSize} ${targetWords(e.target)} found, so there is no #${e.target.ordinal}.`;
  } else {
    seen = S.wire && S.wire.waiting ? 'The response had not arrived yet.'
      : S.world.wireOnly && !S.wire.x && !S.now.length ? 'No request has been sent to the service yet, so there is nothing to check this against.'
        : `Nothing ${place(S)} matched ${targetWords(e.target)}.${near.length ? ` Closest: ${joinList(near, 'or')}.` : ''}`;
  }
  const src = sourceHint(e.target, S);
  const expected = e.understood || describeExpectation(e);
  if (!deictic && r.via !== 'ordinal-out-of-range' && e.target && e.target.tokens && e.target.tokens.length) {
    // Not finding it is only 'could not verify' when EXPECT has no idea what was meant. If the element
    // was on screen earlier, or the source defines it, then its absence is what was seen.
    const known = knownEarlier(e.target, S);
    // (On the wire each response has its own fields; one that is not in this response is simply not there.)
    if (known && !known.wire) {
      return verdict('mismatch', expected, `${capitalize(labelOf(known))} is not on the page`, { assertion: { type: 'visible', el: known }, source: src || undefined });
    }
    if (known && known.wire && S.wire && S.wire.x) {
      return verdict('mismatch', expected, `The response to ${wireLabel(S.wire.x)} has no ${targetWords(e.target)}`, { assertion: { type: 'field', path: known.name, present: true }, requests: [S.wire.x] });
    }
    if (src) {
      return verdict('mismatch', expected, `Nothing matching ${targetWords(e.target)} is on the page. The source defines it (${src.what} at ${src.where}), but it was not rendered.`, { source: src });
    }
  }
  return verdict('unverified', expected, seen, {
    reason: 'target-not-found', suggestions: near, source: src || undefined
  });
}

/**
 * "The status should be Active" on a table of five users, "the price should be 150" on a grid of
 * six products: several of the same kind of thing answer to the words equally well, and nothing
 * said which. If they all give the same verdict, that is the verdict. If not, EXPECT says so
 * instead of judging whichever came first.
 */
function peersDisagree(e, S, r, judge, first) {
  if (!r.el || r.via !== 'name' || e.target.quant === 'all') return null;
  const peers = alternatives(e.target, S.scene, r.el, { margin: TIE, limit: 60 }).filter((o) => sameKindOf(o, r.el));
  if (!peers.length) return null;
  const all = [{ d: r.el, v: first }, ...peers.map((d) => ({ d, v: judge(d) }))];
  if (new Set(all.map((x) => x.v.status)).size <= 1) return null;
  // Two messages sent to Slack are two things that happened, not two candidates for one thing:
  // "the message should say X" holds if one of them says it; "should not say X" if none does.
  if (all.every((x) => x.d.wire && x.d.wire.dir !== 'in')) {
    const negative = /^(?:ne|notContains)$/.test(e.op) || Boolean(e.not) || Boolean(e.negated) || Boolean(e._flipped);
    const hit = all.find((x) => x.v.status === (e._flipped ? 'match' : negative ? 'mismatch' : 'match'));
    const v = hit ? hit.v : first;
    v.notes = [...(v.notes || []), `${all.length} of these were sent; ${hit ? 'this is the one that decides it' : 'none of them says it'}`];
    return v;
  }
  const shown = [...new Set(all.map((x) => `"${truncate(shownText(x.d) || nameOf(x.d), 30)}"`))];
  return verdict('unverified', first.expected.replace(/^"[^"]*"/, capitalize(targetWords(e.target))),
    `${all.length} elements answer to ${targetWords(e.target)} and they are not all the same: ${shown.slice(0, 4).join(', ')}${shown.length > 4 ? ', …' : ''}. Point at the one you mean while you speak, or say which: "the first one", or whose it is.`,
    { reason: 'ambiguous-target', alternatives: all.slice(0, 6).map((x) => evidenceOf(x.d)) });
}

/** If a repo was X-rayed, say whether the source knows an element by that name. */
function sourceHint(target, S) {
  const lookup = S.frame.sourceLookup;
  if (!lookup || !target || !target.phrase) return null;
  try { return lookup(target) || null; } catch { return null; }
}

function withNotes(v, r, extra = []) {
  const notes = [...extra];
  if (r && r.heard && r.heard.size) {
    for (const [said, matched] of r.heard) notes.push(`heard "${said}", matched "${matched}"`);
  }
  if (r && r.hidden) notes.push('the element exists but is not visible');
  if (r && r.ambiguous && r.ambiguous.length) {
    v.alternatives = r.ambiguous.map(evidenceOf);
    notes.push(`${r.ambiguous.length + 1} elements fit that description; used ${labelOf(r.el, { ctx: true })}`);
  }
  if (r && r.via === 'context') notes.push('several elements fit; used the one in the row or card you had just used');
  if (r && r.via === 'pointer') notes.push('"this" = the element under your pointer');
  if (r && r.via === 'last') notes.push('"it" = the element you last used');
  if (notes.length) v.notes = notes;
  return v;
}

// ---------------------------------------------------------------------------
// text / value
// ---------------------------------------------------------------------------

function pickNumber(text, e) {
  const nums = extractNumbers(text);
  if (!nums.length) return null;
  if (nums.length === 1) return nums[0].value;
  // "2 items": the number in front of that word.
  if (e.literal) {
    const noun = stem(e.literal.split(' ').slice(1).join(' ').split(' ')[0] || '');
    const rx = /(\d[\d,.]*)\s+([a-zA-Z]+)/g;
    let m;
    while ((m = rx.exec(text))) if (noun && sim(stem(m[2].toLowerCase()), noun) >= 0.9) return Number(m[1].replace(/,/g, ''));
  }
  if (e.unit === '%') { const p = nums.find((n) => n.percent); if (p) return p.value; }
  if (e.unit && e.unit !== '%') {
    const cur = /(?:₹|\$|€|£|rs\.?|inr|usd)\s*([\d,]+(?:\.\d+)?)/i.exec(text);
    if (cur) return Number(cur[1].replace(/,/g, ''));
  }
  const fit = nums.find((n) => compareNumber(n.value, e));
  return (fit || nums[0]).value;
}

function evalTextOn(e, S, r, d) {
  const lbl = labelOf(d);
  const hidden = maskedVerdict(e, S, d, K);
  if (hidden) return hidden;
  // Asked of a whole object or list on the wire, a number is not something to guess at.
  if (e.valueType === 'number' && d.wire && (d.jt === 'object' || d.jt === 'array') && soleNumber(shownText(d)) === null) {
    const kid = S.scene.childrenOf(d).find((c) => soleNumber(shownText(c)) !== null);
    return verdict('unverified', `${lbl} ${numberPhrase(e)}`, `${capitalize(lbl)} is ${d.jt === 'array' ? 'a list' : 'an object'}, not a number. Say which value you mean${kid ? `, for example ${labelOf(kid)}` : ''}.`, { reason: 'not-a-number', element: evidenceOf(d) });
  }
  if (e.valueType === 'number') {
    let valueEl = d;
    let actual = null;
    let via;
    const shown = shownText(d);
    if (isFormControl(d)) actual = pickNumber(shown, e);
    else {
      const a = associatedNumber(d, S.scene);
      // "This must be five" while the pointer is over a whole list or panel: there is no one
      // number to compare, and picking one would be a guess.
      if (r && (r.via === 'pointer' || r.via === 'last') && a.value == null && a.many && a.many.length > 1 && !isInteractive(d)) {
        const what = r.via === 'pointer' ? 'What you pointed at' : 'What you last used';
        return verdict('unverified', `${what} ${numberPhrase(e)}`,
          `${what} holds several values (${a.many.slice(0, 4).map((n) => formatNumber(n)).join(', ')}${a.many.length > 4 ? ', …' : ''}), not one. Point at the number itself, or name it: "the cart count should be ${formatNumber(e.value)}".`,
          { reason: 'ambiguous-pointer', element: evidenceOf(d) });
      }
      valueEl = a.el;
      via = a.via;
      actual = a.value !== null && a.value !== undefined ? a.value : pickNumber(shownText(a.el), e);
    }
    const expected = `${lbl} ${numberPhrase(e)}`;
    if (actual === null || actual === undefined) {
      return verdict('mismatch', expected, shown ? `${lbl} shows "${truncate(shown, 80)}" - no number` : `${lbl} is empty`, {
        element: evidenceOf(d), assertion: { type: 'text', el: d, mode: 'number', op: e.op, value: e.value, value2: e.value2 }
      });
    }
    let ok = compareNumber(actual, e);
    const shownValue = shownText(valueEl);
    // A payment provider is sent 30000 for ₹300.00. Said with a currency, or matching only as
    // whole units, the amount that was said is in whole units.
    if (valueEl.minor && Number.isFinite(actual)) {
      const whole = actual / 100;
      const inWhole = compareNumber(whole, e);
      if (e.unit && e.unit !== '%' ? true : (!ok && inWhole && e.op === 'eq')) {
        return verdict(inWhole ? 'match' : 'mismatch', expected, `${lbl} is ${formatNumber(actual)}, which is ${fmtValue(whole, e.unit)} (the amount is sent in the smallest unit of the currency)`, {
          element: evidenceOf(valueEl), actual: whole,
          assertion: { type: 'text', el: valueEl, mode: 'number', op: e.op, value: e.value * 100, value2: e.value2 !== undefined ? e.value2 * 100 : undefined }
        });
      }
    }
    const seen = via === 'label'
      ? `${lbl} shows ${formatNumber(actual)} ("${truncate(shownValue, 60)}")`
      : `${lbl} shows ${/^[\s\d.,-]+$/.test(shownValue) ? formatNumber(actual) : `"${truncate(shownValue, 60)}"`}`;
    return verdict(ok ? 'match' : 'mismatch', expected, seen, {
      element: evidenceOf(valueEl), actual,
      assertion: { type: 'text', el: valueEl, mode: 'number', op: e.op, value: e.value, value2: e.value2 }
    });
  }

  // An object or a list on the wire shows what it holds; all of it counts.
  let shown = d.wire ? deepText(d, S) : shownText(d);
  const op = e.op;
  // "Should not say X" is true exactly when "should say X" is not, so both are worked out the
  // same way and the answer turned round at the end. (No allowance for mis-hearing, though:
  // that would let "should not say Add" fail on "Added".)
  const negative = op === 'ne' || op === 'notContains';
  const pos = op === 'ne' ? 'equals' : op === 'notContains' ? 'contains' : op;
  const exact = Boolean(e.quoted) || negative || Boolean(e._flipped);
  // "Current plan: Pro", "Last saved: never": asked what the current plan is, the answer is what
  // follows the label.
  const labelled = !isFormControl(d) && e.target && !e.target.deictic ? /^([^:]{2,40}):\s+(\S.*)$/.exec(shown) : null;
  if (labelled && pos === 'equals') {
    const said = (e.target.allTokens || e.target.tokens || []).concat(e.target.soft || []);
    const label = tokenize(labelled[1]);
    if (said.length && label.every((w) => said.some((q) => sim(q, w) >= 0.9))) shown = labelled[2];
  }
  let { ok, fuzzy } = compareString(shown, pos, e.value, exact);
  let mode = pos;
  // "says Suspended here", "should not say Active now": if the words as said are not there, the
  // last one may only have been an adverb - but not when it makes a label ("Pay now", "Click here").
  const shorter = e.valueAlt && !e.quoted && adverbTail(String(e.value), String(e.valueAlt)) ? String(e.valueAlt) : null;
  if (shorter && !ok) {
    const alt = compareString(shown, pos, shorter, exact);
    if (alt.ok) { ok = true; fuzzy = alt.fuzzy; }
  }
  // A dropdown may be described by the value it submits rather than the label it shows.
  if (d.tag === 'select' && d.value != null && String(d.value) !== shown && !ok) {
    ok = compareString(String(d.value), pos, e.value, exact).ok;
  }
  // "the first item should be masala chai": a card says more than its title.
  if (!ok && pos === 'equals' && !isInteractive(d) && !/^(?:heading)$/.test(d.role || '') && shown.length > String(e.value).length * 1.6 && !(d.wire && d.jt !== 'object' && d.jt !== 'array')) {
    let c = compareString(shown, 'contains', e.value, exact);
    if (!c.ok && shorter) c = compareString(shown, 'contains', shorter, exact);
    if (c.ok) { ok = true; fuzzy = c.fuzzy; mode = 'contains'; }
  }
  // "The order should be delivered", "the user should be an admin": said of an object, it is
  // about one of its fields.
  const about = !ok && pos === 'equals' ? (objectSays(d, e.value, S, K) || (shorter ? objectSays(d, shorter, S, K) : null)) : null;
  if (about) {
    const good = about.ok !== negative;
    return verdict(good ? 'match' : 'mismatch', `${lbl} ${negative ? 'is not' : 'is'} ${truncate(String(e.value), 60)}`, capitalize(about.seen), {
      element: evidenceOf(about.el), assertion: { type: 'text', el: about.el, mode: good === about.ok ? 'equals' : 'ne', value: shownText(about.el) }
    });
  }
  const expected = `${lbl} ${STR_OP[op] || 'says'} "${truncate(e.value, 80)}"`;

  // "the total should equal the subtotal": the value names another element.
  if (!ok && e.valueRef && !negative) {
    const other = resolveTarget(e.valueRef, S, 'number');
    if (other.el && other.el.eid !== d.eid) {
      const mine = associatedNumber(d, S.scene);
      const theirs = associatedNumber(other.el, S.scene);
      if (mine.value != null && theirs.value != null) {
        const same = numbersEqual(mine.value, theirs.value);
        return verdict(same ? 'match' : 'mismatch', `${lbl} equals ${labelOf(other.el)}`,
          `${lbl} shows ${formatNumber(mine.value)}; ${labelOf(other.el)} shows ${formatNumber(theirs.value)}`,
          { element: evidenceOf(mine.el), assertion: { type: 'text', el: mine.el, mode: 'number', op: 'eq', value: theirs.value } });
      }
      const same = canon(shown) === canon(shownText(other.el));
      return verdict(same ? 'match' : 'mismatch', `${lbl} equals ${labelOf(other.el)}`,
        `${lbl} shows "${truncate(shown, 60)}"; ${labelOf(other.el)} shows "${truncate(shownText(other.el), 60)}"`,
        { element: evidenceOf(d), assertion: { type: 'text', el: d, mode: 'equals', value: shownText(other.el) } });
    }
  }

  let seen = shown ? `${lbl} says "${truncate(shown, 100)}"` : `${lbl} is empty`;
  if (d.wire && d.jt === 'null') seen = `${lbl} is null`;
  else if (d.wire && (d.jt === 'number' || d.jt === 'boolean')) seen = `${lbl} is ${shown}`;
  const notes = [];
  if (fuzzy) notes.push('matched allowing for a mis-heard word');

  // A label that flashes ("Added", "Copied", "Saving…") and goes back: it did say that.
  if (!ok) {
    const flash = saidDuringWindow(d, S, (text) => compareString(text, pos, e.value, exact).ok || (mode !== pos && compareString(text, 'contains', e.value, exact).ok));
    if (flash) {
      ok = true;
      seen = `${lbl} said "${truncate(flash.text, 80)}" (${when(S, flash.t)})${shown ? `, then "${truncate(shown, 60)}"` : ''}`;
      notes.push('it had changed again by the time you finished speaking');
    }
  }
  if (negative) { ok = !ok; mode = op; }

  const out = verdict(ok ? 'match' : 'mismatch', expected, seen, {
    element: evidenceOf(d),
    assertion: { type: 'text', el: d, mode, value: e.value, field: isFormControl(d), select: d.tag === 'select' || undefined }
  });
  if (d.wire && d.failed) notes.push(`it was not delivered: ${d.wire.peer || 'the service'} answered ${d.failed}`);
  if (notes.length) out.notes = notes;
  return out;
}

const CALL_TO_ACTION = /^(?:pay|buy|shop|order|book|register|subscribe|download|start|try|join|apply|call|get|upgrade|install|watch|play|save|sign|log|check|continue|submit|donate|learn|click|tap|press|enter|type|search|drop|upload|paste|view|read|see|go|send|add|create|open|close|explore|discover|contact|request|reserve|claim|redeem|activate|verify|confirm|retry|resend|reload|refresh|update|scroll|swipe|come|stay|listen|chat|talk|ask|vote|share|follow|browse|select|choose|pick|edit|delete|remove|cancel|skip|next|back)$/;

/**
 * Was the end of what was said only an adverb ("says Suspended here"), rather than the end of a
 * label ("Pay now", "Click here", "Try again")? A short phrase that opens with an instruction is
 * a label; a report ("order placed now") or anything else is not.
 */
function adverbTail(full, short, labelWords = 3) {
  const words = short.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return false;
  const tail = full.toLowerCase().slice(short.length);
  // "as well", "at this point", "still": never the end of a label.
  if (/^(?:[, ]+(?:as well|too|also|though|either|instead|anymore|any more|any longer|at this point|by now|for now|at the moment|currently|still|already|at all|after that|after this|in this case|until then|until i do|altogether|at the same time|as before|like before|by default|initially|at first))+$/.test(tail)) return true;
  // "successfully", "correctly": part of what was expected to be said.
  if (/\b(?:successfully|correctly|properly|completely|entirely|immediately|instantly|automatically)\b/.test(tail)) return false;
  // "now", "here", "again", "yet": an adverb after a report, the end of a label after an instruction.
  if (isClause(short)) return true;
  return !(words.length <= labelWords && CALL_TO_ACTION.test(words[0]));
}

/** Texts the element showed between the action and the moment of judgement, oldest first. */
function saidDuringWindow(d, S, test) {
  const { world, frame } = S;
  if (!frame.trigger) return null;
  for (const v of world.hist.get(d.eid) || []) {
    if (v.t < frame.trigger.t || v.t > frame.tEval || !v.d || !v.d.vis) continue;
    const text = shownText(v.d);
    if (text && test(text)) return { text, t: v.t };
  }
  return null;
}

const IS_A = {
  __proto__: null,
  image: (d) => d.role === 'img' || /^(?:img|svg|picture|canvas|video)$/.test(d.tag || ''),
  button: (d) => d.role === 'button' || d.tag === 'button',
  link: (d) => d.role === 'link' || d.tag === 'a',
  heading: (d) => d.role === 'heading' || /^h[1-6]$/.test(d.tag || ''),
  checkbox: (d) => d.role === 'checkbox' || d.role === 'switch',
  field: (d) => isFormControl(d),
  dropdown: (d) => d.role === 'combobox' || d.role === 'listbox' || d.tag === 'select'
};
const IS_A_ALIAS = { __proto__: null, picture: 'image', photo: 'image', img: 'image', icon: 'image', logo: 'image', title: 'heading', header: 'heading', input: 'field', textbox: 'field', 'text box': 'field', 'text field': 'field', select: 'dropdown', 'drop down': 'dropdown', hyperlink: 'link' };

/**
 * Said while pointing, when the pointed element itself does not say it:
 *   "this is the image"        is about what kind of thing it is
 *   "this is Tanush Singhal"   with the pointer resting on one word of the heading
 */
function evalPointed(e, S, r) {
  const what = r.via === 'pointer' ? 'What you pointed at' : 'What you last used';
  const said = canon(String(e.value)).replace(/^(?:the|a|an) /, '');
  const type = IS_A[said] ? said : IS_A_ALIAS[said];
  const near = [r.el, ...S.scene.parentsOf(r.el).slice(0, 3)];
  if (type) {
    const article = /^[aeiou]/.test(type) ? 'an' : 'a';
    const hit = [...near, ...S.now.filter((o) => o.p === r.el.eid && o.vis)].find((d) => IS_A[type](d));
    if (hit) {
      return verdict('match', `${what} is ${article} ${type}`, `${capitalize(labelOf(hit))} is ${article} ${type}`, {
        element: evidenceOf(hit), assertion: { type: 'visible', el: hit }, notes: ['"this" = the element under your pointer']
      });
    }
    return verdict('mismatch', `${what} is ${article} ${type}`, `${capitalize(labelOf(r.el))} is not ${article} ${type}`, { element: evidenceOf(r.el) });
  }
  // A button or a field is a whole thing: what it says is its own label. Only a fragment of a
  // sentence (one word of a heading) stands for the sentence around it.
  if (isInteractive(r.el)) return null;
  for (const d of near.slice(1)) {
    const text = shownText(d);
    if (!text || text.length > 160) break;
    if (isInteractive(d) || S.now.some((o) => isInteractive(o) && S.scene.isAncestor(d, o))) break;
    const v = evalTextOn({ ...e, op: 'contains' }, S, r, d);
    if (v.status === 'match') {
      v.notes = [...(v.notes || []), 'matched the element around the word you pointed at'];
      return v;
    }
  }
  return null;
}

/** "number of users", "total number of tasks", "users count" -> the noun whose number is meant. */
function measuredNoun(t) {
  const phrase = String(t.phrase || '');
  const of = /^(?:total |overall )?(?:number|count|no|amount|quantity) of (?:the |all (?:the )?)?(.+)$/.exec(phrase);
  if (of) return of[1];
  const tail = /^(?:total |overall )?(.+?) (?:count|counter)$/.exec(phrase);
  return tail ? tail[1] : null;
}

/**
 * "The number of users should be 5". A page can answer that two ways: a figure it shows under
 * that name ("Total users 12") and the things themselves, counted (five rows). When they agree,
 * or only one exists, that is the answer. When they differ, a number that fits either was meant;
 * one that fits neither is wrong.
 */
function evalMeasure(e, S, noun) {
  // Something that goes by the whole name ("cart count" on a cart badge) is what was meant.
  const whole = resolveTarget(e.target, S, 'number');
  if (whole.el && nameCoverage(e.target.allTokens || e.target.tokens || [], whole.el, S.scene) >= 0.85) return null;
  const nounTarget = makeTarget(noun);
  const readings = [];
  let shown = null;
  for (const d of S.now) {
    const n = soleNumber(shownText(d));
    if (n === null || (d.wire && (d.jt === 'object' || d.jt === 'array'))) continue;
    const { score, base } = scoreElement(nounTarget, d, S.scene, 'number');
    if (base < NAME_FLOOR || score < ACCEPT) continue;
    if (!shown || score > shown.score) shown = { d, score, value: n };
  }
  // In a response the figure often sits beside the list: { "users": [...], "total": 5 }.
  if (!shown && S.wire) {
    const beside = totalBeside(nounTarget, S, resolveGroup);
    if (beside) shown = { d: beside, score: 1, value: soleNumber(shownText(beside)) };
  }
  if (shown) {
    readings.push({ value: shown.value, seen: `${labelOf(shown.d)} shows ${formatNumber(shown.value)}`, element: shown.d, assertion: { type: 'text', el: shown.d, mode: 'number', op: e.op, value: e.value, value2: e.value2 } });
  }
  const g = resolveGroup(nounTarget, S.scene);
  // With a figure on the page, only real rows, cards or list items are another way of counting.
  const countable = g.via === 'children' || g.via === 'empty' || g.via === 'text' || (g.via === 'elements' && g.members.length > 0 && g.members.every((d) => isItemLike(d)));
  if (g.count !== null && (countable || !shown) && !(shown && g.via === 'text' && g.textEl && g.textEl.eid === shown.d.eid)) {
    const names = g.members.slice(0, 4).map((d) => `"${truncate(nameOf(d), 30)}"`);
    const where = g.container ? ` in ${labelOf(g.container)}` : '';
    const seen = g.via === 'text' ? `${labelOf(g.textEl)} says "${truncate(shownText(g.textEl), 60)}"`
      : g.count === 0 ? `none found${where}` : `${g.count} found${where}${names.length ? `: ${names.join(', ')}${g.members.length > 4 ? ', …' : ''}` : ''}`;
    readings.push({ value: g.count, seen, element: g.members[0] || g.textEl || g.container, group: g.members, assertion: { type: 'count', members: g.members, container: g.container, textEl: g.textEl, op: e.op, value: e.value, via: g.via } });
  }
  if (!readings.length) return null;
  // "The total number of users" is the figure the page calls a total, when it has one.
  if (shown && readings.length > 1 && /\b(?:total|overall)\b/.test(e.target.phrase) && [...allWordsOf(shown.d, S.scene)].some((w) => /^(?:total|overall|all)$/.test(w))) readings.length = 1;
  const expected = `"${e.target.phrase}" ${numberPhrase(e)}`;
  const fits = readings.filter((r) => compareNumber(r.value, e));
  const pick = fits[0] || readings[0];
  const distinct = new Set(readings.map((r) => r.value)).size > 1;
  const everything = capitalize(readings.map((r) => r.seen).join('; '));
  if (distinct && fits.length && fits.length < readings.length && e.op !== 'eq') {
    return verdict('unverified', expected, `${everything}. Those differ, so say which is meant: the figure, or how many are listed.`, { reason: 'ambiguous-count', element: evidenceOf(pick.element) });
  }
  const out = verdict(fits.length ? 'match' : 'mismatch', expected, fits.length ? capitalize(pick.seen) : everything, {
    actual: pick.value, element: evidenceOf(pick.element), group: pick.group ? pick.group.slice(0, 12).map(evidenceOf) : undefined, assertion: pick.assertion
  });
  if (fits.length && distinct) out.notes = [`also on the page: ${readings.filter((r) => r !== pick).map((r) => r.seen).join('; ')}`];
  return out;
}

/** "the toast should say ...": a target named only by what kind of thing it is. */
function resolveKind(target, S) {
  const entries = [...S.win.values()].filter((w) => w.visibleAtEnd || w.appearedAt !== null);
  const found = findKind(target, entries, S.sceneAll, undefined, { undelivered: true });
  const hit = found.find((f) => f.visibleAtEnd) || found[0];
  return hit ? { el: hit.desc, score: 1, ambiguous: [], near: [], heard: new Map(), via: 'kind', transient: !hit.visibleAtEnd } : null;
}

function evalText(e, S) {
  // What is said of a service that is not about an element at all: its status, the response as a whole.
  const early = textBeforeResolving(e, S, K);
  if (early) return early.redo ? evalText(early.redo, S) : early;
  // "Should not say X" is the opposite of "should say X", worked out in exactly the same way -
  // including which of several elements is taken to be the one that was meant. (Not for "all the
  // buttons" or "name and email": there, not-all is not none.)
  if (e.valueType !== 'number' && (e.op === 'ne' || e.op === 'notContains') && !e._flipped && e.target && e.target.quant !== 'all' && !e.target.parts) {
    const posOp = e.op === 'ne' ? 'equals' : 'contains';
    const v = evalText({ ...e, op: posOp, _flipped: true, understood: undefined }, S);
    if (v.expected) v.expected = v.expected.replace(` ${STR_OP[posOp]} "`, ` ${STR_OP[e.op]} "`);
    // Turned round only when something was found and read; a missing element stays a mismatch.
    if (v.element && (v.status === 'match' || v.status === 'mismatch')) {
      v.status = v.status === 'match' ? 'mismatch' : 'match';
      if (v.assertion && v.assertion.type === 'text') v.assertion = { ...v.assertion, mode: e.op };
    }
    return v;
  }
  const want = e.valueType === 'number' ? 'number' : undefined;
  if (e.target && e.target.kindOf && !(e.target.tokens && e.target.tokens.length) && !e.target.deictic) {
    // "The notifications should be 3": a number is shown by a counter that goes by that name.
    if (e.valueType === 'number') {
      const words = tokenize(e.target.phrase).filter((w) => !TARGET_STOPWORDS.has(w));
      const counter = resolveTarget({ phrase: e.target.phrase, tokens: words, allTokens: words }, S, 'number');
      if (counter.el && associatedNumber(counter.el, S.scene).value != null) return withNotes(evalTextOn(e, S, counter, counter.el), counter);
    }
    const k = resolveKind(e.target, S);
    const noun = KIND_NOUN[e.target.kindOf] || `a ${e.target.kindOf}`;
    if (!k) {
      const what = e.valueType === 'number' ? numberPhrase(e) : `${STR_OP[e.op] || 'says'} "${truncate(e.value, 80)}"`;
      return verdict('mismatch', `${capitalize(noun)} ${what}`, `No ${noun.replace(/^an? /, '')} is shown${describeNew(S)}`, {
        assertion: e.valueType === 'string' ? { type: 'textShown', text: String(e.value) } : undefined
      });
    }
    return withNotes(evalTextOn(e, S, k, k.el), k, k.transient ? ['it was gone again by the time you finished speaking'] : []);
  }
  const split = splitParts(e, S, evalText, want);
  if (split) return split;
  if (e.valueType === 'number' && e.target && !e.target.deictic && !e.target.kindOf && !e._split) {
    const noun = measuredNoun(e.target);
    const measured = noun ? evalMeasure(e, S, noun) : null;
    if (measured) return measured;
  }
  const r = resolveTarget(e.target, S, want);
  if (!r.el) return notFound(e, S, r);
  if (e.target.quant === 'all' && r.group && r.group.length > 1) return evalAll(e, S, r, (d) => evalTextOn(e, S, r, d));
  const first = evalTextOn(e, S, r, r.el);
  if (first.status === 'mismatch' && (r.via === 'pointer' || r.via === 'last') && e.valueType !== 'number' && /^(?:equals|contains|startsWith|endsWith)$/.test(e.op)) {
    const around = evalPointed(e, S, r);
    if (around) return around;
  }
  const unclear = peersDisagree(e, S, r, (d) => evalTextOn(e, S, r, d), first);
  if (unclear) return unclear;
  // Several elements can answer to one word ("coupon": the field, the button, the message).
  // If the best guess does not say it and another one does, that is the one that was meant -
  // but never another of the same kind of thing (a different row's status).
  if (first.status === 'mismatch' && e.valueType !== 'number' && !e.valueRef && /^(?:equals|contains|startsWith|endsWith)$/.test(e.op)) {
    for (const other of alternatives(e.target, S.scene, r.el)) {
      if (sameKindOf(other, r.el)) continue;
      const v = evalTextOn(e, S, r, other);
      if (v.status !== 'match') continue;
      v.notes = [...(v.notes || []), `several elements answer to ${targetWords(e.target)}; this is the one that says it`];
      return v;
    }
  }
  return withNotes(first, r);
}

// ---------------------------------------------------------------------------
// state
// ---------------------------------------------------------------------------

const WANT_FOR_STATE = {
  __proto__: null,
  disabled: 'control', enabled: 'control', checked: 'toggle', unchecked: 'toggle', focused: 'focus', blurred: 'focus',
  empty: 'field', filled: 'field', required: 'field', optional: 'field', readonly: 'field', editable: 'field',
  invalid: 'field', valid: 'field', selected: 'select', unselected: 'select', active: 'select', inactive: 'select',
  on: 'onoff', off: 'onoff', open: 'expand', closed: 'expand', expanded: 'expand', collapsed: 'expand'
};

/** Words in an element's class list: "nav-link is-active" -> nav, link, is, active. */
const classWords = (d) => tokenize(String(d.cls || ''));
const marked = (d, words) => { const mine = classWords(d); return words.find((w) => mine.includes(w)) || null; };

const SELECT_MARKS = ['active', 'selected', 'current', 'chosen'];
const ON_MARKS = ['on', 'active', 'checked', 'enabled'];
const OFF_MARKS = ['off', 'inactive', 'unchecked'];
const OPEN_MARKS = ['open', 'opened', 'expanded', 'show', 'shown'];
const CLOSED_MARKS = ['closed', 'collapsed'];

/** The element, and a wrapper that holds nothing else (an <li class="active"> around its link). */
function withWrapper(d, S) {
  const parent = d.p ? S.scene.byEid.get(d.p) : null;
  if (!parent || isInteractive(parent)) return [d];
  const text = squash(parent.text || '');
  return text && text === squash(d.text || '') ? [d, parent] : [d];
}

/**
 * Is this the chosen one among its peers (a tab, an option, a nav link, a filter button)?
 * Returns { yes, how } or null when nothing here is ever marked as chosen.
 */
function selection(d, S) {
  const st = d.st || {};
  if (st.selected) return { yes: true, how: 'aria-selected' };
  if (st.pressed) return { yes: true, how: 'aria-pressed' };
  if (st.current) return { yes: true, how: 'aria-current' };
  if (st.checked && isCheckable(d)) return { yes: true, how: 'checked' };
  const own = withWrapper(d, S);
  for (const o of own) {
    const cls = marked(o, SELECT_MARKS);
    if (cls) return { yes: true, how: 'class', cls, on: o };
  }
  if (isCheckable(d)) return { yes: false, how: 'checked' };
  if (st.selectable || /^(?:tab|option)$/.test(d.role || '') || d.tag === 'option') {
    return { yes: false, how: /^(?:tab|option)$/.test(d.role || '') || d.tag === 'option' ? 'aria-selected' : 'aria-pressed' };
  }
  // Nothing on it says so. It is "not selected" only if one of its peers is marked as the chosen one.
  for (const o of own) {
    for (const peer of S.now) {
      if (peer.eid === o.eid || peer.p !== o.p || peer.tag !== o.tag) continue;
      const ps = peer.st || {};
      if (ps.current) return { yes: false, how: 'aria-current' };
      if (ps.selected) return { yes: false, how: 'aria-selected' };
      if (ps.pressed) return { yes: false, how: 'aria-pressed' };
      const cls = marked(peer, SELECT_MARKS);
      if (cls) return { yes: false, how: 'class', cls, on: o };
    }
  }
  return null;
}

/** Enabled or disabled, for things that can be either. */
function ability(d) {
  const st = d.st || {};
  if (st.disabled) return { yes: false, how: 'disabled' };
  const cls = marked(d, ['disabled']);
  if (cls) return { yes: false, how: 'class', cls, note: 'read from its "disabled" class' };
  return isInteractive(d) ? { yes: true, how: 'disabled' } : null;
}

/** Expanded or collapsed, for things that say so themselves (aria-expanded, <details>). */
function expansion(d, S) {
  const st = d.st || {};
  if (st.expandable || st.expanded) {
    // A <summary> speaks for the <details> around it.
    const details = d.tag === 'summary' && d.p ? S.sceneAll.byEid.get(d.p) : null;
    if (d.tag === 'details' || (details && details.tag === 'details')) return { yes: Boolean(st.expanded), how: 'open', on: details && details.tag === 'details' ? details : d };
    return { yes: Boolean(st.expanded), how: 'aria-expanded' };
  }
  if (d.tag === 'dialog') return { yes: Boolean(st.open) && Boolean(d.vis), how: 'open' };
  const open = marked(d, OPEN_MARKS);
  if (open && d.vis) return { yes: true, how: 'class', cls: open };
  const closed = marked(d, CLOSED_MARKS);
  if (closed) return { yes: false, how: 'class', cls: closed, positive: false };
  return null;
}

/**
 * The state an element is in, along the axis the expectation asks about.
 * Returns { actual, how?, on?, cls?, note? }, { unclear } when the word has two readings here that
 * disagree, or null when this is not something that has that state.
 */
function readState(op, d, S) {
  const st = d.st || {};
  const pick = (r, yes, no) => (r ? { ...r, actual: r.yes ? yes : no, yesName: yes } : null);
  switch (op) {
    case 'disabled': case 'enabled': return pick(ability(d), 'enabled', 'disabled');
    case 'checked': case 'unchecked':
      if (!isCheckable(d) && st.checked === undefined && st.pressed === undefined && !st.selectable) return null;
      if (isCheckable(d)) return { actual: st.checked ? 'checked' : 'unchecked', how: 'checked', yesName: 'checked' };
      return { actual: st.checked || st.pressed || st.selected ? 'checked' : 'unchecked', how: st.selected ? 'aria-selected' : 'aria-pressed', yesName: 'checked' };
    case 'selected': case 'unselected': return pick(selection(d, S), 'selected', 'unselected');
    case 'on': case 'off': {
      if (isCheckable(d)) return { actual: st.checked ? 'on' : 'off', how: 'checked', yesName: 'on' };
      if (st.pressed || st.selected) return { actual: 'on', how: st.pressed ? 'aria-pressed' : 'aria-selected', yesName: 'on' };
      if (st.selectable) return { actual: 'off', how: 'aria-pressed', yesName: 'on' };
      const on = marked(d, ON_MARKS);
      if (on) return { actual: 'on', how: 'class', cls: on, yesName: 'on' };
      const off = marked(d, OFF_MARKS);
      if (off) return { actual: 'off', how: 'class', cls: off, positive: false, yesName: 'on' };
      return null;
    }
    case 'active': case 'inactive': {
      const able = ability(d);
      // On a checkbox the word could mean ticked or usable; a verdict only when both say the same.
      if (/^checkbox$/.test(d.role || '') && able) {
        const ticked = Boolean(st.checked);
        if (ticked === able.yes) return { actual: ticked ? 'active' : 'inactive', how: 'checked', yesName: 'active' };
        return { unclear: `"${op}" could mean ticked or usable here: ${labelOf(d)} is ${ticked ? 'ticked' : 'not ticked'} and ${able.yes ? 'enabled' : 'disabled'}. Say "checked" or "enabled" instead.` };
      }
      const sel = selection(d, S);
      if (sel) return pick(sel, 'active', 'inactive');
      return pick(able, 'active', 'inactive');
    }
    case 'open': case 'closed': return pick(expansion(d, S), 'open', 'closed');
    case 'expanded': case 'collapsed': return pick(expansion(d, S), 'expanded', 'collapsed');
    case 'focused': case 'blurred': return { actual: st.focused ? 'focused' : 'blurred' };
    case 'required': case 'optional': return isFormControl(d) || st.required ? { actual: st.required ? 'required' : 'optional' } : null;
    case 'readonly': case 'editable': return isFormControl(d) ? { actual: st.readonly || st.disabled ? 'readonly' : 'editable' } : null;
    case 'invalid': case 'valid': return isFormControl(d) || st.invalid ? { actual: st.invalid ? 'invalid' : 'valid' } : null;
    case 'busy': case 'idle': {
      const spinning = st.busy || (d.kinds || []).includes('spinner') || S.now.some((o) => o.p === d.eid && (o.kinds || []).includes('spinner'));
      return { actual: spinning ? 'busy' : 'idle' };
    }
    case 'empty': case 'filled': {
      if (isFormControl(d)) return { actual: String(d.value ?? '') === '' ? 'empty' : 'filled' };
      const text = shownText(d);
      const hasItems = S.now.some((o) => o.p === d.eid && o.vis);
      if (!text && !hasItems) return { actual: 'empty' };
      if (/\b(?:is empty|empty|no items|nothing (?:here|yet|to show)|no results|0 items|nothing in)\b/i.test(text)) return { actual: 'empty' };
      return { actual: 'filled' };
    }
    default: return null;
  }
}

const NEGATORS = new Set(['not', 'no', 'non', 'never', 'un', 'isnt', 'without']);

/** Does a short label say this word? "Active" and "Status: Active" do; "Inactive" and "Not active" do not. */
function saysWord(shown, word) {
  const a = canon(shown).split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  const b = canon(word).split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  if (!b.length || b.length > a.length) return false;
  const at = a.length - b.length;
  for (let i = 0; i < b.length; i++) if (a[at + i] !== b[i]) return false;
  return at === 0 || !NEGATORS.has(a[at - 1]);
}

const STATUS_HINT = /^(?:status|state|badge|chip|tag|pill|indicator|flag|stage|phase)$/;

/**
 * A label that shows a status ("Active", "Suspended", "Pending") rather than a control that is
 * in one. Its words are what there is to check.
 */
function isStatusLabel(d, target) {
  if (!d || isInteractive(d)) return false;
  const shown = shownText(d);
  if (!shown || shown.length > 40) return false;
  if (d.col || /^(?:cell|gridcell)$/.test(d.role || '') || (d.kinds || []).includes('badge')) return true;
  if (tokenize(`${d.cls || ''} ${d.testid || ''} ${isGeneratedId(d.id) ? '' : d.id || ''}`).some((w) => STATUS_HINT.test(w))) return true;
  if (target && (target.allTokens || target.tokens || []).some((w) => STATUS_HINT.test(w))) return true;
  return Boolean(lookupState(canon(shown)));
}

function stateAsText(e, S, d) {
  if (!e.word || !isStatusLabel(d, e.target)) return null;
  const lbl = labelOf(d);
  const shown = shownText(d);
  const same = saysWord(shown, e.word);
  const out = verdict(same !== Boolean(e.not) ? 'match' : 'mismatch', `${lbl} ${e.not ? 'does not say' : 'says'} "${e.word}"`, `${lbl} says "${truncate(shown, 60)}"`, {
    element: evidenceOf(d), assertion: { type: 'text', el: d, mode: e.not ? 'notContains' : 'contains', value: e.word }
  });
  out.notes = ['it is a label, so its words were compared'];
  return out;
}

const article = (word) => (/^[aeiou]/i.test(word) ? 'an' : 'a');

function evalStateOn(e, S, d) {
  const lbl = labelOf(d);
  const word = STATE_WORDS[e.op] || e.op;
  const expected = `${lbl} is ${word}`;
  // On the wire a state is a field: a flag, or a status that says the word.
  const onWire = stateOnWire(e, S, d, K);
  if (onWire) return onWire;
  // A status label is read as words; a control is read by the state it is in.
  const asText = stateAsText(e, S, d);
  if (asText) return asText;
  const read = readState(e.op, d, S);
  if (!read) {
    const what = d.role || d.tag || 'element';
    return verdict('unverified', expected, `${lbl} is not something EXPECT can read as ${word} or not (it is ${article(what)} ${what}).`, {
      reason: 'not-applicable', element: evidenceOf(d)
    });
  }
  if (read.unclear) return verdict('unverified', expected, read.unclear, { reason: 'ambiguous-state', element: evidenceOf(d) });
  const actual = read.actual;
  let seen = `${lbl} is ${STATE_WORDS[actual] || actual}`;
  if ((e.op === 'empty' || e.op === 'filled') && actual === 'filled') {
    const shown = shownText(d);
    seen = isFormControl(d) ? `${lbl} contains "${truncate(shown, 60)}"` : `${lbl} shows "${truncate(shown, 80)}"`;
  }
  const out = verdict(actual === e.op ? 'match' : 'mismatch', expected, seen, {
    element: evidenceOf(d),
    assertion: { type: 'state', el: read.on || d, op: e.op, field: isFormControl(d), how: read.how, cls: read.cls, positive: read.positive, holds: read.yesName ? e.op === read.yesName : undefined }
  });
  const notes = [];
  if (read.how === 'class') notes.push(`read from its "${read.cls}" class`);
  if (notes.length) out.notes = notes;
  return out;
}

const AS_PRESENCE = { __proto__: null, open: 'present', closed: 'gone', expanded: 'present', collapsed: 'gone' };

/**
 * "the menu should be open", "the dialog should be closed". Something that says whether it is
 * expanded answers for itself; a status label is read as words; anything else is open when it
 * is on the page and closed when it is not.
 */
function evalOpenClosed(e, S) {
  const t = e.target;
  const asPresence = () => evalExists({ ...e, kind: 'exists', op: AS_PRESENCE[e.op] }, S);
  // "the checkout page should open" is about where you are.
  if (t.typeHint === 'page' && t.tokens && t.tokens.length) return asPresence();
  const bareKind = t.kindOf && !(t.tokens && t.tokens.length) && !t.deictic;
  if (!bareKind) {
    const r = resolveTarget(t, S, 'expand');
    if (r.el) {
      const pool = [r.el, ...alternatives(t, S.sceneAll, r.el, { want: 'expand', margin: 0.2 })];
      const says = pool.find((d) => !isStatusLabel(d, t) && readState(e.op, d, S));
      if (says) return withNotes(evalStateOn(e, S, says), says === r.el ? r : null);
      if (r.el.vis && isStatusLabel(r.el, t) && (lookupState(canon(shownText(r.el))) || saysWord(shownText(r.el), e.word || ''))) {
        return withNotes(stateAsText(e, S, r.el), r);
      }
      // Whether a native dropdown is showing its options is not in the page at all.
      if (r.el.vis && (r.el.tag === 'select' || (r.el.role === 'combobox' && !t.kindOf))) {
        return verdict('unverified', `${labelOf(r.el)} is ${STATE_WORDS[e.op] || e.op}`, `EXPECT cannot see whether ${labelOf(r.el)} is showing its options. Say what should be selected in it instead.`, {
          reason: 'not-applicable', element: evidenceOf(r.el)
        });
      }
    }
  }
  return asPresence();
}

function evalState(e, S) {
  const want = WANT_FOR_STATE[e.op];
  const split = splitParts(e, S, evalState, want);
  if (split) return split;
  if (AS_PRESENCE[e.op]) return evalOpenClosed(e, S);
  const r = resolveTarget(e.target, S, want);
  if (!r.el) return notFound(e, S, r);
  if (e.target.quant === 'all' && r.group && r.group.length > 1) return evalAll(e, S, r, (d) => evalStateOn(e, S, d));
  if ((e.op === 'empty' || e.op === 'filled') && r.el.wire) return withNotes(emptinessOnWire(e, S, r.el, K), r);
  if ((e.op === 'empty' || e.op === 'filled') && !isFormControl(r.el)) return evalEmptiness(e, S, r);
  const first = evalStateOn(e, S, r.el);
  const unclear = peersDisagree(e, S, r, (d) => evalStateOn(e, S, d), first);
  if (unclear) return unclear;
  // Several elements can answer to one name (a label and the checkbox it labels). If the best
  // guess cannot be in this state and another one can, that is the one that was meant.
  if (first.status === 'unverified' && first.reason === 'not-applicable') {
    for (const other of alternatives(e.target, S.scene, r.el, { want, margin: 0.25 })) {
      const v = evalStateOn(e, S, other);
      if (v.status !== 'unverified') return withNotes(v, null, [`several elements answer to ${targetWords(e.target)}; this is the one that can be ${STATE_WORDS[e.op] || e.op}`]);
    }
  }
  return withNotes(first, r);
}

/**
 * "the cart should be empty" about something that is not a field. The word may name a link,
 * an icon, a heading and a list all at once; what answers the question is whichever of them
 * shows how much is in it.
 */
function evalEmptiness(e, S, r) {
  const pool = [r.el, ...alternatives(e.target, S.scene, r.el, { margin: 0.3, limit: 14 })];
  const expected = `${capitalize(targetWords(e.target))} is ${e.op === 'empty' ? 'empty' : 'not empty'}`;
  const done = (state, seen, d, assertion) => verdict(state === e.op ? 'match' : 'mismatch', expected, seen, { element: evidenceOf(d), assertion });
  const visibleKids = (d) => S.now.filter((o) => o.p === d.eid && o.vis);

  // 1. It says so itself: "Your cart is empty."
  for (const d of pool) {
    const text = shownText(d);
    if (text && text.length <= 160 && EMPTY_TEXT.test(text) && !isInteractive(d)) {
      return done('empty', `${labelOf(d)} says "${truncate(text, 80)}"`, d, { type: 'visible', el: d });
    }
  }
  // 2. Something that holds a set of things: count them.
  for (const d of pool) {
    if (isInteractive(d) || !isCollectionLike(d)) continue;
    const n = visibleKids(d).length;
    return done(n ? 'filled' : 'empty', n ? `${labelOf(d)} has ${n} ${n === 1 ? 'entry' : 'entries'}` : `${labelOf(d)} has nothing in it`, d, { type: 'state', el: d, op: n ? 'filled' : 'empty' });
  }
  // 3. A counter next to it: the badge on a cart icon.
  for (const d of pool) {
    const n = soleNumber(shownText(d));
    const counter = (d.kinds || []).includes('badge') || /\b(?:count|counter|badge|qty|quantity)\b/i.test(`${d.cls || ''} ${d.testid || ''}`.replace(/[-_]/g, ' '));
    if (n === null || !counter) continue;
    return done(n === 0 ? 'empty' : 'filled', `${labelOf(d)} shows ${formatNumber(n)}`, d, { type: 'text', el: d, mode: 'number', op: e.op === 'empty' ? 'eq' : 'ne', value: 0 });
  }
  // 4. The element itself, by what it contains.
  if (!isInteractive(r.el)) return withNotes(evalStateOn(e, S, r.el), r);
  return verdict('unverified', expected, `Nothing on this page shows whether ${targetWords(e.target)} is empty. Say what should be shown instead, for example "the cart count should be zero".`, {
    reason: 'not-applicable', element: evidenceOf(r.el)
  });
}

/** "both buttons should be disabled": every member must pass. */
function evalAll(e, S, r, judge) {
  const results = r.group.map((d) => ({ d, v: judge(d) }));
  const bad = results.filter((x) => x.v.status === 'mismatch');
  const first = (bad[0] || results[0]).v;
  const expected = `all ${r.group.length} ${targetWords(e.target)}: ${first.expected.replace(/^"[^"]*"(?: \w+)? /, '')}`;
  if (!bad.length) return verdict('match', expected, `all ${r.group.length} do`, { element: first.element, assertion: first.assertion, group: r.group.map(evidenceOf) });
  return verdict('mismatch', expected, `${bad.length} of ${r.group.length} do not: ${bad.slice(0, 3).map((x) => x.v.seen).join('; ')}`, {
    element: first.element, assertion: first.assertion, group: bad.map((x) => evidenceOf(x.d))
  });
}

/** "name and email should be empty": when the phrase is not one element, try each part. */
function splitParts(e, S, evaluator, want) {
  const parts = e.target && e.target.parts;
  if (!parts || parts.length < 2 || e._split) return null;
  const targets = parts.map((p) => ({ ...e.target, phrase: p, parts: undefined, tokens: tokenize(p), allTokens: tokenize(p) }));
  // It is a list only if each part is a different element. "Terms and conditions" is one checkbox.
  const found = targets.map((t) => resolveTarget(t, S, want).el);
  if (!found.every(Boolean) || new Set(found.map((d) => d.eid)).size !== found.length) return null;
  const subs = targets.map((t) => evaluator({ ...e, target: t, _split: true, understood: undefined }, S));
  if (subs.some((v) => v.status === 'unverified')) return null;
  const bad = subs.filter((v) => v.status === 'mismatch');
  return verdict(bad.length ? 'mismatch' : 'match', subs.map((v) => v.expected).join('; '), (bad.length ? bad : subs).map((v) => v.seen).join('; '), {
    element: (bad[0] || subs[0]).element, assertion: (bad[0] || subs[0]).assertion,
    parts: subs.map((v) => ({ status: v.status, expected: v.expected, seen: v.seen, element: v.element, assertion: v.assertion }))
  });
}

// ---------------------------------------------------------------------------
// exists (present / absent / gone)
// ---------------------------------------------------------------------------

function messageText(d) {
  const text = shownText(d);
  // A dialog is known by its title, not by everything inside it.
  const dialog = /^(?:dialog|alertdialog)$/.test(d.role || '') || d.tag === 'dialog';
  if (dialog && d.name && d.name !== text) return truncate(d.name, 120);
  return truncate(text || nameOf(d), 120);
}

const EMPTY_TEXT = /\b(?:no (?:results?|items?|matches|products?|records?|entries|data|orders?|messages?|users?|tasks?|notifications?|rows?|files?|events?|comments?|posts?)\b|no [a-z]+(?: [a-z]+){0,3} (?:match|matches|matched|found|available|yet|to (?:show|display|see)|here)\b|nothing\b|not found\b|is empty\b|0 (?:results?|items?|matches)\b)/i;

/** A short line on the page that says there is nothing to show ("No results for ..."). */
function emptyState(S) {
  let best = null;
  for (const [, w] of S.win) {
    if (!w.visibleAtEnd || isInteractive(w.desc)) continue;
    const text = shownText(w.desc);
    if (!text || text.length > 120 || !EMPTY_TEXT.test(text)) continue;
    const fresh = w.appearedAt !== null || Boolean(w.touched);
    if (!best || (fresh && !best.fresh) || (fresh === best.fresh && text.length < best.text.length)) best = { text, fresh, el: w.desc };
  }
  return best;
}

function describeEmpty(S) {
  const empty = emptyState(S);
  return empty ? `. The page says "${truncate(empty.text, 80)}"` : '';
}

function findText(text, S, quoted) {
  // Visible now, or shown at some point since the trigger (a toast that already faded).
  const hits = [];
  for (const [, w] of S.win) {
    const d = w.desc;
    if (!(w.visibleAtEnd || w.appearedAt !== null)) continue;
    const shown = shownText(d);
    if (!shown) continue;
    const c = compareString(shown, 'contains', text, quoted);
    if (c.ok) hits.push({ w, fuzzy: c.fuzzy, len: shown.length });
  }
  // The smallest element containing the text is the text itself; prefer new and still-visible ones.
  hits.sort((a, b) => (b.w.appearedAt !== null) - (a.w.appearedAt !== null) || b.w.visibleAtEnd - a.w.visibleAtEnd || a.fuzzy - b.fuzzy || a.len - b.len);
  return hits[0] || null;
}

function evalExistsText(e, S) {
  let hit = findText(e.text, S, e.quoted);
  // "it should say order placed here": if those words are not there, "here" was only an adverb.
  if (!hit && e.textAlt && !e.quoted && adverbTail(String(e.text), String(e.textAlt))) hit = findText(e.textAlt, S, false);
  const expected = e.op === 'absent' ? `The text "${truncate(e.text, 80)}" is not shown` : `The text "${truncate(e.text, 80)}" is shown`;
  if (e.op === 'absent') {
    if (!hit) return verdict('match', expected, `It is not ${place(S)}`, { assertion: { type: 'textGone', text: e.text } });
    return verdict('mismatch', expected, `${labelOf(hit.w.desc)} says "${messageText(hit.w.desc)}"${hit.w.appearedAt !== null ? ` (${when(S, hit.w.appearedAt)})` : ''}`, {
      element: evidenceOf(hit.w.desc), assertion: { type: 'textGone', text: e.text }
    });
  }
  if (hit) {
    const transient = !hit.w.visibleAtEnd;
    const out = verdict('match', expected, `${labelOf(hit.w.desc)} says "${messageText(hit.w.desc)}"`, {
      element: evidenceOf(hit.w.desc), assertion: { type: 'textShown', text: e.text }
    });
    const notes = [];
    if (transient) notes.push(`it appeared ${when(S, hit.w.appearedAt)} and was gone again by the time you finished speaking`);
    if (hit.fuzzy) notes.push('matched allowing for a mis-heard word');
    if (notes.length) out.notes = notes;
    return out;
  }
  // For a service, what the response does say is the most useful thing to report.
  if (S.world.wireOnly && S.wire.root) {
    const says = shownText(S.wire.root);
    return verdict('mismatch', expected, `The response does not say that. It ${says ? `says "${truncate(says, 140)}"` : 'is empty'}${describeNew(S)}`, {
      element: evidenceOf(S.wire.root), requests: S.wire.x ? [S.wire.x] : undefined, assertion: { type: 'textShown', text: e.text }
    });
  }
  return verdict('mismatch', expected, `That text is not ${place(S)}${describeNew(S)}`, { assertion: { type: 'textShown', text: e.text } });
}

/** Messages that newly appeared, for "what happened instead". */
function newMessages(S, exclude = []) {
  const out = [];
  for (const [, w] of S.win) {
    if (w.appearedAt === null) continue;
    const d = w.desc;
    const kinds = d.kinds || [];
    if (!kinds.some((k) => ['toast', 'dialog', 'error', 'success'].includes(k)) && !/^(?:alert|status|dialog|alertdialog)$/.test(d.role || '')) continue;
    if (exclude.some((x) => x.eid === d.eid)) continue;
    if (!shownText(d)) continue;
    out.push(w);
  }
  out.sort((a, b) => a.appearedAt - b.appearedAt);
  // One message, not the container and its child.
  return out.filter((w, i) => !out.some((o, j) => j < i && (S.sceneAll.isAncestor(o.desc, w.desc) || S.sceneAll.isAncestor(w.desc, o.desc))));
}

function describeNew(S) {
  const msgs = newMessages(S);
  if (!msgs.length) return '';
  return `. What did appear: "${messageText(msgs[0].desc)}" (${when(S, msgs[0].appearedAt)})`;
}

const OPPOSITE_KIND = { __proto__: null, error: 'success', success: 'error' };

function evalExistsKind(e, S) {
  const t = e.target;
  // Messages a service sent and errors that came back are judged by what was delivered.
  const sentOrBack = kindOnWire(e, S, K);
  if (sentOrBack) return sentOrBack;
  const noun = KIND_NOUN[t.kindOf] || `a ${t.kindOf}`;
  const about = t.scope ? ` for "${t.scope}"` : (t.kindRest ? ` about "${t.kindRest}"` : '');
  const entries = [...S.win.values()].filter((w) => w.visibleAtEnd || w.appearedAt !== null);
  // With words given ("an error saying ..."), only candidates that carry those words count.
  const found = findKind(t, entries, S.sceneAll, e.text ? (d) => compareString(shownText(d), 'contains', e.text, e.quoted).ok : undefined);
  const saying = e.text ? ` saying "${truncate(e.text, 60)}"` : '';
  const hit = found[0];
  const kindAssert = { type: 'kind', kindOf: t.kindOf, text: e.text, el: hit ? hit.desc : undefined };

  if (e.op === 'present') {
    const expected = `${capitalize(noun)}${saying}${about} is shown`;
    if (hit) {
      const out = verdict('match', expected, `${capitalize(noun)} is shown: "${messageText(hit.desc)}"${hit.appearedAt !== null ? ` (${when(S, hit.appearedAt)})` : ''}`, {
        element: evidenceOf(hit.desc), assertion: { ...kindAssert, present: true }
      });
      if (!hit.visibleAtEnd) out.notes = ['it appeared and was gone again by the time you finished speaking'];
      return out;
    }
    // What happened instead is the most useful thing a bug report can say.
    let seen = `No ${noun.replace(/^an? /, '')}${saying} appeared`;
    let insteadEl;
    // One was sent, but somewhere else.
    if (t.dest) {
      const elsewhere = findKind({ ...t, dest: undefined, destRest: undefined }, entries, S.sceneAll, e.text ? (d) => compareString(shownText(d), 'contains', e.text, e.quoted).ok : undefined).find((f) => f.desc.wire && f.desc.to);
      if (elsewhere) {
        insteadEl = elsewhere.desc;
        seen = `${capitalize(labelOf(elsewhere.desc))} went to "${elsewhere.desc.to}", not to ${t.dest.join(' ')}: "${messageText(elsewhere.desc)}"`;
      }
    }
    const opp = OPPOSITE_KIND[t.kindOf];
    if (opp) {
      const other = findKind({ kindOf: opp }, entries.filter((w) => w.appearedAt !== null), S.sceneAll)[0];
      if (other) {
        insteadEl = other.desc;
        seen += `. Instead, ${KIND_NOUN[opp]} appeared: "${messageText(other.desc)}" (${when(S, other.appearedAt)})`;
      }
    }
    if (!insteadEl) {
      if (e.text) {
        const anyOfKind = findKind(t, entries, S.sceneAll)[0];
        if (anyOfKind) { insteadEl = anyOfKind.desc; seen += `. ${capitalize(noun)} did appear, but it says "${messageText(anyOfKind.desc)}"`; }
      }
      if (!insteadEl) seen += describeNew(S);
    }
    return verdict('mismatch', expected, seen, { element: evidenceOf(insteadEl), instead: evidenceOf(insteadEl), assertion: { ...kindAssert, present: true, insteadEl } });
  }

  if (e.op === 'absent') {
    const expected = `No ${noun.replace(/^an? /, '')}${saying}${about} is shown`;
    if (!hit) return verdict('match', expected, `No ${noun.replace(/^an? /, '')} appeared`, { assertion: { ...kindAssert, present: false } });
    const verb = hit.appearedAt !== null ? `appeared (${when(S, hit.appearedAt)})` : 'is shown';
    return verdict('mismatch', expected, `${capitalize(noun)} ${verb}: "${messageText(hit.desc)}"`, {
      element: evidenceOf(hit.desc), assertion: { ...kindAssert, present: false }
    });
  }

  // gone
  const expected = `${capitalize(noun)}${about} goes away`;
  const still = found.find((f) => f.visibleAtEnd);
  if (still) {
    return verdict('mismatch', expected, `${capitalize(noun)} is still shown: "${messageText(still.desc)}"`, {
      element: evidenceOf(still.desc), assertion: { ...kindAssert, present: false }
    });
  }
  const was = hit || S.world.everVisible((d) => findKind(t, [{ desc: d, appearedAt: null, visibleAtEnd: false }], S.sceneAll).length > 0);
  const out = verdict('match', expected, `No ${noun.replace(/^an? /, '')} is shown`, { assertion: { ...kindAssert, present: false } });
  if (!was) out.notes = [`EXPECT never saw ${noun} during this recording, so this only confirms none is visible now`];
  return out;
}

/**
 * Does the element hold the phrase's words, but in another order and another form? "User deleted"
 * is not a heading that says "Delete user?" - one is a report, the other a question.
 */
function scrambled(t, d) {
  const said = t.allTokens || t.tokens || [];
  if (said.length < 2) return false;
  let judged = false;
  // Each thing the element goes by: what it says, its label, its id ("add-task" is not "task added").
  for (const words of wordSequences(d)) {
    let last = -1;
    let inOrder = true;
    let sameForm = true;
    let all = true;
    for (const q of said) {
      let at = words.indexOf(q);
      if (at === -1) {
        at = words.findIndex((w) => sim(q, w) >= 0.8);
        if (at === -1) { all = false; break; }
        sameForm = false;
      }
      if (at < last) inOrder = false;
      last = at;
    }
    if (!all) continue;
    if (inOrder || sameForm) return false;   // one of its names says it the way it was said
    judged = true;
  }
  return judged;
}

const PARTICIPLE = /^(?:sent|done|gone|paid|sold|shown|taken|given|made|found|lost|built|kept|won|hidden|broken|chosen|written|seen|known|grown|thrown|drawn|withdrawn|bought|brought|caught|told|held|spent|met|sought)$/;
const NOT_PARTICIPLE = /(?:eed|^embed|^hundred|^shed|^sled|^bed|^red)$/;

/**
 * Is this a sentence or a report rather than the name of something? "Email is required" has a
 * verb; "user deleted" and "order placed" are a noun and what happened to it.
 */
function isClause(phrase) {
  const words = String(phrase).toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length < 2) return false;
  if (/\b(?:is|are|was|were|has|have|had|cannot|can not|could not|must|does|do|did|will|would|should)\b/.test(words.join(' '))) return true;
  const last = words[words.length - 1].replace(/[^a-z]/g, '');
  return PARTICIPLE.test(last) || (/\w{2,}ed$/.test(last) && !NOT_PARTICIPLE.test(last));
}

const IGNORABLE = /^(?:the|a|an|of|in|on|at|for|to|with|by|from|and)$/;

/** Does the element answer to every word that was said - by what it shows, its names, or where it sits? */
function accountsFor(phrase, d, S) {
  const said = tokenize(phrase).filter((w) => !IGNORABLE.test(w));
  if (!said.length) return true;
  const mine = allWordsOf(d, S.sceneAll);
  return said.every((q) => mine.has(q) || [...mine].some((w) => sim(q, w) >= 0.8));
}

function evalExists(e, S) {
  if (!e.target) return evalExistsText(e, S);
  const t = e.target;
  // "the checkout page should open" is about where you are.
  if (t.typeHint === 'page' && t.tokens.length && !S.world.wireOnly) {
    return evalUrl({ kind: 'url', op: 'on', value: t.tokens.filter((x) => !/^(?:page|screen|view)$/.test(x)).join(' ') || t.phrase, negated: e.op !== 'present' || undefined }, S);
  }
  // A service has no buttons, tabs or headings to look at.
  if (S.world.wireOnly && UI_TYPE.test(t.typeHint || '') && t.typeWord !== 'header' && !resolve(t, S.sceneAll, {}).el) {
    return verdict('unverified', e.understood || describeExpectation(e), `This is a recording of a service, which has no ${t.typeWord || 'page'} to look at. Say what the response should be instead.`, { reason: 'no-page' });
  }
  // "An email should be sent": among what went out, not among what came back.
  if (e.sentOut && S.wire) return sentOnWire(e, S, K);
  if (t.kindOf) {
    // "You have 3 unread notifications" is a line of text before it is "a notification about ...".
    if (!t.article && !e.text && t.kindRest && t.phrase.split(' ').length >= 3) {
      const line = findText(t.phrase, S, false);
      if (line && !line.fuzzy && (line.w.visibleAtEnd || e.op !== 'gone')) {
        const d = line.w.desc;
        if (e.op === 'present') {
          return verdict('match', `"${t.phrase}" is shown`, `${labelOf(d)} says "${messageText(d)}"`, { element: evidenceOf(d), assertion: { type: 'textShown', text: t.phrase } });
        }
        return verdict('mismatch', `"${t.phrase}" is not shown`, `${labelOf(d)} says "${messageText(d)}"`, { element: evidenceOf(d), assertion: { type: 'textGone', text: t.phrase } });
      }
    }
    return evalExistsKind(e, S);
  }

  // "The delete button" names an element. A phrase said without "the" and without saying what
  // kind of thing it is ("I should see order placed") is first of all words on the page.
  let r = resolve(t, S.scene, {});
  // "Last saved": the ordinal word turned out to be part of what something is called.
  const called = Boolean(r.asName) || (t.asName && !r.el && !resolve({ ...t, asName: undefined }, S.scene, {}).el);
  const phrase = called ? t.asName : t.phrase;
  const named = Boolean(t.article || t.typeHint || t.deictic || (t.ordinal && !called) || t.quant);
  const words = e.text || phrase;
  // As it was said in full ("try again"), when the last word could also have been an adverb.
  const inFull = !named && e.full && e.full !== words ? findText(e.full, S, false) : null;
  let asWords = inFull || findText(words, S, false);
  // The shorter form counts only if what was left off was an adverb: "order placed now" is
  // "Order placed!", but "try again" is not "Try".
  if (!inFull && asWords && e.full && e.full !== words && !adverbTail(String(e.full), String(words), 1)) asWords = null;
  const wordsNow = asWords && asWords.w.visibleAtEnd ? asWords : null;
  // A sentence ("email is required") or a report ("user deleted", "order placed") is words on
  // the page and nothing else. Any other phrase may also be what an element is called - if the
  // element accounts for every word of it.
  const wordsOnly = !named && isClause(e.full || phrase);
  const fits = (d) => named || (!wordsOnly && !scrambled(t, d) && accountsFor(e.full || phrase, d, S));
  if (r.el && !fits(r.el)) r = { ...r, el: null, near: [r.el] };
  const opener = !named && !asWords && !r.el && !e.text ? /^(?:now|here|then|also|again|well|so) (\S+ \S.*)$/.exec(phrase) : null;
  if (opener) return evalExists({ ...e, target: makeTarget(opener[1]), full: undefined }, S);
  const lbl = r.el ? labelOf(r.el) : targetWords(t);
  const textOk = (d) => !e.text || compareString(shownText(d), 'contains', e.text, e.quoted).ok;
  const saying = e.text ? ` saying "${truncate(e.text, 60)}"` : '';
  const shownAsWords = (hit) => {
    const d = hit.w.desc;
    // When the words are all the element says, it is simply that element being shown.
    const whole = canon(shownText(d)) === canon(words);
    const out = verdict('match', whole ? `${capitalize(labelOf(d))} is shown` : `"${phrase}" is shown`, whole ? `${capitalize(labelOf(d))} is shown` : `${labelOf(d)} says "${messageText(d)}"`, {
      element: evidenceOf(d), assertion: whole ? { type: 'visible', el: d } : { type: 'textShown', text: words }
    });
    const notes = [];
    if (!hit.w.visibleAtEnd) notes.push(`it appeared ${when(S, hit.w.appearedAt)} and was gone again by the time you finished speaking`);
    if (hit.fuzzy) notes.push('matched allowing for a mis-heard word');
    if (notes.length) out.notes = notes;
    return out;
  };

  if (e.op === 'present') {
    const expected = `${capitalize(lbl)}${saying} is shown`;
    if (!named && wordsNow && !wordsNow.fuzzy) return shownAsWords(wordsNow);
    if (r.el && textOk(r.el)) {
      return withNotes(verdict('match', expected, `${capitalize(lbl)} is shown${e.text ? `: "${messageText(r.el)}"` : ''}`, {
        element: evidenceOf(r.el), assertion: { type: 'visible', el: r.el, text: e.text }
      }), r);
    }
    if (r.el && !textOk(r.el)) {
      return withNotes(verdict('mismatch', expected, `${capitalize(lbl)} is shown, but says "${messageText(r.el)}"`, {
        element: evidenceOf(r.el), assertion: { type: 'visible', el: r.el, text: e.text }
      }), r);
    }
    // Shown and gone again since the trigger?
    const transient = resolve(t, makeScene([...S.win.values()].filter((w) => w.appearedAt !== null && !w.visibleAtEnd).map((w) => w.desc), { aliasOf: S.frame.aliasOf }), {});
    if (transient.el && textOk(transient.el) && fits(transient.el)) {
      const w = S.win.get(transient.el.eid);
      const out = verdict('match', `${capitalize(labelOf(transient.el))}${saying} is shown`, `${capitalize(labelOf(transient.el))} appeared ${when(S, w.appearedAt)}`, {
        element: evidenceOf(transient.el), assertion: { type: 'visible', el: transient.el, text: e.text }
      });
      out.notes = ['it was gone again by the time you finished speaking'];
      return out;
    }
    // In the document but hidden.
    const hidden = resolve(t, S.sceneAll, {});
    if (hidden.el && !hidden.el.vis && fits(hidden.el)) {
      return verdict('mismatch', `${capitalize(labelOf(hidden.el))}${saying} is shown`, `${capitalize(labelOf(hidden.el))} exists but is hidden`, {
        element: evidenceOf(hidden.el), assertion: { type: 'visible', el: hidden.el, text: e.text }
      });
    }
    // "I should see order placed": maybe they meant the words.
    if (asWords) return shownAsWords(asWords);
    // "Order status placed hona chahiye": if nothing goes by the whole phrase, the first words
    // may name a thing and the rest say what it should be.
    if (e.orValue) {
      const parts = String(e.full || phrase).split(' ').filter(Boolean);
      const readings = [];
      for (let k = parts.length - 1; k >= 1; k--) {
        const subject = parts.slice(0, k).join(' ');
        const st = makeTarget(subject);
        if (!(st.tokens && st.tokens.length) || st.kindOf) continue;
        const sr = resolveTarget(st, S, undefined);
        if (!sr.el || !accountsFor(subject, sr.el, S)) continue;
        const v = evalText({ kind: 'text', target: st, op: 'equals', value: parts.slice(k).join(' '), valueType: 'string' }, S);
        v.notes = [...(v.notes || []), `read as: ${subject} should be ${parts.slice(k).join(' ')}`];
        readings.push(v);
      }
      const reading = readings.find((v) => v.status === 'match') || readings.find((v) => v.status === 'mismatch') || readings[0];
      if (reading) return reading;
    }
    // Seen at some other time in this recording -> we know what it is, and it is not here now.
    const known = knownEarlier(t, S);
    const src = sourceHint(t, S);
    if (known && fits(known)) {
      return verdict('mismatch', `${capitalize(labelOf(known))}${saying} is shown`, `${capitalize(labelOf(known))} is not on the page${describeNew(S) || describeEmpty(S)}`, {
        assertion: { type: 'visible', el: known, text: e.text }, source: src || undefined
      });
    }
    const near = (r.near || []).map((d) => `"${nameOf(d)}"`).slice(0, 3);
    return verdict('mismatch', expected, `Nothing matching ${targetWords(t)} is on the page${describeNew(S)}${near.length && !describeNew(S) ? `. Closest: ${joinList(near, 'or')}` : ''}`, {
      weak: !src, source: src || undefined, suggestions: near, assertion: { type: 'textShown', text: t.phrase },
      notes: src ? [`the source defines it at ${src.where}, but it was not rendered`] : ['EXPECT has not seen an element by that name; if it has another name, edit the phrase']
    });
  }

  // absent / gone
  const expected = e.op === 'gone' ? `${capitalize(lbl)} goes away` : `${capitalize(lbl)}${saying} is not shown`;
  // The words themselves are on the page (or, for "should not see", came up after the action).
  let stillSaid = e.op === 'gone' ? wordsNow : (wordsNow || (asWords && !asWords.fuzzy ? asWords : null));
  // A line that says there are none ("No users match your filters.") is not those things being shown.
  if (stillSaid && EMPTY_TEXT.test(shownText(stillSaid.w.desc)) && !EMPTY_TEXT.test(words)) stillSaid = null;
  if (stillSaid && !stillSaid.fuzzy && (!named || !r.el)) {
    const d = stillSaid.w.desc;
    const appeared = stillSaid.w.appearedAt !== null ? ` (${when(S, stillSaid.w.appearedAt)})` : '';
    return verdict('mismatch', e.op === 'gone' ? `"${phrase}" goes away` : `"${phrase}" is not shown`, `${labelOf(d)} says "${messageText(d)}"${appeared}`, {
      element: evidenceOf(d), assertion: { type: 'textGone', text: words }
    });
  }
  if (r.el && textOk(r.el)) {
    return withNotes(verdict('mismatch', expected, `${capitalize(lbl)} is ${e.op === 'gone' ? 'still ' : ''}shown${shownText(r.el) && shownText(r.el).length < 100 && nameOf(r.el) !== shownText(r.el) ? `: "${messageText(r.el)}"` : ''}`, {
      element: evidenceOf(r.el), assertion: { type: 'hidden', el: r.el }
    }), r);
  }
  // Not visible. Do we know what it was?
  let before = knownEarlier(t, S);
  if (before && !fits(before)) before = null;
  const out = verdict('match', before ? `${capitalize(labelOf(before))} ${e.op === 'gone' ? 'goes away' : 'is not shown'}` : expected, `It is not ${place(S)}`, {
    assertion: before ? { type: 'hidden', el: before } : { type: 'textGone', text: t.phrase }
  });
  if (!before) out.notes = [`EXPECT never saw ${targetWords(t)} during this recording, so this only confirms it is not visible now`];
  return out;
}

// ---------------------------------------------------------------------------
// count
// ---------------------------------------------------------------------------

const COUNT_OP = { __proto__: null, eq: 'exactly', ne: 'not', gt: 'more than', gte: 'at least', lt: 'fewer than', lte: 'at most' };

/** What the same phrase counted at earlier moments of the recording, most recent first. */
function countedEarlier(target, S) {
  const { world, frame } = S;
  const moments = [frame.tBase];
  for (let i = world.actions.length - 1; i >= 0 && moments.length < 12; i--) {
    const t = world.actions[i].t - 1;
    if (t < frame.tBase) moments.push(t);
  }
  for (const t of moments) {
    const g = resolveGroup(target, makeScene(world.visibleAt(t), { aliasOf: frame.aliasOf }));
    if (g.count && g.members.length) return g;
  }
  return null;
}

/** A short line on the page that says the phrase as it was spoken: "2 items left". */
function statedOnPage(literal, S) {
  let best = null;
  for (const d of S.now) {
    const shown = shownText(d);
    if (!shown || shown.length > 80) continue;
    const c = compareString(shown, 'contains', literal, true);
    if (c.ok && (!best || shown.length < shownText(best).length)) best = d;
  }
  return best;
}

function evalCount(e, S) {
  const t = e.target;
  const what = `"${t.head || t.phrase}"${t.scope ? ` in "${t.scope}"` : ''}`;
  const expected = `${capitalize(COUNT_OP[e.op] || 'exactly')} ${e.value} × ${what}`;

  // The page says it in so many words: "2 items left".
  if (e.literal && (e.op === 'eq' || e.op === 'ne')) {
    const line = statedOnPage(e.literal, S);
    if (line) {
      return verdict(e.op === 'eq' ? 'match' : 'mismatch', expected, `${labelOf(line)} says "${truncate(shownText(line), 60)}"`, {
        actual: e.value, element: evidenceOf(line), assertion: { type: e.op === 'eq' ? 'textShown' : 'textGone', text: e.literal }
      });
    }
  }

  // "It should send 2 emails" counts what went out.
  const g = resolveGroup(t, e.sentOut && S.wire ? makeScene(S.now.filter((d) => d.wire && d.wire.dir !== 'in'), {}) : S.scene);
  if (g.count === null) {
    // None now - but if they were on the page earlier, EXPECT knows what is being counted: zero of them.
    const earlier = countedEarlier(t, S);
    if (earlier) {
      const ok = compareNumber(0, { op: e.op, value: e.value });
      return verdict(ok ? 'match' : 'mismatch', expected, `None found${describeEmpty(S)}`, {
        actual: 0,
        notes: [`${earlier.count} ${earlier.count === 1 ? 'was' : 'were'} on the page earlier in this recording`],
        assertion: { type: 'count', members: earlier.members, op: e.op, value: e.value, via: 'elements' }
      });
    }
    // Nothing answers to that name, but the page itself says there is nothing to show.
    const empty = emptyState(S);
    if (empty) {
      const ok = compareNumber(0, { op: e.op, value: e.value });
      return verdict(ok ? 'match' : 'mismatch', expected, `None found. The page says "${truncate(empty.text, 80)}"`, {
        actual: 0, element: evidenceOf(empty.el), assertion: { type: 'textShown', text: empty.text }
      });
    }
    // "I should not see Water plants": nothing to count, so the question is whether it is on the page.
    if (e.orAbsent) {
      const v = evalExists({ kind: 'exists', op: 'absent', target: t }, S);
      if (v.status === 'match' || (t.allTokens || t.tokens || []).length > 1) return v;
    }
    // "No users" when EXPECT cannot tell what a user looks like here is not something it can confirm.
    const r = resolve(t, S.scene, {});
    return verdict('unverified', expected, `EXPECT could not work out what counts as ${what} on this page.`, {
      reason: 'target-not-found', suggestions: (r.near || []).map((d) => `"${nameOf(d)}"`).slice(0, 3)
    });
  }
  let ok = compareNumber(g.count, { op: e.op, value: e.value });
  let seen;
  const notes = [];
  if (g.via === 'text') seen = `${labelOf(g.textEl)} says "${truncate(shownText(g.textEl), 60)}"`;
  else if (g.via === 'empty') seen = `${labelOf(g.container)} is empty${shownText(g.container) ? ` ("${truncate(shownText(g.container), 60)}")` : ''}`;
  else {
    const names = g.members.slice(0, 4).map((d) => `"${truncate(nameOf(d), 30)}"`);
    const where = g.scopeLabel ? ` in "${truncate(g.scopeLabel, 40)}"` : g.container ? ` in ${labelOf(g.container)}` : '';
    seen = g.count === 0
      ? `None found${where}${describeEmpty(S)}`
      : `${g.count} found${where}${names.length ? `: ${names.join(', ')}${g.members.length > 4 ? ', …' : ''}` : ''}`;
  }
  // The same noun can be counted two ways on one page (rows on this page, rows in all). When they
  // disagree, a number that fits neither is wrong; one that fits either is what was meant.
  if (g.rival && g.via !== 'text') {
    const other = compareNumber(g.rival.count, { op: e.op, value: e.value });
    if (other !== ok) {
      if (e.op !== 'eq') {
        return verdict('unverified', expected, `${what} can be counted two ways here: ${g.count} or ${g.rival.count}. Say where to count, for example "in the table".`, {
          reason: 'ambiguous-count', group: g.members.slice(0, 12).map(evidenceOf)
        });
      }
      if (other) {
        ok = true;
        const names = g.rival.members.slice(0, 4).map((d) => `"${truncate(nameOf(d), 30)}"`);
        seen = `${g.rival.count} found${names.length ? `: ${names.join(', ')}${g.rival.members.length > 4 ? ', …' : ''}` : ''}`;
        notes.push(`counted another way there are ${g.count}`);
        g.members = g.rival.members;
        g.count = g.rival.count;
      }
    }
  }
  const out = verdict(ok ? 'match' : 'mismatch', expected, seen, {
    actual: g.count,
    element: evidenceOf(g.members[0] || g.textEl || g.container),
    group: g.members.slice(0, 12).map(evidenceOf),
    assertion: { type: 'count', members: g.members, container: g.container, textEl: g.textEl, op: e.op, value: e.value, via: g.via }
  });
  if (notes.length) out.notes = notes;
  return out;
}

// ---------------------------------------------------------------------------
// url / title
// ---------------------------------------------------------------------------

const HOME_WORDS = new Set(['home', 'homepage', 'landing', 'main', 'index', 'start', 'root']);

function splitUrl(url) {
  try {
    const u = new URL(url, 'http://x');
    return { path: u.pathname, rest: u.pathname + u.search + u.hash, full: u.href, hash: u.hash };
  } catch {
    return { path: String(url || ''), rest: String(url || ''), full: String(url || ''), hash: '' };
  }
}

function onPage(value, S) {
  const want = tokenize(value).filter((t) => !/^(?:page|screen|view|the|my|route|tab)$/.test(t)).map(stem);
  const url = S.world.urlAt(S.frame.tEval);
  const u = splitUrl(url);
  if (!want.length) return { ok: false, url: u };
  const pathTokens = tokenize(decodeURIComponent(u.path + ' ' + u.hash)).map(stem);
  const covers = (tokens) => want.every((w) => tokens.some((p) => sim(w, p) >= 0.9));
  if (covers(pathTokens)) return { ok: true, via: 'url', url: u };
  if (want.length === 1 && HOME_WORDS.has(want[0])) {
    const base = (S.frame.basePath || '/').replace(/\/+$/, '') || '';
    const p = u.path.replace(/\/index\.html?$/, '/').replace(/\/+$/, '');
    if (p === base || p === '' || /\/(?:home|index)$/.test(p)) return { ok: true, via: 'url', url: u };
  }
  // The main heading, or the title, names the page - when those words are most of what it says.
  // "Order summary" on the checkout page does not make it the orders page.
  const names = (text) => {
    const tokens = tokenize(text).map(stem).filter((t) => !/^(?:the|a|an|your|my|our|to|of|for|and|in|on|at|page|screen)$/.test(t));
    if (!tokens.length || !covers(tokens)) return false;
    return tokens.filter((p) => want.some((w) => sim(w, p) >= 0.9)).length / tokens.length > 0.5;
  };
  const all = S.now.filter((d) => d.role === 'heading' && (d.level === undefined || d.level <= 2));
  const top = Math.min(...all.map((d) => d.level || 2));
  const headings = all.filter((d) => (d.level || 2) === top);
  for (const h of headings) if (names(shownText(h))) return { ok: true, via: 'heading', el: h, url: u };
  const title = S.world.titleAt(S.frame.tEval);
  if (title.split(/\s+[-\u2013\u2014|\u00b7\u2022:]\s+|\s*[|\u00b7\u2022]\s*/).some((part) => names(part))) return { ok: true, via: 'title', url: u };
  return { ok: false, url: u, headings };
}

const NO_PAGE = 'This is a recording of a service, which has no page or address bar. Say what the response should be instead.';

function evalUrl(e, S) {
  const { world, frame } = S;
  if (world.wireOnly) return verdict('unverified', e.understood || describeExpectation(e), NO_PAGE, { reason: 'no-page' });
  const url = world.urlAt(frame.tEval);
  const u = splitUrl(url);

  if (e.op === 'on') {
    const r = onPage(e.value, S);
    const expected = e.negated ? `You are not on the "${e.value}" page` : `You are on the "${e.value}" page`;
    const h1 = S.now.find((d) => d.role === 'heading' && (d.level === undefined || d.level === 1));
    const seen = `You are on ${u.rest || '/'}${h1 ? ` ("${truncate(shownText(h1), 40)}")` : ''}`;
    const ok = r.ok !== Boolean(e.negated);
    const out = verdict(ok ? 'match' : 'mismatch', expected, seen, {
      assertion: { type: 'url', mode: 'on', value: e.value, negated: e.negated, via: r.via, headingEl: r.el, path: u.path }
    });
    if (r.ok && r.via !== 'url') out.notes = [`matched the page ${r.via}, not the URL`];
    return out;
  }
  if (e.op === 'unchanged' || e.op === 'changed') {
    const before = splitUrl(world.urlAt(frame.tBase));
    const reloaded = world.pages.some((p) => p.t > frame.tBase && p.t <= frame.tEval);
    const moved = before.rest !== u.rest;
    if (e.reload) {
      const expected = e.op === 'unchanged' ? 'The page does not reload' : 'The page reloads';
      const ok = (e.op === 'unchanged') === !reloaded;
      return verdict(ok ? 'match' : 'mismatch', expected, reloaded ? `The page reloaded (${u.rest})` : 'The page did not reload', {
        assertion: { type: 'url', mode: e.op, before: before.rest, path: u.path }
      });
    }
    const expected = e.op === 'unchanged' ? `You stay on ${before.rest || '/'}` : 'You are taken to another page';
    const ok = (e.op === 'unchanged') === !moved;
    return verdict(ok ? 'match' : 'mismatch', expected, moved ? `You went from ${before.rest} to ${u.rest}` : `You are still on ${u.rest || '/'}`, {
      assertion: { type: 'url', mode: e.op, before: before.rest, path: u.rest }
    });
  }
  // Spoken URLs: "slash checkout", "dot com".
  const value = String(e.value).replace(/\bslash\s*/g, '/').replace(/\s+dot\s+/g, '.').replace(/\s+/g, e.op === 'contains' ? '-' : '');
  const variants = [value, String(e.value), String(e.value).replace(/\s+/g, ''), String(e.value).replace(/\s+/g, '-'), String(e.value).replace(/\s+/g, '_')].map((v) => v.toLowerCase());
  const hay = [u.rest.toLowerCase(), u.full.toLowerCase(), decodeURIComponent(u.rest).toLowerCase()];
  let ok = false;
  for (const v of variants) {
    for (const h of hay) {
      if (e.op === 'contains' && h.includes(v)) ok = true;
      if (e.op === 'equals' && (h === v || h.replace(/\/$/, '') === v.replace(/\/$/, ''))) ok = true;
      if (e.op === 'endsWith' && (h.endsWith(v) || h.replace(/\/$/, '').endsWith(v.replace(/^\//, '').replace(/\/$/, '')))) ok = true;
      if (e.op === 'startsWith' && h.startsWith(v)) ok = true;
    }
  }
  if (e.negated) ok = !ok;
  const verb = { contains: 'contains', equals: 'is', endsWith: 'ends with', startsWith: 'starts with' }[e.op];
  return verdict(ok ? 'match' : 'mismatch', `The URL ${e.negated ? 'does not ' : ''}${verb === 'is' && e.negated ? 'equal' : verb} "${e.value}"`, `The URL is ${u.rest || '/'}`, {
    assertion: { type: 'url', mode: e.op, value, negated: e.negated, path: u.rest }
  });
}

function evalTitle(e, S) {
  if (S.world.wireOnly) return verdict('unverified', e.understood || describeExpectation(e), NO_PAGE, { reason: 'no-page' });
  const title = S.world.titleAt(S.frame.tEval);
  let { ok } = compareString(title, e.op === 'equals' ? 'equals' : 'contains', e.value, e.quoted);
  let mode = e.op;
  // "the title should contain Settings now": the last word was an adverb.
  const short = e.quoted ? '' : String(e.value).replace(/(?:[, ]+(?:now|here|as well|too|also|at this point|right now|still|already|though))+$/i, '');
  if (!ok && short && short !== e.value) ok = compareString(title, e.op === 'equals' ? 'equals' : 'contains', short).ok;
  // "Users - Ledger Admin": the page's own name is one part of the title.
  if (!ok && e.op === 'equals' && !e.quoted) {
    const parts = title.split(/\s+[-\u2013\u2014|\u00b7\u2022:]\s+|\s*[|\u00b7\u2022]\s*/).map((p) => p.trim()).filter(Boolean);
    if (parts.length > 1 && parts.some((p) => compareString(p, 'equals', e.value).ok)) { ok = true; mode = 'contains'; }
  }
  if (e.negated) ok = !ok;
  const out = verdict(ok ? 'match' : 'mismatch', `The page title ${e.negated ? 'does not ' : ''}${e.op === 'equals' ? (e.negated ? 'equal' : 'is') : 'contain' + (e.negated ? '' : 's')} "${e.value}"`, `The page title is "${truncate(title, 80)}"`, {
    assertion: { type: 'title', mode, value: e.value, negated: e.negated }
  });
  if (mode !== e.op) out.notes = ['matched the part of the title that names the page'];
  return out;
}

// ---------------------------------------------------------------------------
// console / network
// ---------------------------------------------------------------------------

function evalConsole(e, S) {
  const logs = S.world.logsIn(S.world.t0 - 1, S.world.wireOnly ? S.tWire : S.frame.tEval, e.level);
  const where = S.world.wireOnly ? 'log' : 'console';
  const noun = e.level === 'warning' ? `${where} warning or error` : `${where} error`;
  const lines = logs.slice(0, 3).map((l) => `"${truncate(l.text, 110)}"${l.t ? ` (${S.frame.trigger ? when(S, l.t) : relTime(l.t - S.world.t0) + ' into the recording'})` : ''}`);
  if (e.op === 'none') {
    return verdict(logs.length ? 'mismatch' : 'match', `No ${noun}s`, logs.length ? `${logs.length} ${noun}${logs.length > 1 ? 's' : ''}: ${lines.join('; ')}` : `No ${noun}s were logged`, {
      logs: logs.slice(0, 8), assertion: { type: 'console', none: true }
    });
  }
  return verdict(logs.length ? 'match' : 'mismatch', `A ${noun} is logged`, logs.length ? `${logs.length} logged: ${lines.join('; ')}` : `No ${noun}s were logged`, {
    logs: logs.slice(0, 8), assertion: { type: 'console', none: false }
  });
}

function reqLabel(n) {
  if (n.dir) return wireLabel(n);
  return `${n.method || 'GET'} ${truncate(pathOf(n.url), 70)}`;
}

function reqOutcome(n) {
  if (n.dir) return wireOutcome(n);
  if (n.error) return `failed (${truncate(n.error, 50)})`;
  if (n.pending) return 'had not finished';
  return `returned ${n.status}`;
}

function matchRequests(e, reqs) {
  let list = reqs;
  if (e.method) list = list.filter((n) => (n.method || 'GET').toUpperCase() === e.method);
  const t = e.target;
  if (t && t.path) {
    const want = t.path.toLowerCase().replace(/\/$/, '');
    list = list.filter((n) => pathOf(n.url).toLowerCase().includes(want));
  } else if (t && t.tokens && t.tokens.length) {
    const want = t.tokens.map(stem);
    list = list.filter((n) => {
      const have = tokenize(decodeURIComponent(pathOf(n.url))).map(stem);
      return want.every((w) => have.some((h) => sim(w, h) >= 0.9));
    });
  }
  return list;
}

function evalNetwork(e, S) {
  const { world, frame } = S;
  let reqs = world.netIn(frame.tBase, S.wire ? S.tWire : frame.tEval);
  // With a service in the recording, "the request" is the one the tester sent, and a name may
  // be a service it calls ("the Slack call").
  const scoped = scopeRequests(e, S, reqs, sim);
  if (scoped && !(e.target && e.target.tokens && e.target.tokens.length)) reqs = scoped;
  if (S.wire && S.wire.waiting && !reqs.length) return verdict('unverified', e.understood || describeExpectation(e), 'The response had not arrived yet.', { reason: 'pending' });
  const after = frame.trigger ? ` after ${frame.triggerLabel}` : '';
  const what = `${e.method ? e.method + ' ' : ''}${e.target ? `"${e.target.phrase}" ` : ''}request`;

  if (e.op === 'allOk') {
    const bad = reqs.filter(failedRequest);
    return verdict(bad.length ? 'mismatch' : 'match', 'No request fails', bad.length ? `${bad.length} failed: ${bad.slice(0, 3).map((n) => `${reqLabel(n)} ${reqOutcome(n)}`).join('; ')}` : `${reqs.length} request${reqs.length === 1 ? '' : 's'}, none failed`, {
      requests: bad.slice(0, 6), assertion: { type: 'network', mode: 'allOk' }
    });
  }
  if (e.op === 'none') {
    return verdict(reqs.length ? 'mismatch' : 'match', 'No request is sent', reqs.length ? `${reqs.length} sent${after}: ${reqs.slice(0, 3).map(reqLabel).join('; ')}` : `No request was sent${after}`, {
      requests: reqs.slice(0, 6), assertion: { type: 'network', mode: 'none' }
    });
  }

  let matches = scoped && e.target && e.target.tokens && e.target.tokens.length ? (e.method ? scoped.filter((n) => (n.method || 'GET').toUpperCase() === e.method) : scoped) : matchRequests(e, reqs);
  if (!e.method && e.op === 'status' && matches.length > 1) {
    // "The orders request should return 201": of a POST and the GET that follows it, the one
    // the action was for - the one that changes something.
    const writes = matches.filter((n) => !/^(?:GET|HEAD|OPTIONS)$/.test((n.method || 'GET').toUpperCase()));
    if (writes.length) matches = writes;
  }
  const recipe = { type: 'network', mode: e.op, method: e.method, urlPart: e.target ? (e.target.path || e.target.tokens.join('-')) : (matches[0] ? pathOf(matches[0].url).split('?')[0] : undefined), value: e.value, negated: e.negated };
  // "It should call Slack", said while recording a page: the page did not, but the backend may
  // have, and a page recording cannot see that. No verdict either way.
  if (!matches.length && !S.wire && e.target && !e.target.path && e.target.tokens.length && e.target.tokens.every((t) => SERVICE_NAMES.includes(t))) {
    return verdict('unverified', `${capitalize(what)} ${e.op === 'notCalled' ? 'is not sent' : e.op === 'called' ? 'is sent' : statusPhrase(e)}`,
      `The page itself sent no request to ${e.target.phrase}. If your backend makes that call, EXPECT sees it only when the backend sends it through the relay (point its base URL for ${e.target.phrase} at /__expect__/relay/…).`, { reason: 'not-observable' });
  }

  if (e.op === 'notCalled') {
    return verdict(matches.length ? 'mismatch' : 'match', `${capitalize(what)} is not sent`, matches.length ? `${reqLabel(matches[0])} was sent (${when(S, matches[0].t) || 'during the recording'})` : `No such request was sent${after}`, {
      requests: matches.slice(0, 4), assertion: recipe
    });
  }
  if (e.op === 'called') {
    const n = matches.length;
    const ok = e.value ? n === e.value : n > 0;
    if (!ok && S.wire && n < (e.value || 1)) recipe.open = true;
    return verdict(ok ? 'match' : 'mismatch', `${capitalize(what)} is sent${e.value ? ` ${e.value === 1 ? 'once' : `${e.value} times`}` : ''}`,
      n ? `Sent ${n === 1 ? 'once' : `${n} times`}: ${matches.slice(0, 2).map((m) => `${reqLabel(m)} ${reqOutcome(m)}`).join('; ')}` : `No such request was sent${after}`, {
        requests: matches.slice(0, 4), assertion: recipe
      });
  }
  if (!matches.length) {
    const others = reqs.slice(0, 3).map(reqLabel);
    return verdict('mismatch', `${capitalize(what)} ${e.op === 'duration' ? `takes under ${e.value} ms` : statusPhrase(e)}`,
      `No ${e.target ? 'matching ' : ''}request was sent${after}${others.length && e.target ? `. Requests seen: ${others.join('; ')}` : ''}`, { assertion: recipe });
  }
  const last = matches[matches.length - 1];
  recipe.urlPart = recipe.urlPart || pathOf(last.url).split('?')[0];
  recipe.method = recipe.method || (last.method || 'GET').toUpperCase();
  if (e.op === 'duration') {
    const ok = (last.dur ?? Infinity) < e.value;
    return verdict(ok ? 'match' : 'mismatch', `${capitalize(what)} takes under ${e.value} ms`, `${reqLabel(last)} took ${Math.round(last.dur ?? 0)} ms`, { requests: [last], assertion: recipe });
  }
  let ok;
  if (e.value === 'ok') ok = !failedRequest(last) && !last.pending;
  else if (e.value === 'fail') ok = failedRequest(last);
  else if (typeof e.value === 'string' && /xx$/.test(e.value)) ok = Math.floor((last.status || 0) / 100) === Number(e.value[0]);
  else ok = last.status === e.value;
  if (e.negated) ok = !ok;
  const body = last.resBody ? ` - ${truncate(String(last.resBody), 90)}` : '';
  return verdict(ok ? 'match' : 'mismatch', `${capitalize(what)} ${statusPhrase(e)}`, `${reqLabel(last)} ${reqOutcome(last)}${failedRequest(last) ? body : ''}`, {
    requests: [last], actual: last.status, assertion: { ...recipe, status: last.status }
  });
}

function statusPhrase(e) {
  if (e.value === 'ok') return 'succeeds';
  if (e.value === 'fail') return 'fails';
  return `${e.negated ? 'does not return' : 'returns'} ${e.value}`;
}

// ---------------------------------------------------------------------------
// change over time
// ---------------------------------------------------------------------------

const CHANGE_WORDS = { __proto__: null, increase: 'goes up', decrease: 'goes down', unchanged: 'stays the same', changed: 'changes', notIncrease: 'does not go up', notDecrease: 'does not go down' };

function evalChange(e, S) {
  const { world, frame } = S;
  if (!frame.trigger) {
    return verdict('unverified', e.understood || describeExpectation(e), 'There was no action before this to compare against. Say it right after the action that should cause the change.', { reason: 'no-trigger' });
  }
  const baseScene = makeScene(world.visibleAt(frame.tBase), { aliasOf: frame.aliasOf, pointer: S.scene.pointer, last: S.scene.last });
  // The phrase is resolved twice, before the action and after it. Usually that is one element
  // at two moments; when the app rebuilt that part of the page it is two elements for one thing.
  const rNow = resolveTarget(e.target, S, 'number');
  const rBase = resolve(e.target, baseScene, { want: 'number' });
  const r = rNow.el ? rNow : rBase;
  const d = r.el;
  if (!d) return notFound(e, S, r);
  const lbl = labelOf(d);
  const span = e.op === 'fromTo' || e.op === 'notFromTo';
  const said = (v) => (typeof v === 'number' ? formatNumber(v) : `"${truncate(v, 40)}"`);
  const expected = span
    ? `${lbl} ${e.op === 'fromTo' ? 'goes' : 'does not go'} from ${said(e.from)} to ${said(e.to)}`
    : `${lbl} ${CHANGE_WORDS[e.op]}${e.by !== undefined ? ` by ${formatNumber(e.by)}` : ''}`;

  const afterD = rNow.el ? world.descAt(rNow.el.eid, frame.tEval) : null;
  let beforeD = world.descAt(d.eid, frame.tBase);
  // On the wire "before" is the last answer that had this field, from the same endpoint if there is one.
  if (d.wire) {
    beforeD = beforeOnWire(afterD || d, S);
    if (!afterD) {
      return verdict('unverified', expected, `The response${S.wire && S.wire.x ? ` to ${wireLabel(S.wire.x)}` : ''} has no ${targetWords(e.target)} to compare with what it was before.`, { reason: 'no-baseline', element: evidenceOf(d) });
    }
    if (!beforeD) {
      return verdict('unverified', expected, `${capitalize(lbl)} is ${truncate(shownText(afterD), 60) || 'empty'} now, and this is the first time it has been seen in this recording, so there is nothing to compare it with.`, { reason: 'no-baseline', element: evidenceOf(d) });
    }
  }
  if (!(beforeD && beforeD.vis) && rBase.el) {
    const same = !afterD || sameThing(afterD, rBase.el) || labelOf(afterD, { ctx: true }) === labelOf(rBase.el, { ctx: true });
    if (same) beforeD = rBase.el;
  }
  const after = afterD && afterD.vis ? associatedNumber(afterD, S.scene) : null;
  const before = beforeD && beforeD.vis ? associatedNumber(beforeD, baseScene) : null;
  const afterText = after ? shownText(after.el) : '';
  const beforeText = before ? shownText(before.el) : '';
  const recipe = { type: 'change', el: (after && after.el) || d, op: e.op, by: e.by };

  if (!beforeD || !beforeD.vis) {
    const ok = e.op === 'changed';
    return verdict(ok ? 'match' : 'unverified', expected, `${lbl} was not on the page before ${frame.triggerLabel}; it now shows "${truncate(afterText, 60)}"`, { reason: ok ? undefined : 'no-baseline', element: evidenceOf(d), assertion: recipe });
  }
  if (!afterD || !afterD.vis) {
    return verdict(e.op === 'changed' ? 'match' : 'mismatch', expected, `${lbl} showed "${truncate(beforeText, 60)}" and is no longer on the page`, { element: evidenceOf(beforeD), assertion: recipe });
  }
  const nb = before.value;
  const na = after.value;
  if (span) {
    const numeric = e.valueType === 'number';
    const was = numeric ? nb != null && numbersEqual(nb, e.from) : compareString(beforeText, 'contains', String(e.from)).ok;
    const is = numeric ? na != null && numbersEqual(na, e.to) : compareString(afterText, 'contains', String(e.to)).ok;
    const moved = canon(afterText) !== canon(beforeText);
    const seen = moved
      ? `${lbl} went from ${numeric && nb != null && na != null ? `${formatNumber(nb)} to ${formatNumber(na)}` : `"${truncate(beforeText, 50)}" to "${truncate(afterText, 50)}"`}`
      : `${lbl} stayed at ${numeric && na != null ? formatNumber(na) : `"${truncate(afterText, 60)}"`}`;
    return verdict((was && is) !== (e.op === 'notFromTo') ? 'match' : 'mismatch', expected, seen, {
      element: evidenceOf((after && after.el) || d), before: nb, actual: na, assertion: { ...recipe, from: e.from, to: e.to, numeric }
    });
  }
  if (nb != null && na != null) {
    const diff = na - nb;
    let ok;
    switch (e.op) {
      case 'increase': ok = diff > 0 && (e.by === undefined || numbersEqual(diff, e.by)); break;
      case 'decrease': ok = diff < 0 && (e.by === undefined || numbersEqual(-diff, e.by)); break;
      case 'unchanged': ok = numbersEqual(na, nb) && canon(afterText) === canon(beforeText); break;
      case 'changed': ok = !numbersEqual(na, nb) || canon(afterText) !== canon(beforeText); break;
      case 'notIncrease': ok = diff <= 0; break;
      case 'notDecrease': ok = diff >= 0; break;
      default: ok = false;
    }
    const seen = numbersEqual(na, nb) ? `${lbl} stayed at ${formatNumber(na)}` : `${lbl} went from ${formatNumber(nb)} to ${formatNumber(na)}`;
    return verdict(ok ? 'match' : 'mismatch', expected, seen, { element: evidenceOf(after.el), before: nb, actual: na, assertion: recipe });
  }
  const same = canon(afterText) === canon(beforeText);
  if (e.op === 'unchanged' || e.op === 'changed') {
    const ok = (e.op === 'unchanged') === same;
    return verdict(ok ? 'match' : 'mismatch', expected, same ? `${lbl} still shows "${truncate(afterText, 60)}"` : `${lbl} went from "${truncate(beforeText, 50)}" to "${truncate(afterText, 50)}"`, { element: evidenceOf(d), assertion: recipe });
  }
  return verdict('unverified', expected, `${lbl} shows "${truncate(afterText, 60)}", which is not a number, so EXPECT cannot tell whether it went up or down.`, { reason: 'not-a-number', element: evidenceOf(d) });
}

/** What changed on the page in the window, in words. */
function pageChanges(S) {
  const { world, frame } = S;
  const out = [];
  for (const n of world.navsIn(frame.tBase, frame.tEval)) out.push({ t: n.t, text: n.load ? `the page loaded ${pathOf(n.url)}` : `the URL changed to ${pathOf(n.url)}` });
  for (const d of world.dialogsIn(frame.tBase, frame.tEval)) out.push({ t: d.t, text: `a browser ${d.type} said "${truncate(d.message, 60)}"` });
  for (const n of world.netIn(frame.tBase, frame.tEval)) out.push({ t: n.t, text: `${reqLabel(n)} was sent` });
  const appeared = [];
  const vanished = [];
  const changed = [];
  for (const [, w] of S.win) {
    if (w.appearedAt !== null && shownText(w.desc)) appeared.push(w);
    else if (w.startVis && !w.visibleAtEnd && shownText(w.desc)) vanished.push(w);
    else if (w.startVis && w.visibleAtEnd && w.before && w.touched) {
      const a = shownText(w.desc);
      const b = shownText(w.before);
      if (canon(a) !== canon(b)) changed.push({ w, a, b });
    }
  }
  const outermost = (list) => list.filter((w) => !list.some((o) => o !== w && S.sceneAll.isAncestor(o.desc, w.desc)));
  for (const w of outermost(appeared).slice(0, 3)) out.push({ t: w.appearedAt, text: `"${messageText(w.desc)}" appeared`, el: w.desc });
  for (const w of outermost(vanished).slice(0, 2)) out.push({ t: w.goneAt ?? frame.tEval, text: `"${messageText(w.desc)}" disappeared`, el: w.desc });
  // Innermost changed text: the value, not every container around it.
  const inner = changed.filter((c) => !changed.some((o) => o !== c && S.sceneAll.isAncestor(c.w.desc, o.w.desc)));
  for (const c of inner.slice(0, 3)) out.push({ t: frame.tEval, text: `${labelOf(c.w.desc)} went from "${truncate(c.b, 30)}" to "${truncate(c.a, 30)}"`, el: c.w.desc });
  return out.sort((a, b) => a.t - b.t);
}

function evalActivity(e, S) {
  if (!S.frame.trigger) {
    return verdict('unverified', e.understood || describeExpectation(e), 'There was no action before this to compare against.', { reason: 'no-trigger' });
  }
  // For a service, what "happens" is what it does to others: the calls it makes.
  const changes = S.world.wireOnly ? wireActivity(S) : pageChanges(S);
  const after = `after ${S.frame.triggerLabel}`;
  if (e.op === 'nothing') {
    return verdict(changes.length ? 'mismatch' : 'match', `Nothing changes ${after}`, changes.length ? `${capitalize(joinList(changes.slice(0, 3).map((c) => c.text)))}` : 'Nothing changed', {
      element: evidenceOf(changes.find((c) => c.el)?.el), changes: changes.slice(0, 8).map((c) => c.text), assertion: { type: 'none' }
    });
  }
  return verdict(changes.length ? 'match' : 'mismatch', `Something changes ${after}`, changes.length ? capitalize(joinList(changes.slice(0, 3).map((c) => c.text))) : 'Nothing changed: no new content, no request, no navigation', {
    changes: changes.slice(0, 8).map((c) => c.text), assertion: { type: 'none' }
  });
}

// ---------------------------------------------------------------------------
// outcome: "the payment should fail"
// ---------------------------------------------------------------------------

function evalOutcome(e, S) {
  const { world, frame } = S;
  // Said of a request to a service, the answer decides.
  const onWire = outcomeOnWire(e, S, K);
  if (onWire) return onWire;
  const fresh = [...S.win.values()].filter((w) => w.appearedAt !== null);
  const uiError = findKind({ kindOf: 'error' }, fresh, S.sceneAll)[0];
  const uiSuccess = findKind({ kindOf: 'success' }, fresh, S.sceneAll)[0];
  const reqs = world.netIn(frame.tBase, frame.tEval);
  const netFail = reqs.filter(failedRequest);
  const writesOk = reqs.filter((n) => (n.method || 'GET').toUpperCase() !== 'GET' && !failedRequest(n) && !n.pending);
  const subject = e.about ? capitalize(e.about.replace(/^the /, 'the ')) : 'The action';
  const expected = `${subject} ${e.op === 'success' ? 'succeeds' : 'fails'}`;
  const net = netFail.length ? `${reqLabel(netFail[0])} ${reqOutcome(netFail[0])}` : (writesOk.length ? `${reqLabel(writesOk[0])} ${reqOutcome(writesOk[0])}` : '');
  const recipe = { type: 'kind', kindOf: e.op === 'success' ? 'success' : 'error', present: true, el: (e.op === 'success' ? uiSuccess : uiError)?.desc, insteadEl: (e.op === 'success' ? uiError : uiSuccess)?.desc };

  if (e.op === 'failure') {
    if (uiSuccess) {
      return verdict('mismatch', expected, `The page reported success: "${messageText(uiSuccess.desc)}"${netFail.length ? `, even though ${net}` : ''}`, {
        element: evidenceOf(uiSuccess.desc), requests: netFail.slice(0, 3), assertion: recipe
      });
    }
    if (uiError) return verdict('match', expected, `An error was shown: "${messageText(uiError.desc)}"${net ? ` (${net})` : ''}`, { element: evidenceOf(uiError.desc), assertion: recipe });
    if (netFail.length) return verdict('match', expected, `${net}`, { requests: netFail.slice(0, 3), assertion: { type: 'network', mode: 'status', value: 'fail', urlPart: pathOf(netFail[0].url).split('?')[0], method: netFail[0].method }, notes: ['the request failed, but the page showed no message about it'] });
    if (writesOk.length) return verdict('mismatch', expected, `${net}, and no error was shown`, { requests: writesOk.slice(0, 3), assertion: recipe });
    return verdict('unverified', expected, 'EXPECT saw no error message, no success message and no request, so it cannot tell.', { reason: 'no-signal' });
  }
  if (uiError) {
    return verdict('mismatch', expected, `An error was shown: "${messageText(uiError.desc)}"${net ? ` (${net})` : ''}`, { element: evidenceOf(uiError.desc), requests: netFail.slice(0, 3), assertion: recipe });
  }
  if (netFail.length) {
    return verdict('mismatch', expected, uiSuccess ? `The page says "${messageText(uiSuccess.desc)}", but ${net}` : `${net}`, {
      element: evidenceOf(uiSuccess?.desc), requests: netFail.slice(0, 3), assertion: { type: 'network', mode: 'status', value: 'ok', urlPart: pathOf(netFail[0].url).split('?')[0], method: netFail[0].method }
    });
  }
  if (uiSuccess) return verdict('match', expected, `The page reported success: "${messageText(uiSuccess.desc)}"${net ? ` (${net})` : ''}`, { element: evidenceOf(uiSuccess.desc), assertion: recipe });
  if (writesOk.length) return verdict('match', expected, net, { requests: writesOk.slice(0, 3), assertion: { type: 'network', mode: 'status', value: 'ok', urlPart: pathOf(writesOk[0].url).split('?')[0], method: writesOk[0].method } });
  return verdict('unverified', expected, 'EXPECT saw no error message, no success message and no request, so it cannot tell.', { reason: 'no-signal' });
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

// What evaluate-wire.js borrows from here.
const K = {
  verdict, evidenceOf, compareString, compareNumber, numberPhrase, canon, saysWord, resolveTarget, notFound, withNotes, evalAll, peersDisagree,
  findKind, when, sim, resolve, makeScene, targetWords,
  opposite: STATE_OPPOSITE, evalNetwork: (e, S) => evalNetwork(e, S)
};

const EVALUATORS = {
  __proto__: null,
  text: evalText, state: evalState, exists: evalExists, count: evalCount, url: evalUrl, title: evalTitle,
  console: (e, S) => (e.op === 'says' || e.op === 'notSays' ? evalLogText(e, S, K) : evalConsole(e, S)),
  network: evalNetwork, change: evalChange, activity: evalActivity, outcome: evalOutcome,
  format: (e, S) => evalFormat(e, S, K)
};

/**
 * @param {object} expectation  from parseUtterance()
 * @param {import('./world.js').World} world
 * @param {object} frame  { tBase, tEval, trigger, triggerLabel, pointerEid, lastEid, aliasOf, sourceLookup, basePath }
 */
export function evaluate(expectation, world, frame) {
  if (expectation.kind === 'note') {
    return verdict('unverified', '', expectation.why ? capitalize(expectation.why) + '.' : 'Kept as a note.', { reason: 'note' });
  }
  const fn = EVALUATORS[expectation.kind];
  if (!fn) return verdict('unverified', expectation.understood || '', 'EXPECT does not know how to check this yet.', { reason: 'unsupported' });
  const S = prepare(world, frame);
  let v;
  try {
    v = fn(expectation, S);
  } catch (err) {
    v = verdict('unverified', expectation.understood || '', 'EXPECT hit an internal error while checking this.', { reason: 'error', error: String(err && err.stack ? err.stack.split('\n').slice(0, 3).join(' | ') : err) });
  }
  if (!v.expected) v.expected = expectation.understood || describeExpectation(expectation);
  // Something a service has not sent yet may still be on its way (see analyze: PATIENCE_MS).
  if (S.wire && v.status !== 'match') {
    const A = v.assertion || {};
    const outbound = v.element && v.element.wire && v.element.wire.dir !== 'in';
    const positive = !expectation.negated && !expectation.not && !/^(?:absent|gone|notCalled|none|notSays|ne|notContains)$/.test(expectation.op || '');
    const t = expectation.target;
    const aboutSent = Boolean(t && (t.kindOf === 'toast' || /\b(?:message|reply|notification|e?mail|sms|reaction|webhook|alert)\b/.test(t.phrase || '')));
    // Only when nothing of the kind has been sent at all: one that was sent and says something
    // else, or went somewhere else, is judged as it stands (and judged again if another arrives).
    if (positive && !outbound && (A.open || (v.reason === 'target-not-found' && aboutSent))) v.open = true;
  }

  // What else went wrong in the same window is usually the cause.
  if (v.status === 'mismatch') {
    const failed = world.netIn(frame.tBase, frame.tEval).filter(failedRequest);
    const errors = world.logsIn(frame.tBase, frame.tEval, 'error');
    const related = {};
    const already = new Set((v.requests || []).map((n) => n.id).filter(Boolean));
    const others = failed.filter((n) => !n.id || !already.has(n.id));
    if (others.length && expectation.kind !== 'network') related.requests = others.slice(0, 4).map((n) => ({ method: n.method, url: n.dir === 'out' ? n.url : pathOf(n.url), status: n.status, error: n.error, t: n.t, resBody: n.resBody ? truncate(String(n.resBody), 200) : undefined, dir: n.dir, peer: n.peer, soft: n.soft }));
    if (errors.length && expectation.kind !== 'console') related.console = errors.slice(0, 4).map((l) => ({ text: truncate(l.text, 240), t: l.t, uncaught: l.uncaught, stack: l.stack ? truncate(l.stack, 400) : undefined, source: l.source, line: l.line }));
    if (related.requests || related.console) v.related = related;
  }
  return v;
}
