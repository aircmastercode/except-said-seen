// Which element did they mean?
//
// A spoken target ("cart count", "the pay button", "error under the email field") is matched
// against the elements the recorder saw. Matching uses the names a developer gave the element
// (test ids, ids, labels), the text a user sees, the section it lives in, and - when a repo has
// been X-rayed - the component and variable names from the source code.
//
// The resolver never guesses silently: it returns a score, the runners-up, and whether the
// choice was ambiguous, so the UI can ask and the report can say how the phrase was read.

import { tokenize, stem, wordSimilarity, extractNumbers, soleNumber, squash } from './text.js';
import { areSynonyms, sameWord, COMPOUND_PARTS, TYPE_ROLES, TYPE_NOUNS, KIND_ACCEPTS, ERROR_TEXT, SUCCESS_TEXT, TARGET_STOPWORDS } from './lexicon.js';
import { isFormControl, isInteractive, isCheckable, isGeneratedId, shownText } from './describe.js';

const ACCEPT = 0.5;       // minimum score to accept a match
const NAME_FLOOR = 0.52;  // how well the *name* must match on its own, before any bonus
const TIE = 0.06;         // scores this close are considered ambiguous

const INDEX = new WeakMap();

function addTokens(set, value, { numbers = false } = {}) {
  if (!value) return;
  for (const t of tokenize(value)) {
    if (!numbers && /^\d+$/.test(t)) continue;
    if (t.length === 1 && !/\d/.test(t)) continue;
    set.add(t);
  }
}

