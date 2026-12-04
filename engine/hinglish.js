// Hinglish (romanised Hindi mixed with English) -> the plain English the parser understands.
//
//   "cart count do hona chahiye"          -> "cart count should be 2"
//   "cart mein teen items hone chahiye"   -> "there should be 3 items in cart"
//   "koi error nahi aana chahiye"         -> "error should not appear"
//   "pay button disable hona chahiye"     -> "pay button should be disabled"
//
// Hindi puts the verb last ("X Y hona chahiye" = "X should be Y"), so each rule finds
// the verb group at the end of the clause and moves it between subject and complement.
// This is a rewrite layer only: the result goes through the normal English parser.

import { lookupState, HINGLISH_NUMBERS } from './lexicon.js';

const SPELLING = [
  [/\b(?:chahie|chaiye|chahiyen|chaheye|chaahiye|chahiya|chaiya)\b/g, 'chahiye'],
  [/\b(?:nahin|nhi|nai|nahee|nahi)\b/g, 'nahi'],
  [/\b(?:hone|honi|hoga|hogi|honge|hongi)\b/g, 'hona'],
  [/\bho (?:jana|jaana|jaye|jaaye|jani|jaani|jane|jaane)\b/g, 'hona'],
  [/\b(?:dikhni|dikhne|dikhe|dikhega|dikhegi|dikhenge|dikhai dena|dikhayi dena|dikh jana|dikh jaana)\b/g, 'dikhna'],
  [/\b(?:aani|aane|aaye|aayega|aayegi|aayenge|aa jana|aa jaana|aa jaye|ana|ani|ane)\b/g, 'aana'],
  [/\b(?:khulni|khulne|khule|khulega|khul jana|khul jaana)\b/g, 'khulna'],
  [/\b(?:milni|milne|mile|milega|milegi|mil jana|mil jaana)\b/g, 'milna'],
  [/\b(?:karni|karne|kare|karega|karegi|karein)\b/g, 'karna'],
  [/\b(?:rahna|rahe|rahega|rahegi|rehni|rehne)\b/g, 'rehna'],
  [/\b(?:jaana|jani|jaani|jane|jaane|jaye|jaaye)\b/g, 'jana'],
  [/\b(?:badhni|badhne|badhe|badh jana)\b/g, 'badhna'],
  [/\b(?:ghatni|ghatne|ghate|ghat jana)\b/g, 'ghatna'],
  [/\b(?:hatni|hatne|hate|hat jana)\b/g, 'hatna'],
  [/\b(?:rupaye|rupay|rupaiye|rupaiya|rupya|rupiye)\b/g, 'rupees'],
  [/\b(?:khaali)\b/g, 'khali'],
  [/\b(?:mai|mei|mein|men)\b/g, 'mein'],
  [/\b(?:pe)\b/g, 'par'],
  [/\b(?:jyada|zyaada|jyaada)\b/g, 'zyada'],
  [/\b(?:niche)\b/g, 'neeche']
];

const LEADING = /^(?:(?:mujhe|mujhko|hume|humein|humko|hamein|yahan|yaha|yahaan|abhi|ab|toh|to|phir|fir|aur|bhi|ki|iske baad|uske baad|is time|is waqt|okay so|ok so|okay|ok|so|and then|and|well|alright|right|yeah so|yeah|um+|uh+|hmm+|also|now|then|haan|acha|accha|achha|theek hai|thik hai|dekho|basically|actually),? )+/;
const TRAILING_AUX = / (?:tha|thi|the|hai|hain|ho|na|yaar|bhai)$/;

// English verb + "hona": "disable hona chahiye" = "should be disabled".
const VERB_HONA = {
  __proto__: null,
  disable: 'be disabled', disabled: 'be disabled', enable: 'be enabled', enabled: 'be enabled',
  show: 'appear', visible: 'appear', display: 'appear', hide: 'disappear', hidden: 'disappear',
  select: 'be selected', selected: 'be selected', check: 'be checked', checked: 'be checked', tick: 'be checked',
  uncheck: 'be unchecked', unchecked: 'be unchecked', clear: 'be empty', reset: 'be empty', empty: 'be empty',
  close: 'close', closed: 'close', open: 'open', reload: 'reload', refresh: 'reload', redirect: 'redirect',
  change: 'change', update: 'update', updated: 'update', fail: 'fail', pass: 'succeed', success: 'succeed',
  successful: 'succeed', submit: 'be submitted', load: 'load', appear: 'appear', disappear: 'disappear',
  increase: 'increase', decrease: 'decrease', expand: 'appear', collapse: 'disappear', focus: 'be focused',
  focused: 'be focused', required: 'be required', lock: 'be disabled', locked: 'be disabled', block: 'be disabled',
  remove: 'disappear', removed: 'disappear', delete: 'disappear', deleted: 'disappear', save: 'be saved', saved: 'be saved'
};

