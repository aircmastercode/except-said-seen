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
import { resolve, makeScene, findKind, associatedNumber, resolveGroup, alternatives, isCollectionLike } from './resolve.js';
import { labelOf, nameOf, shownText, isFormControl, isInteractive, isCheckable, sameThing } from './describe.js';
import {
  norm, squash, truncate, wordsToNumbers, extractNumbers, soleNumber, formatNumber, numbersEqual, tokenize, stem,
  wordSimilarity, editDistance, relTime, joinList, capitalize
} from './text.js';
import { STATE_WORDS, KIND_NOUN, COMPOUNDS, areSynonyms } from './lexicon.js';
import { describeExpectation } from './parse.js';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const verdict = (status, expected, seen, extra = {}) => ({ status, expected, seen, ...extra });

/** Text as compared: lower case, digits for number words, joined compounds, light punctuation. */
export function canon(s) {
  let out = wordsToNumbers(norm(s));
  for (const [rx, to] of COMPOUNDS) out = out.replace(rx, to);
  // "10% off" on the page is "10 percent off" when spoken.
  out = out.replace(/(\d)\s*%/g, '$1 percent ');
  return out.replace(/[^\p{L}\p{N}%₹$€£./@+\- ]+/gu, ' ').replace(/\s+/g, ' ').trim();
}
const loose = (s) => canon(s).replace(/[^\p{L}\p{N}]/gu, '');

/**
 * Could `said` be a mis-hearing of `shown`? One letter apart, and not simply another form of
 * the same word: "Add" and "Added", "Apply" and "Applied" are different messages, and telling
 * them apart is often the whole point of the check.
 */