/** Token sets for an element, computed once. */
function indexOf(d, aliasOf) {
  let x = INDEX.get(d);
  if (x) return x;
  const strong = new Set();
  const text = new Set();
  const weak = new Set();
  const ctx = new Set();
  const alias = new Set();
  // A field of a response is known by its key ("total"); the path to it ("order.total") says
  // where it is, which is context. Everything else on the wire has a name of its own.
  const field = Boolean(d.wire) && d.key !== undefined && /^(?:field|object|list|item)$/.test(d.tag || '');
  addTokens(strong, d.testid);
  if (!isGeneratedId(d.id)) addTokens(strong, d.id);
  if (field) addTokens(strong, d.key); else addTokens(strong, d.name);
  addTokens(strong, d.label);
  addTokens(strong, d.nameAttr);
  addTokens(strong, d.placeholder);
  addTokens(strong, d.col);
  // Other names it goes by, given on purpose: a list of results is also "results" and "entries".
  addTokens(alias, d.aka);
  const t = squash(d.text || '');
  const summary = Boolean(d.wire) && /^(?:object|list|item|response|call|reply|event)$/.test(d.tag || '') && d.jt !== 'string' && d.jt !== 'number' && d.jt !== 'boolean' && d.jt !== 'text';
  if (t && t.length <= 80 && !summary) addTokens(text, t);
  // A list item answers to what it is called: the user "Asha Rao".
  if (d.ilabel) addTokens(text, d.ilabel);
  addTokens(weak, d.cls);
  if (d.href) addTokens(weak, String(d.href).split(/[?#]/)[0].split('/').filter(Boolean).pop());
  addTokens(ctx, d.ctx);
  if (aliasOf) for (const a of aliasOf(d) || []) addTokens(alias, a);
  const ident = new Set();
  // What a field holds is not part of what it is called.
  for (const s of d.wire ? [strong] : [strong, text]) for (const tok of s) if (!TARGET_STOPWORDS.has(tok)) ident.add(tok);
  x = { strong, text, weak, ctx, alias, ident, wire: Boolean(d.wire) };
  INDEX.set(d, x);
  return x;
}

function sim(q, t) {
  if (q === t) return 1;
  if (areSynonyms(q, t) || areSynonyms(stem(q), stem(t))) return 0.9;
  return wordSimilarity(q, t);
}

function bestIn(q, set, weight) {
  let best = 0;
  let tok = null;
  if (set.has(q)) return { score: weight, tok: q };
  for (const t of set) {
    const s = sim(q, t) * weight;
    if (s > best) { best = s; tok = t; }
  }
  return { score: best, tok };
}

/** How well a list of spoken words is covered by an element (and, softly, by where it lives). */
function coverage(Q, x, parentIdx, heard) {
  if (!Q.length) return { cov: 0, matched: new Set() };
  let sum = 0;
  const matched = new Set();
  for (const q of Q) {
    let best = { score: 0, tok: null };
    for (const [set, w] of [[x.strong, 1], [x.text, 0.88], [x.alias, x.wire ? 0.9 : 0.8], [x.weak, 0.6]]) {
      const b = bestIn(q, set, w);
      if (b.score > best.score) best = b;
      if (best.score >= 1) break;
    }
    // A field of a response is named by its key. A word that merely means something similar
    // ("discount" for "coupon") is a guess about another field, not a name for this one.
    if (x.wire && best.tok && best.tok !== q && stem(best.tok) !== stem(q) && !sameWord(q, best.tok) && !sameWord(stem(q), stem(best.tok)) &&
        (areSynonyms(q, best.tok) || areSynonyms(stem(q), stem(best.tok)))) best = { score: Math.min(best.score, 0.45), tok: null };
    if (best.score >= 0.55 && best.tok) {
      matched.add(best.tok);
      if (heard && best.tok !== q && stem(best.tok) !== stem(q) && !areSynonyms(q, best.tok) && !areSynonyms(stem(q), stem(best.tok))) {
        heard.set(q, best.tok);
      }
    }
    // "User name", heard as one word, may be two in a response: the name, inside the user.
    if (x.wire && best.score < 0.55 && COMPOUND_PARTS[q]) {
      const parts = coverage(COMPOUND_PARTS[q], x, parentIdx);
      if (parts.cov > best.score) { best = { score: parts.cov, tok: null }; for (const t of parts.matched) matched.add(t); }
    }
    if (best.score < 0.5) {
      let c = bestIn(q, x.ctx, 1).score;
      for (const px of parentIdx) c = Math.max(c, bestIn(q, px.strong, 1).score, bestIn(q, px.text, 0.8).score);
      best = { score: Math.max(best.score, c * 0.46), tok: null };
    }
    sum += best.score;
  }
  return { cov: sum / Q.length, matched };
}

function ctxCoverage(Q, x, parentIdx) {
  if (!Q.length) return 0;
  let sum = 0;
  for (const q of Q) {
    let c = bestIn(q, x.ctx, 1).score;
    for (const px of parentIdx) c = Math.max(c, bestIn(q, px.strong, 1).score, bestIn(q, px.text, 0.85).score);
    sum += c;
  }
  return sum / Q.length;
}

const CONTROL_ROLES = new Set(['button', 'link', 'textbox', 'searchbox', 'spinbutton', 'checkbox', 'radio', 'combobox',
  'listbox', 'switch', 'tab', 'img', 'heading', 'slider', 'option', 'menuitem']);

function typeBonus(target, d) {
  const hint = target.typeHint;
  if (!hint) return 0;
  const roles = TYPE_ROLES[hint];
  if (!roles) {
    if (hint === 'badge') return (d.kinds || []).includes('badge') ? 0.08 : 0;
    return 0;
  }
  if (roles.includes(d.role)) return 0.12;
  if (hint === 'textbox' && isFormControl(d)) return 0.1;
  if (CONTROL_ROLES.has(d.role)) return -0.25;
  return -0.05;
}

function wantBonus(want, d) {
  if (!want) return 0;
  const shown = shownText(d);
  switch (want) {
    case 'number':
      if (soleNumber(shown) !== null) return 0.12;
      if (extractNumbers(shown).length) return 0.04;
      return isFormControl(d) ? -0.02 : -0.12;
    case 'toggle': return isCheckable(d) ? 0.15 : -0.3;
    case 'onoff': return isCheckable(d) || (d.st && (d.st.selectable || d.st.pressed)) ? 0.15 : isInteractive(d) ? -0.05 : -0.2;
    case 'select': return isCheckable(d) || (d.st && (d.st.selectable || d.st.selected || d.st.pressed || d.st.current)) ? 0.12 : isInteractive(d) ? 0 : -0.1;
    case 'expand': return d.st && (d.st.expandable || d.st.expanded) ? 0.15 : 0;
    case 'control': return isInteractive(d) ? 0.1 : -0.18;
    case 'field': return isFormControl(d) ? 0.12 : -0.05;
    case 'focus': return isInteractive(d) ? 0.08 : -0.1;
    default: return 0;
  }
}

/**
 * Build the lookup helpers a resolution needs for one set of candidate elements.
 * @param {object[]} elements element descriptions (usually: everything visible at one moment)
 */
export function makeScene(elements, opt = {}) {
  const byEid = new Map();
  for (const d of elements) byEid.set(d.eid, d);
  const parentsOf = (d) => {
    const out = [];
    let p = d.p;
    for (let i = 0; i < 5 && p != null; i++) {
      const pd = byEid.get(p);
      if (!pd) break;
      out.push(pd);
      p = pd.p;
    }
    return out;
  };
  const isAncestor = (a, b) => parentsOf(b).some((p) => p.eid === a.eid);
  let kids = null;
  const childrenOf = (d) => {
    if (!kids) {
      kids = new Map();
      for (const e of elements) {
        if (e.p == null) continue;
        if (!kids.has(e.p)) kids.set(e.p, []);
        kids.get(e.p).push(e);
      }
    }
    return kids.get(d.eid) || [];
  };
  return { elements, byEid, parentsOf, isAncestor, childrenOf, aliasOf: opt.aliasOf, pointer: opt.pointer, last: opt.last, recent: opt.recent || new Set() };
}

const LAST_ITEM = new WeakMap();
/** The row, card or list item that holds the element last used, if it is in one. */
function lastItemOf(scene) {
  if (!LAST_ITEM.has(scene)) LAST_ITEM.set(scene, scene.parentsOf(scene.last).find((p) => isItemLike(p)) || null);
  return LAST_ITEM.get(scene);
}

function related(scene, a, b) {
  return a.eid === b.eid || scene.isAncestor(a, b) || scene.isAncestor(b, a);
}

// "items left count", "number of unread": the word says a figure is meant; it is rarely part of
// the element's own name.
const MEASURE_WORDS = new Set(['count', 'counter', 'number', 'figure', 'amount', 'rate', 'percentage', 'percent', 'ratio', 'stat', 'statistic', 'metric', 'level', 'reading']);
const hasMeasureWord = (target) => (target.allTokens || target.tokens || []).some((t) => MEASURE_WORDS.has(t)) &&
  (target.allTokens || target.tokens || []).some((t) => !MEASURE_WORDS.has(t));

/**
 * Score one element against a spoken target. Returns { score, base, heard }.
 * `lenient`: true accepts the place when nothing in it answers to the head word; 'measure'
 * leaves measure words ("count") out of the name.
 */
export function scoreElement(target, d, scene, want, lenient = false) {
  const x = indexOf(d, scene.aliasOf);
  const parentIdx = scene.parentsOf(d).map((p) => indexOf(p, scene.aliasOf));
  const dropMeasure = lenient === 'measure';
  // "The pay button" names a button called Pay. On the wire the same kind of word may be the
  // key itself: "pages", "items", "link".
  const typeIsName = Boolean(d.wire) && Boolean(target.typeWord) && tokenize(d.key !== undefined ? d.key : d.name).some((w) => w === target.typeWord || stem(w) === target.typeWord);
  const notType = (t) => (typeIsName || (t !== target.typeWord && stem(t) !== target.typeWord)) && !(dropMeasure && MEASURE_WORDS.has(t));
  const head = (target.tokens || []).filter(notType);
  const all = (target.allTokens || target.tokens || []).filter(notType);
  const heard = new Map();

  let base;
  if (!all.length) {
    // The phrase was only a type ("the button", "the checkbox", "the badge").
    const roles = TYPE_ROLES[target.typeHint] || [];
    base = roles.includes(d.role) || (d.kinds || []).includes(target.typeHint) ? 0.6 : 0;
  } else {
    const precisionOf = (matched) => (x.ident.size ? Math.min(1, matched.size / Math.min(x.ident.size, 6)) : 0.5);
    const flat = coverage(all, x, parentIdx, heard);
    base = flat.cov * (0.75 + 0.25 * precisionOf(flat.matched));
    if (target.scopeTokens && target.scopeTokens.length && head.length) {
      // "price of filter coffee": the head names the element, the scope names where it lives.
      const own = coverage(head, x, [], heard);
      const where = ctxCoverage(target.scopeTokens, x, parentIdx);
      const split = own.cov * (0.62 + 0.38 * where) * (0.75 + 0.25 * precisionOf(own.matched));
      // Something that answers only to the scope words is the place, not the thing in it.
      if (own.cov < 0.5 && lenient !== true) base *= 0.8;
      if (split > base) base = split;
    }
    // Without its measure word the match is a guess, and only something showing a figure will do.
    if (dropMeasure) base = extractNumbers(shownText(d)).length ? base * 0.85 : 0;
  }
  if (base <= 0) return { score: 0, base: 0, heard };

  let score = base + typeBonus(target, d) + wantBonus(want, d);
  if (d.wire && (d.wire.part === 'reply' || d.wire.part === 'head')) {
    // What the other side answered, and headers, come second to what was sent and to the body,
    // unless they were asked for.
    const asked = (target.allTokens || target.tokens || []).some((t) => (d.wire.part === 'reply' ? /^(?:repl(?:y|ied)|respon[sd]e[ds]?|answer(?:ed)?|returned|back)$/ : /^headers?$/).test(t)) || (d.wire.part === 'head' && /^headers?$/.test(target.typeWord || ''));
    if (!asked) score -= 0.1;
  }
  if (target.soft && target.soft.length) {
    const mine = [x.strong, x.text, x.weak];
    score += 0.08 * target.soft.filter((q) => mine.some((set) => bestIn(q, set, 1).score >= 0.9)).length / target.soft.length;
  }
  // "The status" of a response is the one nearest the top, not the payment's status inside it.
  if (d.wire && d.key !== undefined) score -= Math.min(0.2, 0.07 * Math.max(0, parentIdx.length - 1));
  if (!d.vis) score -= 0.2;
  if (scene.recent.has(d.eid)) score += 0.04;
  if (scene.pointer && related(scene, scene.pointer, d)) score += 0.06;
  if (scene.last && scene.last.eid === d.eid) score += 0.03;
  if (d.inVp) score += 0.02;
  return { score, base, heard };
}

function byPosition(a, b) {
  const ay = a.box ? a.box[1] : 0;
  const by = b.box ? b.box[1] : 0;
  if (Math.abs(ay - by) > 6) return ay - by;
  return (a.box ? a.box[0] : 0) - (b.box ? b.box[0] : 0);
}

/**
 * Resolve a spoken target to one element.
 * @returns {{ el, score, ambiguous: object[], near: object[], heard: Map, via: string }}
 */
export function resolve(target, scene, { want } = {}) {
  const empty = { el: null, score: 0, ambiguous: [], near: [], heard: new Map(), via: 'none' };
  if (!target) return empty;

  // "this", "it": what the pointer is on, or what was just used.
  if (target.deictic) {
    const order = target.deictic === 'pointer' ? [scene.pointer, scene.last] : [scene.last, scene.pointer];
    const hasWords = (target.tokens && target.tokens.length) || target.typeHint;
    for (const cand of order) {
      if (!cand) continue;
      const current = scene.byEid.get(cand.eid) || cand;
      if (!hasWords) return { ...empty, el: current, score: 1, via: cand === scene.pointer ? 'pointer' : 'last' };
      // "this button": the pointed element, or the nearest relative of the right type.
      const pool = [current, ...scene.parentsOf(current), ...scene.elements.filter((d) => d.p === current.eid)];
      let best = null;
      for (const d of pool) {
        const roles = TYPE_ROLES[target.typeHint] || [];
        const s = (roles.includes(d.role) ? 0.7 : 0) + scoreElement(target, d, scene, want).score * 0.3;
        if (s > 0.5 && (!best || s > best.s)) best = { d, s };
      }
      if (best) return { ...empty, el: best.d, score: 0.9, via: cand === scene.pointer ? 'pointer' : 'last' };
    }
    if (!hasWords) return empty;
  }

  // "Last saved", "first name": if something is called exactly that, the word is part of its
  // name and not a position in a list.
  if (target.ordinal && target.asName) {
    const words = tokenize(target.asName).filter((t) => !TARGET_STOPWORDS.has(t));
    const called = resolve({ phrase: target.asName, tokens: words, allTokens: words, typeHint: target.typeHint, typeWord: target.typeWord }, scene, { want });
    const own = words.filter((t) => t !== target.typeWord && stem(t) !== target.typeWord);
    if (called.el && own.length > 1 && nameCoverage(own, called.el, scene) >= 0.95) return { ...called, asName: true };
  }

  let scored = [];
  const heardAll = new Map();
  let close = [];
  const rank = (lenient) => {
    scored = [];
    close = [];
    for (const d of scene.elements) {
      const { score, base, heard } = scoreElement(target, d, scene, want, lenient);
      if (score <= 0.2) continue;
      if (base >= NAME_FLOOR) scored.push({ d, score, heard }); else close.push({ d, score });
    }
    scored.sort((a, b) => b.score - a.score || byPosition(a.d, b.d));
  };
  rank(false);
  // "price of filter coffee" on a page where nothing is called a price: fall back to the place.
  if ((!scored.length || scored[0].score < ACCEPT) && target.scopeTokens && target.scopeTokens.length) rank(true);
  // "items left count" on a page where nothing is called a count: the figure shown for "items left".
  if ((!scored.length || scored[0].score < ACCEPT) && hasMeasureWord(target)) rank('measure');

  // "The role dropdown" is a dropdown. When something of the kind that was named answers to
  // the words, nothing of another kind does (a column header that also says "Role").
  const typeRoles = TYPE_ROLES[target.typeHint];
  if (typeRoles && scored.length) {
    const typed = scored.filter((s) => s.score >= ACCEPT && (typeRoles.includes(s.d.role) || (target.typeHint === 'textbox' && isFormControl(s.d))));
    if (typed.length) scored = typed;
  }

  // "The heading" with nothing else said is the page's main heading, not every heading on it.
  const typeOnly = !(target.allTokens || target.tokens || []).some((t) => t !== target.typeWord && stem(t) !== target.typeWord);
  if (typeOnly && target.typeHint === 'heading' && !target.ordinal && scored.length > 1) {
    const top = Math.min(...scored.map((s) => s.d.level || 9));
    scored = scored.filter((s) => (s.d.level || 9) === top);
  }
  // A row that only labels the columns is never "the first row" or "a row".
  if (scored.some((s) => !isHeaderRow(s.d, scene))) scored = scored.filter((s) => !isHeaderRow(s.d, scene));
  if (!scored.length || scored[0].score < ACCEPT) {
    const near = [...scored, ...close].sort((a, b) => b.score - a.score).slice(0, 3).map((s) => s.d);
    return { ...empty, near };
  }

  // "The second user's role", "the price of the first item": the ordinal picks the owner, and
  // the thing asked about is inside it.
  if (target.ordinal && target.ordinalIn === 'scope' && target.scope && target.headTokens && target.headTokens.length) {
    const owner = resolve({ phrase: target.scope, tokens: target.scopeTokens, allTokens: target.scopeTokens, ordinal: target.ordinal }, scene, {});
    if (owner.el) {
      const inside = scene.elements.filter((d) => scene.isAncestor(owner.el, d));
      const part = resolve({ phrase: target.head || target.phrase, tokens: target.headTokens, allTokens: target.headTokens, typeHint: target.typeHint, typeWord: target.typeWord }, { ...scene, elements: inside }, { want });
      if (part.el) return { ...part, via: 'ordinal', group: owner.group };
      return owner;
    }
    if (owner.via === 'ordinal-out-of-range') return owner;
  }

  // Ordinals pick among the group of similar matches, in reading order.
  if (target.ordinal) {
    // "The first user", "the last task": the nth of the things that are counted under that name
    // (the rows of the Users table, not the link, the heading and the table called "Users").
    const counted = resolveGroup({ ...target, ordinal: undefined }, scene);
    if (counted.members.length && (counted.via === 'elements' || counted.via === 'children')) {
      const list = [...counted.members].sort(byPosition);
      const nth = target.ordinal === -1 ? list[list.length - 1] : list[target.ordinal - 1];
      if (!nth) return { ...empty, near: list.slice(0, 3), via: 'ordinal-out-of-range', groupSize: list.length };
      return { ...empty, el: nth, score: 1, via: 'ordinal', group: list };
    }
    let group = scored.filter((s) => s.score >= Math.max(ACCEPT, scored[0].score - 0.15)).map((s) => s.d);
    // "The first product" is one of the cards, not the grid that holds them.
    const items = group.filter(isItemLike);
    const single = group.filter((d) => !isCollectionLike(d));
    if (items.length) group = items; else if (single.length) group = single;
    const outer = group.filter((d) => !group.some((o) => o !== d && scene.isAncestor(o, d)));
    outer.sort(byPosition);
    const pick = target.ordinal === -1 ? outer[outer.length - 1] : outer[target.ordinal - 1];
    if (!pick) return { ...empty, near: outer.slice(0, 3), via: 'ordinal-out-of-range', groupSize: outer.length };
    return { ...empty, el: pick, score: scored[0].score, via: 'ordinal', group: outer };
  }

  let top = scored[0];
  // A <label> is the name of its field. Asked what "the language" says, or what state it is in,
  // the answer is the field's - unless the label itself was asked for.
  if (top.d.tag === 'label' && !/^(?:label|text|caption)$/.test(target.typeWord || '')) {
    const said = squash(top.d.text || '').toLowerCase();
    const field = scored.find((s) => isFormControl(s.d) && s.score >= ACCEPT && [s.d.label, s.d.name].some((v) => v && squash(v).toLowerCase() === said));
    if (field) top = field;
  }
  // Nested matches (a row and the value inside it) are the same answer, not an ambiguity:
  // prefer the innermost element that still carries what we want to read.
  const rivals = [];
  for (const s of scored.slice(1)) {
    if (s.score < top.score - TIE) break;
    if (related(scene, s.d, top.d)) {
      // On the wire a list and its items are both named; the better match is the one that was meant.
      if (top.d.wire && s.d.wire) continue;
      const inner = scene.isAncestor(top.d, s.d) ? s : top;
      const outer = inner === s ? top : s;
      const preferInner = want === 'number' ? soleNumber(shownText(inner.d)) !== null : want === 'control' || want === 'toggle' || want === 'field' ? isInteractive(inner.d) : true;
      top = preferInner ? inner : outer;
      continue;
    }
    rivals.push(s);
  }
  // Several of the same kind answer equally (a price on every card, a status in every row): the
  // one in the row or card that was just used is the one that was meant.
  let via = 'name';
  if (rivals.length && scene.last) {
    const item = lastItemOf(scene);
    const all = [top, ...rivals];
    const inside = item ? all.filter((s) => scene.isAncestor(item, s.d)) : [];
    if (inside.length === 1 && all.every((s) => s === inside[0] || sameKindOf(s.d, inside[0].d))) {
      top = inside[0];
      rivals.length = 0;
      via = 'context';
    }
  }
  for (const [k, v] of top.heard) heardAll.set(k, v);
  return {
    el: top.d,
    score: top.score,
    ambiguous: rivals.slice(0, 4).map((s) => s.d),
    near: [],
    heard: heardAll,
    via,
    group: target.quant === 'all' ? everyOne(target, scene, scored, top) : undefined
  };
}

/** "Every user", "all the rows": the things counted under that name, or failing that everything that answers to it. */
function everyOne(target, scene, scored, top) {
  const counted = resolveGroup({ ...target, quant: undefined, ordinal: undefined }, scene);
  if (counted.members.length > 1 && (counted.via === 'elements' || counted.via === 'children')) return [...counted.members].sort(byPosition);
  return scored.filter((s) => s.score >= Math.max(ACCEPT, top.score - 0.12)).map((s) => s.d).sort(byPosition);
}

/**
 * Other elements that answer to the phrase about as well as the chosen one, best first.
 * Only for phrases that name something: "the button" alone fits every button on the page.
 */
export function alternatives(target, scene, chosen, { want, margin = 0.15, limit = 6 } = {}) {
  if (!target || target.deictic || target.ordinal) return [];
  const named = (target.allTokens || target.tokens || []).some((t) => t !== target.typeWord && stem(t) !== target.typeWord);
  if (!named) return [];
  // "The role dropdown" can only be a dropdown: a table cell under "Role" does not stand in for it.
  const roles = TYPE_ROLES[target.typeHint];
  const ofType = (d) => !roles || roles.includes(d.role) || (target.typeHint === 'textbox' && isFormControl(d));
  const fits = [];
  let top = 0;
  for (const d of scene.elements) {
    if (!ofType(d)) continue;
    const { score, base } = scoreElement(target, d, scene, want);
    if (base < NAME_FLOOR || score < ACCEPT) continue;
    if (score > top) top = score;
    fits.push({ d, score });
  }
  return fits.filter((s) => s.score >= top - margin && (!chosen || s.d.eid !== chosen.eid))
    .sort((a, b) => b.score - a.score || byPosition(a.d, b.d)).slice(0, limit).map((s) => s.d);
}

// ---------------------------------------------------------------------------
// Kinds: "an error", "a success toast", "the spinner"
// ---------------------------------------------------------------------------

const MESSAGE_KINDS = ['toast', 'dialog', 'tooltip', 'error', 'success'];
const CONTAINER_KINDS = /^(?:dialog|popup|toast|menu|tooltip|spinner)$/;
const ROLE_FOR_KIND = {
  __proto__: null,
  dialog: /^(?:dialog|alertdialog)$/, popup: /^(?:dialog|alertdialog|tooltip|menu)$/, toast: /^(?:status|alert)$/,
  tooltip: /^tooltip$/, menu: /^(?:menu|listbox)$/, spinner: /^progressbar$/, error: /^alert$/, success: /^status$/
};

// A dialog that asks ("Delete user? This cannot be undone.") is a question, not a report.
const ASKS = /\?|\bare you sure\b|\bcan(?:not|'t| not) be undone\b|\bdo you (?:really )?want\b|\bwould you like\b/i;
// Things that show a status, a name or a value in place: never "a message", whatever their class.
const NOT_A_MESSAGE_TAG = /^(?:output|td|th|tr|option|label|legend|summary|h[1-6]|nav|table|form)$/;

/** Could this element be a message (an error, a confirmation, a toast) at all? */
function couldBeMessage(d) {
  const live = /^(?:alert|status|alertdialog)$/.test(d.role || '') && d.tag !== 'output';
  if (live) return /\p{L}/u.test(shownText(d) || d.name || '');
  if (isInteractive(d) || NOT_A_MESSAGE_TAG.test(d.tag || '') || d.col || /^(?:cell|gridcell|row|heading|columnheader)$/.test(d.role || '')) return false;
  if ((d.kinds || []).includes('badge')) return false;
  // A list item is a message only when it is marked as one (a toast in a list of toasts).
  if (d.tag === 'li' && !(d.kinds || []).includes('toast')) return false;
  // A message is words. "3" on a notification bell is a count.
  return /\p{L}/u.test(shownText(d) || d.name || '');
}

/**
 * 0 = not that kind; 1 = the markup says so; lower = inferred from the wording.
 * `recent`: its words appeared or changed after the action being judged.
 */
export function kindStrength(d, kind, { recent = false } = {}) {
  const accepts = KIND_ACCEPTS[kind] || [kind];
  const kinds = d.kinds || [];
  const message = kind === 'error' || kind === 'success' || kind === 'toast';
  if (message && !couldBeMessage(d)) return 0;
  // On the wire "a message" is one that was sent, not what the other side answered.
  if (d.wire && (kind === 'toast' || kind === 'popup') && !kinds.includes('toast')) return 0;
  if (kinds.some((k) => accepts.includes(k))) {
    if ((kind === 'error' && kinds.includes('success')) || (kind === 'success' && kinds.includes('error'))) return 0;
    return 1;
  }
  if (kind === 'error' || kind === 'success') {
    const mine = kind === 'error' ? ERROR_TEXT : SUCCESS_TEXT;
    const theirs = kind === 'error' ? SUCCESS_TEXT : ERROR_TEXT;
    const opposite = kind === 'error' ? 'success' : 'error';
    const text = squash(d.text || '');
    if (!text || kinds.includes(opposite)) return 0;
    const dialog = kinds.includes('dialog') || /^(?:dialog|alertdialog)$/.test(d.role || '') || d.tag === 'dialog';
    if (dialog && ASKS.test(text)) return 0;
    const messagey = kinds.some((k) => MESSAGE_KINDS.includes(k)) || /^(?:alert|status|alertdialog)$/.test(d.role || '');
    if (messagey && mine.test(text) && !theirs.test(text)) return 0.8;
    if (messagey && mine.test(text)) return 0.6;
    // Plain text that newly appeared and reads like an error/success.
    if (recent && text.length <= 160 && mine.test(text) && !theirs.test(text) && !ASKS.test(text)) return 0.55;
    if (kind === 'error' && d.st && d.st.invalid && text) return 0.5;
  }
  return 0;
}

/**
 * Elements of a kind among `entries` (from World.window), best first.
 * Each entry: { desc, appearedAt, visibleAtEnd, startVis }.
 */
export function findKind(target, entries, scene, textTest, { undelivered = false } = {}) {
  const out = [];
  const rest = target.kindRest ? tokenize(target.kindRest).filter((t) => !TARGET_STOPWORDS.has(t)) : [];
  const scope = target.scopeTokens || [];
  const dest = target.dest || [];
  // Where it was said to go counts as plain words for anything that has no destination of its own.
  const destWords = target.destRest ? tokenize(target.destRest).filter((t) => !TARGET_STOPWORDS.has(t)) : [];
  for (const e of entries) {
    const d = e.desc;
    // A message the other side refused reached nobody; it is not "a message" unless asked for.
    if (d.failed && !undelivered) continue;
    let words = [...rest, ...scope];
    if (dest.length && d.wire && d.tag === 'message') {
      // A message that was sent somewhere: it went where it was said to go, or it is not the one.
      const to = tokenize(String(d.to || ''));
      if (!dest.every((q) => to.some((w) => w === q || sim(q, w) >= 0.9))) continue;
      words = rest.filter((w) => !dest.includes(w));
    } else if (destWords.length) words = [...words, ...destWords.filter((w) => !words.includes(w))];
    // Its words are new: it appeared, or what it says changed. A group of controls whose
    // attributes changed (a pressed filter button) is not new words.
    const fresh = e.appearedAt !== null || Boolean(e.textChanged);
    const recent = fresh && !scene.elements.some((o) => o.p === d.eid && isInteractive(o));
    const strength = kindStrength(d, target.kindOf, { recent });
    if (!strength) continue;
    if (textTest && !textTest(d)) continue;
    // Something that was already there and has not changed is a message only if the markup
    // says so or it reads like one: a lone "Failed" in a list is a status.
    if (/^(?:error|success|toast)$/.test(target.kindOf) && !fresh) {
      const explicit = /^(?:alert|status|alertdialog)$/.test(d.role || '') || (d.kinds || []).some((k) => k === 'toast' || k === 'dialog');
      if (!explicit && squash(shownText(d)).split(' ').length < 2) continue;
    }
    let score = strength + (e.appearedAt !== null ? 0.3 : 0) + (e.visibleAtEnd ? 0.05 : 0);
    // The message is the element that carries the words - not the close button inside it,
    // the icon beside it, or the field it is about.
    const hasText = Boolean(shownText(d)) && !isFormControl(d);
    const messagey = /^(?:alert|status|alertdialog|dialog|tooltip)$/.test(d.role || '') || (d.kinds || []).some((k) => k === 'toast' || k === 'dialog' || k === 'tooltip');
    if (hasText) score += 0.1; else score -= 0.4;
    if (messagey) score += 0.15;
    if (isInteractive(d)) score -= 0.3;
    // Markup that names the element itself beats a class name on one of its parts.
    const roleSays = ROLE_FOR_KIND[target.kindOf];
    if ((roleSays && roleSays.test(d.role || '')) || (target.kindOf === 'dialog' && d.tag === 'dialog')) score += 0.2;
    if (words.length) {
      const x = indexOf(d, scene.aliasOf);
      const parentIdx = scene.parentsOf(d).map((p) => indexOf(p, scene.aliasOf));
      const own = coverage(words, x, parentIdx).cov;
      const near = ctxCoverage(words, x, parentIdx);
      const fit = Math.max(own, near);
      if (fit < 0.34) continue; // "email error" must be about email
      score += fit * 0.4;
    }
    out.push({ ...e, score });
  }
  // A container and the message inside it are one message: keep the best of each family.
  // For things that hold other things (a dialog, a menu) the outermost one is the thing itself.
  const holder = CONTAINER_KINDS.test(target.kindOf || '');
  out.sort((a, b) => b.score - a.score || (holder ? (scene.isAncestor(a.desc, b.desc) ? -1 : scene.isAncestor(b.desc, a.desc) ? 1 : 0) : 0));
  const kept = [];
  for (const o of out) {
    if (kept.some((k) => related(scene, k.desc, o.desc))) continue;
    kept.push(o);
  }
  return kept;
}

// ---------------------------------------------------------------------------
// Values next to labels: <span>Total</span><span>₹300</span>
// ---------------------------------------------------------------------------

/** If `d` is a label without a number, find the number it labels. */
export function associatedNumber(d, scene) {
  const own = soleNumber(shownText(d));
  if (d.wire) return { el: d, value: d.jt === 'object' || d.jt === 'array' ? null : own };
  if (own !== null) return { el: d, value: own };
  const nums = extractNumbers(shownText(d));
  if (nums.length) return { el: d, value: null, many: nums.map((n) => n.value) };

  const candidates = [];
  const consider = (o, weight) => {
    if (o.eid === d.eid || !o.vis) return;
    const n = soleNumber(shownText(o));
    if (n === null) return;
    const dx = (o.box ? o.box[0] : 0) - (d.box ? d.box[0] + d.box[2] : 0);
    const dy = Math.abs((o.box ? o.box[1] : 0) - (d.box ? d.box[1] : 0));
    // Values sit to the right of, or just below, their label.
    const dist = (dx >= -4 ? dx : 400 - dx) + dy * 3;
    candidates.push({ o, n, cost: dist * weight });
  };
  for (const o of scene.elements) if (o.p === d.eid) consider(o, 0.5);            // children
  for (const o of scene.elements) if (d.p != null && o.p === d.p) consider(o, 1); // siblings
  const parent = d.p != null ? scene.byEid.get(d.p) : null;
  if (parent) {
    const n = soleNumber(shownText(parent));
    if (n !== null) candidates.push({ o: parent, n, cost: 30 });
    for (const o of scene.elements) if (parent.p != null && o.p === parent.p && o.eid !== parent.eid) consider(o, 1.6); // cousins' row
  }
  if (!candidates.length) return { el: d, value: null };
  candidates.sort((a, b) => a.cost - b.cost);
  return { el: candidates[0].o, value: candidates[0].n, via: 'label' };
}

// ---------------------------------------------------------------------------
// Groups: "3 items in the cart"
// ---------------------------------------------------------------------------

const ITEM_WORDS = /^(?:item|card|row|product|tile|entry|result|line|record|cell|option|post|task|todo|message|comment|order)$/;
// Words that say "this holds the things" or "this is a part of the thing", not "this is one of them".
const COLLECTION_WORDS = /^(?:grid|list|lists|container|wrapper|group|collection|feed|table|items|cards|rows|products|tiles|entries|results|lines|records|options|posts|tasks|todos|messages|comments|orders)$/;
const PART_WORDS = /^(?:count|counter|total|summary|header|footer|title|name|price|label|badge|empty|button|btn|link|icon|image|img|input|form|search|filter|sort|nav|desc|description|text|qty|quantity|body|content|actions)$/;
const wordsOf = (s) => String(s || '').replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
const STATE_CLASS = /\b(?:active|selected|hover|focus|focused|open|current|disabled|first|last|odd|even|is-\w+|has-\w+)\b/g;

/** One of a set of repeated things: a row, a card, a result. */
function isItemLike(d) {
  if (/^(?:listitem|row|option|article|menuitem|treeitem|gridcell)$/.test(d.role || '') || /^(?:li|tr|article)$/.test(d.tag || '')) return true;
  if (isCollectionLike(d)) return false;
  // A class names the thing by its last word: "product-card" is a card, "product-grid" is a grid.
  for (const cls of String(d.cls || '').split(/\s+/)) {
    const w = wordsOf(cls);
    if (w.length && ITEM_WORDS.test(w[w.length - 1])) return true;
  }
  // A test id leads with the family and may end with the instance: "product-masala-chai".
  const t = wordsOf(d.testid);
  if (!t.length) return false;
  if (ITEM_WORDS.test(t[t.length - 1])) return true;
  return ITEM_WORDS.test(t[0]) && !t.slice(1).some((w) => PART_WORDS.test(w) || COLLECTION_WORDS.test(w));
}

/** Something that holds a set of things: a list, a grid, a table. */
export function isCollectionLike(d) {
  if (/^(?:list|table|grid|listbox|menu|tree|feed|rowgroup)$/.test(d.role || '') || /^(?:ul|ol|table|tbody)$/.test(d.tag || '')) return true;
  return [...wordsOf(d.cls), ...wordsOf(d.testid)].some((w) => COLLECTION_WORDS.test(w));
}

const isSemanticItem = (d) => /^(?:listitem|row|option|article|menuitem|treeitem)$/.test(d.role || '') || /^(?:li|tr|article|option)$/.test(d.tag || '');
const classesOf = (d) => squash(String(d.cls || '').replace(STATE_CLASS, ' ')).split(' ').filter(Boolean);
// Only the leading word of a test id says what kind of thing it is; the rest names the instance.
const familyOf = (d) => String(d.testid || '').split(/[-_.:\s]|(?<=\D)(?=\d)/)[0].toLowerCase();

/** Are these two the same kind of thing: two rows, two cards, two tasks (one of them done)? */
function sameKind(a, b) {
  if (a.d.tag !== b.d.tag || (a.d.role || '') !== (b.d.role || '') || a.family !== b.family) return false;
  // On the wire a field is known by its key: every "price" is a price, a "price" is not a "name".
  if (a.d.wire || b.d.wire) {
    if (a.d.wire && b.d.wire && a.d.tag === 'message' && b.d.tag === 'message') return true;
    if (!a.d.wire || !b.d.wire || (a.d.key || '') !== (b.d.key || '')) return false;
    if (a.d.wire.part !== b.d.wire.part) return false;
    return a.d.key !== undefined || a.d.p === b.d.p;
  }
  // The rows of one table and the items of one list are alike whatever state each is in.
  if (a.semantic && a.d.p != null && a.d.p === b.d.p) return true;
  if (!a.cls.length && !b.cls.length) return !a.semantic || a.d.p === b.d.p;
  let shared = 0;
  for (const c of a.cls) if (b.cls.includes(c)) shared += 1;
  if (!shared) return false;
  // One is the other with a modifier added ("todo", "todo completed"), or they share most classes.
  if (shared === a.cls.length || shared === b.cls.length) return true;
  return shared / (a.cls.length + b.cls.length - shared) >= 0.6;
}

function groupBySignature(list) {
  const groups = [];
  for (const d of list) {
    const x = { d, cls: classesOf(d), family: familyOf(d), semantic: isSemanticItem(d) };
    const home = groups.find((g) => g.some((o) => sameKind(o, x)));
    if (home) home.push(x); else groups.push([x]);
  }
  return groups.map((g) => g.map((x) => x.d));
}

/**
 * Count the things a phrase refers to.
 * @returns {{ count: number|null, members: object[], via: string, container?: object, textEl?: object }}
 */
export function resolveGroup(target, scene) {
  const visible = scene.elements.filter((d) => d.vis);
  const headTarget = { ...target, tokens: target.headTokens || target.tokens, allTokens: target.headTokens || target.tokens, scopeTokens: undefined, ordinal: undefined };
  const scopeTarget = target.scope ? { phrase: target.scope, tokens: target.scopeTokens, allTokens: target.scopeTokens, ordinal: target.scopeOrdinal } : null;

  let container = null;
  let scopeLabel = '';
  if (scopeTarget) {
    // "In the table", "in the list": the place is named by what it is. With several, the one
    // that answers to the noun being counted ("users" in the Users table).
    const lastWord = String(target.scope).split(' ').pop() || '';
    const typeWord = TYPE_NOUNS[lastWord] ? lastWord : TYPE_NOUNS[stem(lastWord)] ? stem(lastWord) : null;
    let r = typeWord ? resolve({ ...scopeTarget, typeHint: TYPE_NOUNS[typeWord], typeWord }, makeSceneLike(scene, visible)) : { el: null };
    if (r.el && r.ambiguous.length) {
      const fits = [r.el, ...r.ambiguous].find((d) => scoreElement(headTarget, d, scene).base >= NAME_FLOOR);
      if (fits) r = { ...r, el: fits, ambiguous: [] };
    }
    if (!r.el) r = resolve(scopeTarget, makeSceneLike(scene, visible));
    // Prefer a region over the button that opens it ("cart" the panel, not "cart" the icon),
    // and something that holds other elements over a bare label.
    if (r.el) {
      const holds = (d) => visible.some((x) => scene.isAncestor(d, x));
      const places = [r.el, ...r.ambiguous].filter((d) => !isInteractive(d)).map((d) => {
        if (holds(d)) return { d };
        // A heading names the section around it.
        const parent = /^h[1-6]$/.test(d.tag || '') || d.role === 'heading' ? scene.parentsOf(d)[0] : null;
        return parent && holds(parent) ? { d: parent, label: squash(d.name || d.text || '') } : null;
      }).filter(Boolean);
      container = places[0] ? places[0].d : r.el;
      scopeLabel = (places[0] && places[0].label) || '';
    }
  }
  // "The entries array should have 2 items", "the table should have 5 rows": a word that only
  // says "one of them" counts what the named list itself holds.
  const headWords = headTarget.tokens || [];
  if (container && isCollectionLike(container) && headWords.length === 1 && /^(?:items?|entries|entry|elements?|records?|rows?|results?|objects?|members?)$/.test(headWords[0])) {
    const own = itemsOf(container, scene);
    if (own.length || typeof container.count === 'number') {
      return { count: typeof container.count === 'number' && container.count > own.length ? container.count : own.length, members: own, via: 'children', container, scopeLabel: scopeLabel || undefined };
    }
  }
  const found = countIn(target, scene, visible, headTarget, scopeTarget, container);
  return scopeLabel && found.container === container ? { ...found, scopeLabel } : found;
}

/** A row that only labels the columns of a table. */
export function isHeaderRow(d, scene) {
  if (d.hdr) return true;
  if (!(d.tag === 'tr' || d.role === 'row')) return false;
  const cells = scene.childrenOf(d);
  return cells.length > 0 && cells.every((c) => c.role === 'columnheader');
}

/**
 * The repeated things a container holds: the rows of a table, the items of a list, the cards
 * of a grid. Looks through wrappers (a <tbody>, a scroll area) but never inside an item.
 */
export function itemsOf(container, scene) {
  const found = [];
  const visit = (parent, depth) => {
    for (const c of scene.childrenOf(parent)) {
      if (!c.vis || isHeaderRow(c, scene)) continue;
      found.push(c);
      if (!isItemLike(c) && depth < 3) visit(c, depth + 1);
    }
  };
  visit(container, 1);
  const groups = groupBySignature(found);
  const items = groups.filter((g) => g.every(isItemLike));
  const pool = items.length ? items : groups.filter((g) => g.length > 1);
  // The first group found is the outermost; among equals it is the one to count.
  let best = [];
  for (const g of pool) if (g.length > best.length) best = g;
  // A single row that only says there is nothing ("No tasks yet") is not a task.
  if (best.length === 1) {
    const only = best[0];
    const says = shownText(only);
    if (/(?:^|[\s_-])(?:empty|placeholder|no-?results?|no-?data|none)(?:$|[\s_-])/i.test(only.cls || '') || (says.split(' ').length <= 8 && /^(?:no |nothing\b|there (?:is|are) no\b|you (?:have|do not have) no\b)/i.test(says))) return [];
  }
  return best;
}

function countIn(target, scene, visible, headTarget, scopeTarget, container) {
  const inScope = (d) => {
    if (!scopeTarget) return true;
    if (container && (scene.isAncestor(container, d))) return true;
    // "The first order" is one particular order: nothing outside it counts.
    if (scopeTarget.ordinal) return false;
    const x = indexOf(d, scene.aliasOf);
    const parents = scene.parentsOf(d).map((p) => indexOf(p, scene.aliasOf));
    return ctxCoverage(scopeTarget.tokens, x, parents) >= 0.6;
  };

  // What answers to the noun, in the place that was named.
  const matches = [];
  for (const d of visible) {
    if (isHeaderRow(d, scene)) continue;
    const { score, base } = scoreElement(headTarget, d, scene);
    if (score >= ACCEPT && base >= NAME_FLOOR && inScope(d)) matches.push({ d, score });
  }
  const scoreOf = new Map(matches.map((m) => [m.d.eid, m.score]));
  const avg = (g) => g.reduce((sum, d) => sum + (scoreOf.get(d.eid) || 0), 0) / g.length;

  // The ways the noun can be counted.
  const sets = [];
  // The things themselves: repeated, item-like elements that answer to the noun (rows marked "task").
  const things = matches.map((m) => m.d).filter((d) => isItemLike(d) && !isCollectionLike(d) && !isInteractive(d));
  for (const g of groupBySignature(things)) sets.push({ members: g, via: 'elements', rank: avg(g) + (g.length > 1 ? 0.1 : 0) });
  // Or what holds them: a table, list or grid that answers to the noun (the "Users" table).
  for (const m of matches) {
    if (!isCollectionLike(m.d)) continue;
    const items = itemsOf(m.d, scene);
    // With nothing in it, it is an empty list only if it shows nothing or says it is empty.
    // "2 items left" is a line that states a number, not a list with no items.
    const listOrTable = /^(?:list|table|grid|listbox|rowgroup|tree|feed)$/.test(m.d.role || '') || /^(?:ul|ol|table|tbody)$/.test(m.d.tag || '');
    if (!items.length && !listOrTable) {
      const says = shownText(m.d);
      if (says && countFromText(target, [m.d])) continue;
      if (says && !/\b(?:empty|no (?:items|results|data|records|entries|matches)|nothing|0 (?:items|results))\b/i.test(says) && says.length < 200) continue;
    }
    sets.push({ members: items, via: 'children', holder: m.d, rank: m.score + 0.05, total: typeof m.d.count === 'number' && m.d.count > items.length ? m.d.count : undefined });
  }
  if (sets.length) {
    // The outermost things win: the cards, not the titles inside them.
    for (const set of sets) {
      const inner = set.members.length && sets.some((o) => o !== set && o.members.length && set.members.every((d) => o.members.some((od) => scene.isAncestor(od, d))));
      if (inner) set.rank -= 0.2;
    }
    sets.sort((x, y) => y.rank - x.rank || y.members.length - x.members.length);
    const best = sets[0];
    const key = (set) => set.members.map((d) => d.eid).sort().join(',');
    // Two equally good ways of counting that disagree: say so rather than pick one.
    const rival = sets.find((o) => o !== best && best.rank - o.rank < 0.05 && o.members.length !== best.members.length && key(o) !== key(best));
    return {
      count: best.total ?? best.members.length, members: best.members, via: best.via, container: best.holder || container || undefined,
      rival: rival ? { count: rival.members.length, members: rival.members } : undefined
    };
  }

  // Nothing answers to the noun, but the place that was named exists: count what it holds.
  if (container) {
    const kids = itemsOf(container, scene);
    if (kids.length) return { count: kids.length, members: kids, via: 'children', container };
    const asText = countFromText(target, [container, ...visible.filter((d) => scene.isAncestor(container, d))]);
    if (asText) return { ...asText, container };
    if (/\b(?:empty|no items|nothing|no results|0 items)\b/i.test(shownText(container)) || !shownText(container)) {
      return { count: 0, members: [], via: 'empty', container };
    }
    return { count: 0, members: [], via: 'children', container };
  }

  // Other elements that answer to the noun. One whose text states a number ("3 results") is read;
  // several of one kind are counted; a mixed bag of unrelated elements is not a count of anything.
  const others = groupBySignature(matches.map((m) => m.d));
  const stated = countFromText(target, matches.map((m) => m.d)) || countFromText(target, visible);
  if (stated) return stated;
  if (others.length === 1) return { count: others[0].length, members: others[0], via: 'elements' };
  if (others.length > 1) {
    const ranked = others.map((g) => ({ g, rank: avg(g) + (g.length > 1 ? 0.1 : 0) })).sort((x, y) => y.rank - x.rank);
    if (ranked[0].rank - ranked[1].rank >= 0.15) return { count: ranked[0].g.length, members: ranked[0].g, via: 'elements' };
  }
  return { count: null, members: [], via: 'none' };
}

function makeSceneLike(scene, elements) {
  return { ...scene, elements };
}

/** A figure the page states for a noun: "3 results", "2 items left", "Showing 12 products". */
export function countFromText(target, elements) {
  const words = (target.headTokens || target.tokens || []).map((t) => stem(t));
  if (!words.length) return null;
  for (const d of elements) {
    const text = shownText(d).toLowerCase();
    if (!text || text.length > 200) continue;
    // "Total users 12 Active today 7" is several figures run together, not "12 active".
    if (extractNumbers(text).length !== 1) continue;
    const m = /(\d+)\s+([a-z]+)/g;
    let hit;
    while ((hit = m.exec(text))) {
      if (words.some((w) => sim(w, stem(hit[2])) >= 0.9)) return { count: Number(hit[1]), members: [], via: 'text', textEl: d };
    }
  }
  return null;
}

/** Are these two the same kind of thing in the same kind of place: two status cells, two prices on two cards? */
export function sameKindOf(a, b) {
  const wrap = (d) => ({ d, cls: classesOf(d), family: familyOf(d), semantic: isSemanticItem(d) });
  return (a.col || '') === (b.col || '') && sameKind(wrap(a), wrap(b));
}

/** Every word an element answers to: what it says, what it is called, and where it sits. */
export function allWordsOf(d, scene) {
  const x = indexOf(d, scene.aliasOf);
  return new Set([...x.strong, ...x.text, ...x.weak, ...x.ctx, ...x.alias, ...tokenize(shownText(d))]);
}

/** How fully an element's own names and words cover a list of spoken words, in [0, 1]. */
export function nameCoverage(tokens, d, scene) {
  return coverage(tokens, indexOf(d, scene.aliasOf), []).cov;
}

/** Every sequence of words the element goes by: what it says, and what it is called in the markup. */
export function wordSequences(d) {
  return [shownText(d), d.name, d.label, d.testid, isGeneratedId(d.id) ? '' : d.id, d.placeholder, d.nameAttr]
    .filter(Boolean).map((v) => tokenize(v)).filter((w) => w.length);
}

export { ACCEPT, NAME_FLOOR, TIE, isItemLike };