function replaceNumbers(s, names) {
  return s.replace(/\b[a-z]+\b/g, (w, offset) => {
    if (!(w in HINGLISH_NUMBERS)) return w;
    // "Kavya Das" is a person; "das" on its own is ten.
    if (names && names.has(w)) return w;
    // "do not" is English.
    if (w === 'do' && /^ (?:not|i|we|you|it|they)\b/.test(s.slice(offset + 2))) return w;
    if (w === 'che' || w === 'char' || w === 'das' || w === 'sau' || w === 'ath') {
      // Only treat as a number when followed by a noun-ish word or end of phrase.
      const next = s.slice(offset + w.length);
      if (!/^(?: [a-z]+| *$)/.test(next)) return w;
    }
    return String(HINGLISH_NUMBERS[w]);
  });
}

function cleanSubject(sIn) {
  return sIn
    .replace(/\b(?:ka|ki|ke|ko|wala|wali|wale|waala|waali|waale)\b/g, ' ')
    .replace(/\b(?:yeh|ye|is|iss)\b(?= |$)/g, (m, off, str) => (off === 0 ? 'this' : m))
    .replace(/^(?:woh|wo|vo|us|uss) /, 'that ')
    .replace(/\baur\b/g, 'and')
    .replace(/\b(?:sab|saare|sabhi|saari)\b/g, 'all')
    .replace(/\b(?:pehla|pehle|pehli)\b/g, 'first')
    .replace(/\b(?:dusra|doosra|dusri|doosri)\b/g, 'second')
    .replace(/\b(?:teesra|tisra)\b/g, 'third')
    .replace(/\b(?:aakhri|akhri)\b/g, 'last')
    .replace(/\b(?:naya|nayi|naye)\b/g, 'new')
    .replace(/\s+/g, ' ')
    .trim();
}

/** "pay button disabled" -> ["pay button", "disabled"]; "cart count 2" -> ["cart count", "2"] */
function splitComplement(text, names) {
  const words = text.split(' ');
  // number with optional unit at the end
  const num = /^(.*?) (-?\d+(?:\.\d+)?(?: (?:rupees|percent|dollars|items?|times?))?)$/.exec(text);
  if (num && num[1].trim()) return [num[1].trim(), num[2]];
  // "first user's name Bilal Khan": after a possessive comes one word for the thing, then what it should be.
  const owned = /^(.+ \uE000 \S+) (.+)$/.exec(text);
  if (owned) return [owned[1], owned[2]];
  // "name Asha Rao": words written with a capital are the value.
  if (names && names.size && words.length >= 2) {
    let k = words.length;
    while (k > 0 && names.has(words[k - 1])) k -= 1;
    if (k > 0 && k < words.length) return [words.slice(0, k).join(' '), words.slice(k).join(' ')];
  }
  for (let k = Math.min(3, words.length - 1); k >= 1; k--) {
    const suffix = words.slice(-k).join(' ');
    const prefix = words.slice(0, -k).join(' ');
    if (!prefix) continue;
    if (suffix === 'khali') return [prefix, 'empty'];
    if (suffix === 'band') return [prefix, 'closed'];
    if (suffix === 'chalu') return [prefix, 'enabled'];
    if (suffix === 'sahi') return [prefix, 'correct'];
    if (/^qzq\d+qzq$/.test(suffix)) return [prefix, suffix];
    if (lookupState(suffix)) return [prefix, suffix];
  }
  return [text, ''];
}