function misheard(shown, said) {
  if (shown === said) return true;
  if (/\d/.test(shown) || /\d/.test(said)) return false;
  if (Math.min(shown.length, said.length) < 4) return false;
  if (stem(shown) === stem(said)) return false;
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
  const wordAligned = () => (` ${a} `).includes(` ${b} `) || (b.includes(' ') && la.includes(lb)) || (lb.length >= 4 && la === lb);
  let ok = false;
  let fuzzy = false;
  switch (op) {
    case 'equals': ok = a === b || la === lb; break;
    case 'ne': return { ok: !(a === b || la === lb), fuzzy: false };
    case 'contains': ok = wordAligned() || a.includes(b); break;
    case 'notContains': return { ok: !(wordAligned() || a.includes(b)), fuzzy: false };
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

const UNIT_PREFIX = { INR: '₹', USD: '$', EUR: '€', GBP: '£' };
function fmtValue(n, unit) {
  const s = formatNumber(n);
  if (!unit) return s;
  if (UNIT_PREFIX[unit]) return `${UNIT_PREFIX[unit]}${s}`;
  if (unit === '%') return `${s}%`;
  return `${s} ${unit}`;
}

const NUM_OP = { eq: 'is', ne: 'is not', gt: 'is more than', gte: 'is at least', lt: 'is less than', lte: 'is at most', approx: 'is about' };
function numberPhrase(e) {
  if (e.op === 'between') return `is between ${fmtValue(e.value, e.unit)} and ${fmtValue(e.value2, e.unit)}`;
  return `${NUM_OP[e.op] || 'is'} ${fmtValue(e.value, e.unit)}`;
}

const STR_OP = { equals: 'says', contains: 'contains', notContains: 'does not contain', ne: 'does not say', startsWith: 'starts with', endsWith: 'ends with' };

function evidenceOf(d) {
  if (!d) return undefined;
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
  const all = world.stateAt(frame.tEval);
  const now = all.filter((d) => d.vis);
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
  const opt = { aliasOf: frame.aliasOf, pointer, last, recent };
  return { world, frame, all, now, win, recent, scene: makeScene(now, opt), sceneAll: makeScene(all, opt) };
}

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
    seen = `Nothing on the page matched ${targetWords(e.target)}.${near.length ? ` Closest: ${joinList(near, 'or')}.` : ''}`;
  }
  const src = sourceHint(e.target, S);
  const expected = e.understood || describeExpectation(e);
  if (!deictic && r.via !== 'ordinal-out-of-range' && e.target && e.target.tokens && e.target.tokens.length) {
    // Not finding it is only 'could not verify' when EXPECT has no idea what was meant. If the element
    // was on screen earlier, or the source defines it, then its absence is what was seen.
    const known = knownEarlier(e.target, S);
    if (known) {
      return verdict('mismatch', expected, `${capitalize(labelOf(known))} is not on the page`, { assertion: { type: 'visible', el: known }, source: src || undefined });
    }
    if (src) {
      return verdict('mismatch', expected, `Nothing matching ${targetWords(e.target)} is on the page. The source defines it (${src.what} at ${src.where}), but it was not rendered.`, { source: src });
    }
  }
  return verdict('unverified', expected, seen, {
    reason: 'target-not-found', suggestions: near, source: src || undefined
  });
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
    const ok = compareNumber(actual, e);
    const shownValue = shownText(valueEl);
    const seen = via === 'label'
      ? `${lbl} shows ${formatNumber(actual)} ("${truncate(shownValue, 60)}")`
      : `${lbl} shows ${/^[\s\d.,-]+$/.test(shownValue) ? formatNumber(actual) : `"${truncate(shownValue, 60)}"`}`;
    return verdict(ok ? 'match' : 'mismatch', expected, seen, {
      element: evidenceOf(valueEl), actual,
      assertion: { type: 'text', el: valueEl, mode: 'number', op: e.op, value: e.value, value2: e.value2 }
    });
  }

  const shown = shownText(d);
  const op = e.op;
  let { ok, fuzzy } = compareString(shown, op, e.value, e.quoted);
  let mode = op;
  // "the first item should be masala chai": a card says more than its title.
  if (!ok && op === 'equals' && !isInteractive(d) && !/^(?:heading)$/.test(d.role || '') && shown.length > String(e.value).length * 1.6) {
    const c = compareString(shown, 'contains', e.value, e.quoted);
    if (c.ok) { ok = true; fuzzy = c.fuzzy; mode = 'contains'; }
  }
  const expected = `${lbl} ${STR_OP[op] || 'says'} "${truncate(e.value, 80)}"`;

  // "the total should equal the subtotal": the value names another element.
  if (!ok && e.valueRef) {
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
  const notes = [];
  if (fuzzy) notes.push('matched allowing for a mis-heard word');

  // A label that flashes ("Added", "Copied", "Saving…") and goes back: it did say that.
  if (!ok && (op === 'equals' || op === 'contains' || op === 'startsWith' || op === 'endsWith')) {
    const flash = saidDuringWindow(d, S, (text) => compareString(text, op, e.value, e.quoted).ok || (mode !== op && compareString(text, 'contains', e.value, e.quoted).ok));
    if (flash) {
      ok = true;
      seen = `${lbl} said "${truncate(flash.text, 80)}" (${when(S, flash.t)})${shown ? `, then "${truncate(shown, 60)}"` : ''}`;
      notes.push('it had changed again by the time you finished speaking');
    }
  }

  const out = verdict(ok ? 'match' : 'mismatch', expected, seen, {
    element: evidenceOf(d),
    assertion: { type: 'text', el: d, mode, value: e.value, field: isFormControl(d) }
  });
  if (notes.length) out.notes = notes;
  return out;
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
  image: (d) => d.role === 'img' || /^(?:img|svg|picture|canvas|video)$/.test(d.tag || ''),
  button: (d) => d.role === 'button' || d.tag === 'button',
  link: (d) => d.role === 'link' || d.tag === 'a',
  heading: (d) => d.role === 'heading' || /^h[1-6]$/.test(d.tag || ''),
  checkbox: (d) => d.role === 'checkbox' || d.role === 'switch',
  field: (d) => isFormControl(d),
  dropdown: (d) => d.role === 'combobox' || d.role === 'listbox' || d.tag === 'select'
};
const IS_A_ALIAS = { picture: 'image', photo: 'image', img: 'image', icon: 'image', logo: 'image', title: 'heading', header: 'heading', input: 'field', textbox: 'field', 'text box': 'field', 'text field': 'field', select: 'dropdown', 'drop down': 'dropdown', hyperlink: 'link' };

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
  for (const d of near.slice(1)) {
    const text = shownText(d);
    if (!text || text.length > 160) break;
    const v = evalTextOn({ ...e, op: 'contains' }, S, r, d);
    if (v.status === 'match') {
      v.notes = [...(v.notes || []), 'matched the element around the word you pointed at'];
      return v;
    }
  }
  return null;
}