function convertClause(clauseIn, names) {
  let c = clauseIn.trim();
  if (!c) return c;
  for (const [rx, to] of SPELLING) c = c.replace(rx, to);
  c = c.replace(TRAILING_AUX, '').replace(LEADING, '').trim();
  c = replaceNumbers(c, names);

  const idx = c.indexOf('chahiye');
  if (idx === -1) {
    // Fragments: "success nahi" -> "not success"; "koi error nahi" -> "no error"
    let m = /^koi (?:bhi )?(.+?) nahi$/.exec(c);
    if (m) return `no ${cleanSubject(m[1])}`;
    m = /^(.+?) nahi$/.exec(c);
    if (m) return `not ${cleanSubject(m[1])}`;
    return c;
  }
  let body = c.slice(0, idx).trim().replace(TRAILING_AUX, '').trim();
  let m;

  // "fail hona chahiye", "success hona chahiye", "pass nahi hona chahiye"
  m = /^(?:yeh |ye |request |call |api )?(nahi )?(fail|pass|success|successful|succeed) (nahi )?hona$/.exec(body);
  if (m) {
    const neg = Boolean(m[1]) !== Boolean(m[3]);
    const fails = m[2] === 'fail';
    return `it should ${neg ? 'not ' : ''}${fails ? 'fail' : 'succeed'}`;
  }

  // "kuch nahi hona chahiye"
  if (/^kuch (?:bhi )?nahi (?:hona|badalna|change hona|aana)$/.test(body)) return 'nothing should happen';

  // "... likha hona chahiye" -> should say
  m = /^(.*?) (?:par |mein )?(nahi )?likha (?:hua )?(?:hona|aana)$/.exec(body);
  if (m) {
    const parts = /^(.*?) (?:par|mein) (.+)$/.exec(m[1].trim());
    if (parts) return `${cleanSubject(parts[1])} should ${m[2] ? 'not ' : ''}say ${parts[2].trim()}`;
    return `it should ${m[2] ? 'not ' : ''}say ${m[1].trim()}`;
  }

  // "api 200 return karna chahiye"
  m = /^(.*?) (nahi )?(return|respond|call|fire|trigger) karna$/.exec(body);
  if (m) {
    const [subj, comp] = splitComplement(cleanSubject(m[1]), names);
    if (m[3] === 'return' || m[3] === 'respond') return `${subj} should ${m[2] ? 'not ' : ''}return ${comp}`.trim();
    return `${cleanSubject(m[1])} should ${m[2] ? 'not ' : ''}be called`;
  }
  // "kaam karna chahiye" -> should work
  m = /^(.*?) (nahi )?(?:kaam karna|chalna|chal jana)$/.exec(body);
  if (m) return `${cleanSubject(m[1])} should ${m[2] ? 'not ' : ''}work`;

  // "<page> par jana/hona chahiye" -> I should be on <page>
  m = /^(.*?) (?:par|pe) (nahi )?(?:jana|pahunchna|pahuchna|aana|hona|rehna|land hona|redirect hona|navigate hona)$/.exec(body);
  if (m && /\b(?:page|screen|home|homepage|checkout|cart|login|signin|dashboard|profile|orders?|settings|tab)\b/.test(m[1])) {
    return `i should ${m[2] ? 'not ' : ''}be on ${cleanSubject(m[1].replace(/^(?:mujhe|mujhko|mujhe ab|hume|humein|hamein|humko|hum|main|mai|user ko|user|ab) /, ''))}`;
  }

  // Increase / decrease / stay the same
  m = /^(.*?) (nahi )?(?:badhna|zyada hona|upar jana)$/.exec(body);
  if (m) return `${cleanSubject(m[1])} should ${m[2] ? 'not ' : ''}increase`;
  m = /^(.*?) (nahi )?(?:ghatna|kam hona|neeche jana)$/.exec(body);
  if (m) return `${cleanSubject(m[1])} should ${m[2] ? 'not ' : ''}decrease`;
  m = /^(.*?) (?:same|wahi|waisa hi|waise hi|jaisa tha waisa|jaisa hai waisa) (?:hi )?(?:rehna|hona)$/.exec(body);
  if (m) return `${cleanSubject(m[1])} should stay the same`;
  m = /^(.*?) (?:nahi badalna|change nahi hona|nahi change hona|update nahi hona)$/.exec(body);
  if (m) return `${cleanSubject(m[1])} should not change`;
  m = /^(.*?) (?:badalna|badal jana)$/.exec(body);
  if (m) return `${cleanSubject(m[1])} should change`;

  // Disappear
  m = /^(.*?) (nahi )?(?:hatna|gayab hona|chala jana|chale jana|chali jana|band hona|band ho)$/.exec(body);
  if (m) {
    const subj = cleanSubject(m[1]);
    if (/\b(?:button|btn|field|input|checkbox|toggle|switch|link)\b/.test(subj) && /band/.test(body)) {
      return `${subj} should ${m[2] ? 'not ' : ''}be disabled`;
    }
    return `${subj} should ${m[2] ? 'not ' : ''}disappear`;
  }

  // English verb + hona: "disable hona chahiye", "reload nahi hona chahiye"
  m = new RegExp(`^(.*?) (nahi )?(${Object.keys(VERB_HONA).join('|')}) (nahi )?hona$`).exec(body);
  if (m && m[1].trim()) {
    const neg = Boolean(m[2]) !== Boolean(m[4]);
    let subj = m[1].trim();
    let negFromKoi = false;
    const koi = /^koi (?:bhi )?(.+)$/.exec(subj);
    if (koi) { subj = koi[1]; negFromKoi = true; }
    return `${cleanSubject(subj)} should ${neg || negFromKoi ? 'not ' : ''}${VERB_HONA[m[3]]}`;
  }

  // Appear / be visible / get
  m = /^(.*?) ?(nahi )?(dikhna|aana|khulna|milna|show hona)$/.exec(body);
  if (m && m[1].trim()) {
    let neg = Boolean(m[2]);
    let subj = m[1].trim();
    const koi = /^(.*?)\b ?koi (?:bhi )?(.+)$/.exec(subj);
    if (koi) { subj = `${koi[1]} ${koi[2]}`.trim(); if (neg) neg = true; }
    const where = /^(.*?) (?:mein|par) (.+)$/.exec(subj);
    if (where) {
      const inner = where[2].trim();
      const outer = cleanSubject(where[1]);
      if (/^\d+ /.test(inner)) return `there should ${neg ? 'not ' : ''}be ${inner} in ${outer}`;
      if (/console/.test(outer)) return `there should ${neg ? 'be no' : 'be'} ${cleanSubject(inner)} in ${outer}`;
      return `${cleanSubject(inner)} in ${outer} should ${neg ? 'not ' : ''}appear`;
    }
    if (m[3] === 'milna') return `i should ${neg ? 'not ' : ''}get ${cleanSubject(subj)}`;
    if (/^\d+ /.test(subj)) return `there should ${neg ? 'not ' : ''}be ${cleanSubject(subj)}`;
    return `${cleanSubject(subj)} should ${neg ? 'not ' : ''}appear`;
  }

  // Generic "... hona chahiye"
  m = /^(.*?) ?(nahi )?hona$/.exec(body);
  if (m && m[1].trim()) {
    let neg = Boolean(m[2]);
    let inner = m[1].trim();
    if (/ nahi$/.test(inner)) { neg = !neg; inner = inner.replace(/ nahi$/, ''); }
    const where = /^(.*?) (?:mein|par) (.+)$/.exec(inner);
    if (where) {
      let thing = where[2].trim();
      const outer = cleanSubject(where[1]);
      const koi = /^koi (?:bhi )?(.+)$/.exec(thing);
      if (koi) { thing = koi[1]; return `there should be no ${cleanSubject(thing)} in ${outer}`; }
      const [s2, comp] = splitComplement(thing, names);
      if (comp && !/^\d/.test(thing)) return `${cleanSubject(s2)} in ${outer} should ${neg ? 'not ' : ''}be ${comp}`;
      return `there should ${neg ? 'not ' : ''}be ${cleanSubject(thing)} in ${outer}`;
    }
    const koi = /^koi (?:bhi )?(.+)$/.exec(inner);
    if (koi) return `there should be no ${cleanSubject(koi[1])}`;
    const [subj, comp] = splitComplement(cleanSubject(inner), names);
    if (comp) return `${subj} should ${neg ? 'not ' : ''}be ${comp}`;
    if (/^\d+ /.test(subj)) return `there should ${neg ? 'not ' : ''}be ${subj}`;
    return `there should ${neg ? 'not ' : ''}be ${subj}`;
  }

  // Unknown verb before "chahiye": keep the words, let the English parser try.
  return `${cleanSubject(body)} should`;
}

/**
 * Rewrite a (pre-processed, lower-case) Hinglish utterance into English.
 * `names`: words that were written with a capital letter in mid-sentence, which are never numbers.
 */
export function hinglishToEnglish(input, names) {
  const out = [];
  for (const part of input.split(/\s*(?:,|\blekin\b|\bmagar\b|\bpar(?:antu)?\b(?= (?:koi|yeh|ye|woh|wo) ))\s*/)) {
    if (!part) continue;
    // "A hona chahiye aur B hona chahiye" is two clauses; "name aur email khali hone chahiye" is one.
    const segs = part.split(/\s+aur\s+/);
    if (segs.length > 1 && segs.every((x) => /chah/.test(x))) segs.forEach((x) => out.push(convertClause(x, names)));
    else out.push(convertClause(part, names));
  }
  return out.filter(Boolean).join(', ');
}