/** "the toast should say ...": a target named only by what kind of thing it is. */
function resolveKind(target, S) {
  const entries = [...S.win.values()].filter((w) => w.visibleAtEnd || w.appearedAt !== null);
  const found = findKind(target, entries, S.sceneAll);
  const hit = found.find((f) => f.visibleAtEnd) || found[0];
  return hit ? { el: hit.desc, score: 1, ambiguous: [], near: [], heard: new Map(), via: 'kind', transient: !hit.visibleAtEnd } : null;
}

function evalText(e, S) {
  const want = e.valueType === 'number' ? 'number' : undefined;
  if (e.target && e.target.kindOf && !(e.target.tokens && e.target.tokens.length) && !e.target.deictic) {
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
  const r = resolveTarget(e.target, S, want);
  if (!r.el) return notFound(e, S, r);
  if (e.target.quant === 'all' && r.group && r.group.length > 1) return evalAll(e, S, r, (d) => evalTextOn(e, S, r, d));
  const first = evalTextOn(e, S, r, r.el);
  if (first.status === 'mismatch' && (r.via === 'pointer' || r.via === 'last') && e.valueType !== 'number') {
    const around = evalPointed(e, S, r);
    if (around) return around;
  }
  // Several elements can answer to one word ("coupon": the field, the button, the message).
  // If the best guess does not say it and another one does, that is the one that was meant.
  if (first.status === 'mismatch' && e.valueType !== 'number' && !e.valueRef && /^(?:equals|contains|startsWith|endsWith)$/.test(e.op)) {
    for (const other of alternatives(e.target, S.scene, r.el)) {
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
  disabled: 'control', enabled: 'control', checked: 'toggle', unchecked: 'toggle', focused: 'focus', blurred: 'focus',
  empty: 'field', filled: 'field', required: 'field', optional: 'field', readonly: 'field', editable: 'field',
  invalid: 'field', valid: 'field'
};

/** The state an element is actually in, along the axis the expectation asks about. */
function actualState(op, d, S) {
  const st = d.st || {};
  switch (op) {
    case 'disabled': case 'enabled': return st.disabled ? 'disabled' : 'enabled';
    case 'checked': case 'unchecked':
      if (!isCheckable(d) && st.checked === undefined && st.pressed === undefined) return null;
      return st.checked || st.pressed ? 'checked' : 'unchecked';
    case 'selected': case 'unselected':
      return st.selected || st.checked || st.pressed || st.current ? 'selected' : 'unselected';
    case 'focused': case 'blurred': return st.focused ? 'focused' : 'blurred';
    case 'required': case 'optional': return st.required ? 'required' : 'optional';
    case 'readonly': case 'editable': return st.readonly || st.disabled ? 'readonly' : 'editable';
    case 'invalid': case 'valid': return st.invalid ? 'invalid' : 'valid';
    case 'busy': case 'idle': {
      const spinning = st.busy || (d.kinds || []).includes('spinner') || S.now.some((o) => o.p === d.eid && (o.kinds || []).includes('spinner'));
      return spinning ? 'busy' : 'idle';
    }
    case 'empty': case 'filled': {
      if (isFormControl(d)) return String(d.value ?? '') === '' ? 'empty' : 'filled';
      const text = shownText(d);
      const hasItems = S.now.some((o) => o.p === d.eid && o.vis);
      if (!text && !hasItems) return 'empty';
      if (/\b(?:is empty|empty|no items|nothing (?:here|yet|to show)|no results|0 items|nothing in)\b/i.test(text)) return 'empty';
      return 'filled';
    }
    default: return null;
  }
}

function evalStateOn(e, S, d) {
  const lbl = labelOf(d);
  const expected = `${lbl} is ${STATE_WORDS[e.op] || e.op}`;
  const actual = actualState(e.op, d, S);
  if (actual === null) {
    return verdict('unverified', expected, `${lbl} is not something that can be ${STATE_WORDS[e.op] || e.op} (it is a ${d.role || d.tag}).`, {
      reason: 'not-applicable', element: evidenceOf(d)
    });
  }
  let seen = `${lbl} is ${STATE_WORDS[actual] || actual}`;
  if ((e.op === 'empty' || e.op === 'filled') && actual === 'filled') {
    const shown = shownText(d);
    seen = isFormControl(d) ? `${lbl} contains "${truncate(shown, 60)}"` : `${lbl} shows "${truncate(shown, 80)}"`;
  }
  return verdict(actual === e.op ? 'match' : 'mismatch', expected, seen, {
    element: evidenceOf(d), assertion: { type: 'state', el: d, op: e.op, field: isFormControl(d) }
  });
}

function evalState(e, S) {
  const split = splitParts(e, S, evalState, WANT_FOR_STATE[e.op]);
  if (split) return split;
  const r = resolveTarget(e.target, S, WANT_FOR_STATE[e.op]);
  if (!r.el) return notFound(e, S, r);
  if (e.target.quant === 'all' && r.group && r.group.length > 1) return evalAll(e, S, r, (d) => evalStateOn(e, S, d));
  if ((e.op === 'empty' || e.op === 'filled') && !isFormControl(r.el)) return evalEmptiness(e, S, r);
  return withNotes(evalStateOn(e, S, r.el), r);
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

const EMPTY_TEXT = /\b(?:no (?:results?|items?|matches|products?|records?|entries|data|orders?|messages?)|nothing|not found|is empty|0 (?:results?|items?|matches))\b/i;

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
  const hit = findText(e.text, S, e.quoted);
  const expected = e.op === 'absent' ? `The text "${truncate(e.text, 80)}" is not shown` : `The text "${truncate(e.text, 80)}" is shown`;
  if (e.op === 'absent') {
    if (!hit) return verdict('match', expected, 'It is not on the page', { assertion: { type: 'textGone', text: e.text } });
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
  return verdict('mismatch', expected, `That text is not on the page${describeNew(S)}`, { assertion: { type: 'textShown', text: e.text } });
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

const OPPOSITE_KIND = { error: 'success', success: 'error' };

function evalExistsKind(e, S) {
  const t = e.target;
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

function evalExists(e, S) {
  if (!e.target) return evalExistsText(e, S);
  const t = e.target;
  // "the checkout page should open" is about where you are.
  if (t.typeHint === 'page' && t.tokens.length) {
    return evalUrl({ kind: 'url', op: 'on', value: t.tokens.filter((x) => !/^(?:page|screen|view)$/.test(x)).join(' ') || t.phrase, negated: e.op !== 'present' || undefined }, S);
  }
  if (t.kindOf) return evalExistsKind(e, S);

  const r = resolve(t, S.scene, {});
  const lbl = r.el ? labelOf(r.el) : targetWords(t);
  const textOk = (d) => !e.text || compareString(shownText(d), 'contains', e.text, e.quoted).ok;
  const saying = e.text ? ` saying "${truncate(e.text, 60)}"` : '';

  if (e.op === 'present') {
    const expected = `${capitalize(lbl)}${saying} is shown`;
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
    if (transient.el && textOk(transient.el)) {
      const w = S.win.get(transient.el.eid);
      const out = verdict('match', `${capitalize(labelOf(transient.el))}${saying} is shown`, `${capitalize(labelOf(transient.el))} appeared ${when(S, w.appearedAt)}`, {
        element: evidenceOf(transient.el), assertion: { type: 'visible', el: transient.el, text: e.text }
      });
      out.notes = ['it was gone again by the time you finished speaking'];
      return out;
    }
    // In the document but hidden.
    const hidden = resolve(t, S.sceneAll, {});
    if (hidden.el && !hidden.el.vis) {
      return verdict('mismatch', `${capitalize(labelOf(hidden.el))}${saying} is shown`, `${capitalize(labelOf(hidden.el))} exists but is hidden`, {
        element: evidenceOf(hidden.el), assertion: { type: 'visible', el: hidden.el, text: e.text }
      });
    }
    // "I should see order placed": maybe they meant the words.
    const asText = findText(e.text || t.phrase, S, false);
    if (asText) {
      const out = verdict('match', `"${t.phrase}" is shown`, `${labelOf(asText.w.desc)} says "${messageText(asText.w.desc)}"`, {
        element: evidenceOf(asText.w.desc), assertion: { type: 'textShown', text: e.text || t.phrase }
      });
      if (asText.fuzzy) out.notes = ['matched allowing for a mis-heard word'];
      return out;
    }
    // Seen at some other time in this recording -> we know what it is, and it is not here now.
    const known = knownEarlier(t, S);
    const src = sourceHint(t, S);
    if (known) {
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
  if (r.el && textOk(r.el)) {
    return withNotes(verdict('mismatch', expected, `${capitalize(lbl)} is ${e.op === 'gone' ? 'still ' : ''}shown${shownText(r.el) && shownText(r.el).length < 100 && nameOf(r.el) !== shownText(r.el) ? `: "${messageText(r.el)}"` : ''}`, {
      element: evidenceOf(r.el), assertion: { type: 'hidden', el: r.el }
    }), r);
  }
  if (r.group && r.group.length) { /* quant all handled by r.el above */ }
  // Not visible. Do we know what it was?
  const before = knownEarlier(t, S);
  const out = verdict('match', before ? `${capitalize(labelOf(before))} ${e.op === 'gone' ? 'goes away' : 'is not shown'}` : expected, 'It is not on the page', {
    assertion: before ? { type: 'hidden', el: before } : { type: 'textGone', text: t.phrase }
  });
  if (!before) out.notes = [`EXPECT never saw ${targetWords(t)} during this recording, so this only confirms it is not visible now`];
  return out;
}

// ---------------------------------------------------------------------------
// count
// ---------------------------------------------------------------------------

const COUNT_OP = { eq: 'exactly', ne: 'not', gt: 'more than', gte: 'at least', lt: 'fewer than', lte: 'at most' };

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

function evalCount(e, S) {
  const t = e.target;
  const g = resolveGroup(t, S.scene);
  const what = `"${t.head || t.phrase}"${t.scope ? ` in "${t.scope}"` : ''}`;
  const expected = `${capitalize(COUNT_OP[e.op] || 'exactly')} ${e.value} × ${what}`;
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
    if (e.value === 0 && e.op === 'eq') {
      return verdict('match', expected, `None found`, { assertion: { type: 'textGone', text: t.head || t.phrase }, notes: ['EXPECT found nothing by that name on the page'] });
    }
    const r = resolve(t, S.scene, {});
    return verdict('unverified', expected, `EXPECT could not work out what counts as ${what} on this page.`, {
      reason: 'target-not-found', suggestions: (r.near || []).map((d) => `"${nameOf(d)}"`).slice(0, 3)
    });
  }
  const ok = compareNumber(g.count, { op: e.op, value: e.value });
  let seen;
  if (g.via === 'text') seen = `${labelOf(g.textEl)} says "${truncate(shownText(g.textEl), 60)}"`;
  else if (g.via === 'empty') seen = `${labelOf(g.container)} is empty${shownText(g.container) ? ` ("${truncate(shownText(g.container), 60)}")` : ''}`;
  else {
    const names = g.members.slice(0, 4).map((d) => `"${truncate(nameOf(d), 30)}"`);
    const where = g.scopeLabel ? ` in "${truncate(g.scopeLabel, 40)}"` : g.container ? ` in ${labelOf(g.container)}` : '';
    seen = g.count === 0
      ? `None found${where}${describeEmpty(S)}`
      : `${g.count} found${where}${names.length ? `: ${names.join(', ')}${g.members.length > 4 ? ', …' : ''}` : ''}`;
  }
  return verdict(ok ? 'match' : 'mismatch', expected, seen, {
    actual: g.count,
    element: evidenceOf(g.members[0] || g.textEl || g.container),
    group: g.members.slice(0, 12).map(evidenceOf),
    assertion: { type: 'count', members: g.members, container: g.container, textEl: g.textEl, op: e.op, value: e.value, via: g.via }
  });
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
  const headings = S.now.filter((d) => d.role === 'heading' && (d.level === undefined || d.level <= 2));
  for (const h of headings) if (covers(tokenize(shownText(h)).map(stem))) return { ok: true, via: 'heading', el: h, url: u };
  if (covers(tokenize(S.world.titleAt(S.frame.tEval)).map(stem))) return { ok: true, via: 'title', url: u };
  return { ok: false, url: u, headings };
}

function evalUrl(e, S) {
  const { world, frame } = S;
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
  const title = S.world.titleAt(S.frame.tEval);
  let { ok } = compareString(title, e.op === 'equals' ? 'equals' : 'contains', e.value, e.quoted);
  if (e.negated) ok = !ok;
  return verdict(ok ? 'match' : 'mismatch', `The page title ${e.negated ? 'does not ' : ''}${e.op === 'equals' ? (e.negated ? 'equal' : 'is') : 'contain' + (e.negated ? '' : 's')} "${e.value}"`, `The page title is "${truncate(title, 80)}"`, {
    assertion: { type: 'title', mode: e.op, value: e.value, negated: e.negated }
  });
}

// ---------------------------------------------------------------------------
// console / network
// ---------------------------------------------------------------------------

function evalConsole(e, S) {
  const logs = S.world.logsIn(S.world.t0 - 1, S.frame.tEval, e.level);
  const noun = e.level === 'warning' ? 'console warning or error' : 'console error';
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
  return `${n.method || 'GET'} ${truncate(pathOf(n.url), 70)}`;
}

function reqOutcome(n) {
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
  const reqs = world.netIn(frame.tBase, frame.tEval);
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

  let matches = matchRequests(e, reqs);
  if (!e.method && e.op === 'status' && matches.length > 1) {
    // "The orders request should return 201": of a POST and the GET that follows it, the one
    // the action was for - the one that changes something.
    const writes = matches.filter((n) => !/^(?:GET|HEAD|OPTIONS)$/.test((n.method || 'GET').toUpperCase()));
    if (writes.length) matches = writes;
  }
  const recipe = { type: 'network', mode: e.op, method: e.method, urlPart: e.target ? (e.target.path || e.target.tokens.join('-')) : (matches[0] ? pathOf(matches[0].url).split('?')[0] : undefined), value: e.value, negated: e.negated };

  if (e.op === 'notCalled') {
    return verdict(matches.length ? 'mismatch' : 'match', `${capitalize(what)} is not sent`, matches.length ? `${reqLabel(matches[0])} was sent (${when(S, matches[0].t) || 'during the recording'})` : `No such request was sent${after}`, {
      requests: matches.slice(0, 4), assertion: recipe
    });
  }
  if (e.op === 'called') {
    const n = matches.length;
    const ok = e.value ? n === e.value : n > 0;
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

const CHANGE_WORDS = { increase: 'goes up', decrease: 'goes down', unchanged: 'stays the same', changed: 'changes', notIncrease: 'does not go up', notDecrease: 'does not go down' };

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
  const expected = `${lbl} ${CHANGE_WORDS[e.op]}${e.by !== undefined ? ` by ${formatNumber(e.by)}` : ''}`;

  const afterD = rNow.el ? world.descAt(rNow.el.eid, frame.tEval) : null;
  let beforeD = world.descAt(d.eid, frame.tBase);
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
  const changes = pageChanges(S);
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

const EVALUATORS = {
  text: evalText, state: evalState, exists: evalExists, count: evalCount, url: evalUrl, title: evalTitle,
  console: evalConsole, network: evalNetwork, change: evalChange, activity: evalActivity, outcome: evalOutcome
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

  // What else went wrong in the same window is usually the cause.
  if (v.status === 'mismatch') {
    const failed = world.netIn(frame.tBase, frame.tEval).filter(failedRequest);
    const errors = world.logsIn(frame.tBase, frame.tEval, 'error');
    const related = {};
    if (failed.length && expectation.kind !== 'network') related.requests = failed.slice(0, 4).map((n) => ({ method: n.method, url: pathOf(n.url), status: n.status, error: n.error, t: n.t, resBody: n.resBody ? truncate(String(n.resBody), 200) : undefined }));
    if (errors.length && expectation.kind !== 'console') related.console = errors.slice(0, 4).map((l) => ({ text: truncate(l.text, 240), t: l.t, uncaught: l.uncaught, stack: l.stack ? truncate(l.stack, 400) : undefined, source: l.source, line: l.line }));
    if (related.requests || related.console) v.related = related;
  }
  return v;
}
