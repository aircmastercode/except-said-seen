// Text utilities shared by the parser, the resolver and the evaluator.
// Everything here is pure and dependency-free so it runs in Node and in a browser.

/** Collapse whitespace, strip diacritics, lowercase. */
export function norm(s) {
  return String(s ?? '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[\u2018\u2019\u201B]/g, "'")
    .replace(/[\u201C\u201D\u201F]/g, '"')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

/** Collapse whitespace only (keeps case). */
export function squash(s) {
  return String(s ?? '').replace(/\s+/g, ' ').trim();
}

export function truncate(s, max = 120) {
  const str = squash(s);
  return str.length > max ? str.slice(0, max - 1).trimEnd() + '…' : str;
}

export function escapeRegExp(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Split an identifier or phrase into lowercase word tokens.
 * "cartCount" -> ["cart","count"], "add-to-cart_btn2" -> ["add","to","cart","btn","2"]
 */
export function tokenize(s) {
  return String(s ?? '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .replace(/([a-zA-Z])(\d)/g, '$1 $2')
    .replace(/(\d)([a-zA-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

const IRREGULAR = {
  __proto__: null,
  children: 'child', people: 'person', men: 'man', women: 'woman', feet: 'foot',
  indices: 'index', criteria: 'criterion', data: 'data', media: 'media', status: 'status',
  address: 'address', success: 'success', progress: 'progress', access: 'access',
  business: 'business', class: 'class', pass: 'pass', less: 'less', express: 'express',
  news: 'news', series: 'series', species: 'species', this: 'this', is: 'is', was: 'was',
  has: 'has', plus: 'plus', minus: 'minus', bus: 'bus', canvas: 'canvas', focus: 'focus',
  bonus: 'bonus', lens: 'lens', gps: 'gps', css: 'css', js: 'js', sms: 'sms', its: 'its',
  yes: 'yes', always: 'always', details: 'detail', analysis: 'analysis', basis: 'basis'
};

/** Light stemmer: enough to make "items"/"item", "added"/"add", "loading"/"load" meet. */
export function stem(word) {
  const w = String(word).toLowerCase();
  if (w.length <= 3) return w;
  if (Object.prototype.hasOwnProperty.call(IRREGULAR, w)) return IRREGULAR[w];
  if (/ies$/.test(w) && w.length > 4) return w.slice(0, -3) + 'y';
  if (/(sses|shes|ches|xes|zes)$/.test(w)) return w.slice(0, -2);
  if (/ss$/.test(w) || /us$/.test(w) || /is$/.test(w)) return w;
  if (/s$/.test(w)) return w.slice(0, -1);
  if (/ing$/.test(w) && w.length > 5) return undouble(w.slice(0, -3));
  if (/ied$/.test(w) && w.length > 4) return w.slice(0, -3) + 'y';
  if (/ed$/.test(w) && w.length > 4) return undouble(w.slice(0, -2));
  return w;
}

// "stopp" -> "stop", "runn" -> "run"; but "add", "fill", "pass" keep their double letter.
function undouble(base) {
  if (base.length >= 4 && /(.)\1$/.test(base) && !/(ll|ss|zz)$/.test(base)) return base.slice(0, -1);
  return base;
}

/** Damerau-Levenshtein distance (optimal string alignment) with an early-exit bound. */
export function editDistance(a, b, max = Infinity) {
  if (a === b) return 0;
  const al = a.length;
  const bl = b.length;
  if (Math.abs(al - bl) > max) return max + 1;
  if (!al) return bl;
  if (!bl) return al;
  let prev2 = null;
  let prev = new Array(bl + 1);
  let cur = new Array(bl + 1);
  for (let j = 0; j <= bl; j++) prev[j] = j;
  for (let i = 1; i <= al; i++) {
    cur[0] = i;
    let rowMin = cur[0];
    for (let j = 1; j <= bl; j++) {
      const cost = a.charCodeAt(i - 1) === b.charCodeAt(j - 1) ? 0 : 1;
      let v = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
      if (prev2 && i > 1 && j > 1 &&
          a.charCodeAt(i - 1) === b.charCodeAt(j - 2) &&
          a.charCodeAt(i - 2) === b.charCodeAt(j - 1)) {
        v = Math.min(v, prev2[j - 2] + 1);
      }
      cur[j] = v;
      if (v < rowMin) rowMin = v;
    }
    if (rowMin > max) return max + 1;
    prev2 = prev;
    prev = cur;
    cur = new Array(bl + 1);
  }
  return prev[bl];
}

/**
 * A small phonetic key tuned for speech-to-text confusions rather than surnames:
 * voiced/unvoiced pairs collapse (d/t, b/p, g/k, v/f, z/s), vowels after the
 * first letter are dropped, doubled letters collapse.
 * "cart" and "card" share a key; so do "pay" and "bay", "check" and "cheque".
 */
export function phoneticKey(word) {
  let w = String(word).toLowerCase().replace(/[^a-z]/g, '');
  if (!w) return '';
  w = w
    .replace(/^kn/, 'n').replace(/^wr/, 'r').replace(/^ps/, 's').replace(/^x/, 's')
    .replace(/ph/g, 'f').replace(/gh/g, '').replace(/ck/g, 'k').replace(/qu/g, 'k')
    .replace(/sch/g, 'sk').replace(/tch/g, 'ch').replace(/dg/g, 'j')
    .replace(/c(?=[eiy])/g, 's').replace(/c/g, 'k').replace(/q/g, 'k')
    .replace(/x/g, 'ks').replace(/z/g, 's').replace(/v/g, 'f')
    .replace(/d/g, 't').replace(/b/g, 'p').replace(/g/g, 'k').replace(/j/g, 'k')
    .replace(/w/g, '').replace(/h/g, '').replace(/y/g, '');
  const first = w[0] || '';
  const rest = w.slice(1).replace(/[aeiou]/g, '');
  return (first + rest).replace(/(.)\1+/g, '$1');
}

/**
 * Similarity between a spoken word and a word found in the app, in [0, 1].
 * 1 = same word or same stem; lower tiers cover typos and mis-hearings.
 */
// The same pairs of words are compared again and again (every element against every spoken
// word, on every update), so results are remembered.
const SIMILARITY = new Map();

export function wordSimilarity(a, b) {
  if (!a || !b) return 0;
  if (a === b) return 1;
  const key = a < b ? a + '\n' + b : b + '\n' + a;
  let known = SIMILARITY.get(key);
  if (known === undefined) {
    known = computeSimilarity(a, b);
    if (SIMILARITY.size > 50000) SIMILARITY.clear();
    SIMILARITY.set(key, known);
  }
  return known;
}

function computeSimilarity(a, b) {
  const sa = stem(a);
  const sb = stem(b);
  if (sa === sb) return 0.96;
  // Numbers must match exactly: "2" is never "3".
  if (/^\d+$/.test(a) || /^\d+$/.test(b)) return 0;
  const minLen = Math.min(sa.length, sb.length);
  if (minLen >= 4) {
    // Prefix forms: "auth" / "authentication", "config" / "configuration".
    if ((sa.startsWith(sb) || sb.startsWith(sa)) && minLen >= 4 && minLen / Math.max(sa.length, sb.length) >= 0.5) {
      return 0.82;
    }
    const budget = minLen >= 7 ? 2 : 1;
    const d = editDistance(sa, sb, budget);
    if (d <= budget) return d === 1 ? 0.78 : 0.68;
  }
  if (minLen >= 4) {
    // Homophone-ish pairs the edit distance misses. The key must carry at least three
    // consonant sounds, otherwise unrelated words such as "total" and "title" collide.
    const pa = phoneticKey(sa);
    const pb = phoneticKey(sb);
    if (pa.length >= 3 && pa === pb && Math.abs(sa.length - sb.length) <= 2 && editDistance(sa, sb, 3) <= 3) return 0.7;
  }
  return 0;
}

// ---------------------------------------------------------------------------
// Numbers
// ---------------------------------------------------------------------------

const UNITS = {
  __proto__: null,
  zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9,
  ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16,
  seventeen: 17, eighteen: 18, nineteen: 19
};
const TENS = {
  __proto__: null,
  twenty: 20, thirty: 30, forty: 40, fourty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90
};
const SCALES = { __proto__: null, hundred: 100, thousand: 1e3, lakh: 1e5, lac: 1e5, lakhs: 1e5, million: 1e6, crore: 1e7, crores: 1e7, billion: 1e9 };

const isNumberWord = (w) => w in UNITS || w in TENS || w in SCALES;

// "one" is often a pronoun ("this one", "the first one"); those must stay words.
const ONE_AS_PRONOUN_BEFORE = new Set([
  'this', 'that', 'the', 'which', 'each', 'every', 'any', 'another', 'other', 'same', 'new', 'old',
  'first', 'second', 'third', 'last', 'next', 'previous', 'right', 'wrong', 'correct', 'only', 'no'
]);

/**
 * Replace spelled-out numbers with digits.
 * "twenty five" -> "25", "one thousand four hundred and ninety nine" -> "1499",
 * "two point five" -> "2.5", "a hundred" -> "100". Leaves ordinals and pronoun "one" alone.
 */
export function wordsToNumbers(text) {
  const words = String(text).split(/(\s+)/); // keep separators so spacing survives
  const out = [];
  let i = 0;
  const peekWord = (from) => {
    let j = from;
    while (j < words.length && /^\s+$/.test(words[j])) j++;
    return j < words.length ? { idx: j, raw: words[j], w: words[j].toLowerCase().replace(/[.,;:!?]+$/, '') } : null;
  };

  while (i < words.length) {
    const raw = words[i];
    if (/^\s+$/.test(raw) || raw === '') { out.push(raw); i++; continue; }
    const trailing = (raw.match(/[.,;:!?]+$/) || [''])[0];
    const w = raw.toLowerCase().slice(0, raw.length - trailing.length);

    const prevWord = (() => {
      for (let k = out.length - 1; k >= 0; k--) {
        if (!/^\s*$/.test(out[k])) return out[k].toLowerCase().replace(/[.,;:!?]+$/, '');
      }
      return '';
    })();

    let startsNumber = isNumberWord(w) && !(w in SCALES);
    // "a hundred", "a thousand"
    if (!startsNumber && (w === 'a' || w === 'an') && !trailing) {
      const nx = peekWord(i + 1);
      if (nx && nx.w in SCALES) startsNumber = true;
    }
    if (w === 'one' && ONE_AS_PRONOUN_BEFORE.has(prevWord)) startsNumber = false;
    if (w === 'one' && !trailing) {
      const nx = peekWord(i + 1);
      if (nx && (nx.w === 'more' || nx.w === 'another')) startsNumber = false;
      // "one of the items" is a pronoun; "page one of three" is a number.
      if (nx && nx.w === 'of') {
        const after = peekWord(nx.idx + 1);
        if (!(after && (isNumberWord(after.w) || /^\d/.test(after.w)))) startsNumber = false;
      }
    }
    if (!startsNumber) { out.push(raw); i++; continue; }

    // Consume a run of number words.
    let total = 0;
    let current = 0;
    let consumedEnd = i;
    let lastTrailing = '';
    let j = i;
    let sawAny = false;
    let prevKind = '';
    while (j < words.length) {
      const tok = words[j];
      if (/^\s+$/.test(tok)) { j++; continue; }
      const tr = (tok.match(/[.,;:!?]+$/) || [''])[0];
      const tw = tok.toLowerCase().slice(0, tok.length - tr.length);
      let ok = true;
      if ((tw === 'a' || tw === 'an') && !sawAny) { current = 1; prevKind = 'unit'; }
      else if (tw in UNITS) {
        // "twenty five" is fine; "five six" is two numbers, not one.
        if (prevKind === 'unit' || (prevKind === 'tens' && UNITS[tw] >= 10)) ok = false;
        else { current += UNITS[tw]; prevKind = 'unit'; }
      } else if (tw in TENS) {
        if (prevKind === 'unit' || prevKind === 'tens') ok = false;
        else { current += TENS[tw]; prevKind = 'tens'; }
      } else if (tw === 'hundred' && sawAny) { current = (current || 1) * 100; prevKind = 'scale'; }
      else if (tw in SCALES && sawAny) { total += (current || 1) * SCALES[tw]; current = 0; prevKind = 'scale'; }
      else if (tw === 'and' && sawAny && !tr) {
        const nx = peekWord(j + 1);
        if (nx && (nx.w in UNITS || nx.w in TENS) && prevKind === 'scale') { j++; continue; }
        ok = false;
      } else ok = false;
      if (!ok) break;
      sawAny = true;
      consumedEnd = j;
      lastTrailing = tr;
      j++;
      if (tr) break; // punctuation ends the number
    }
    let value = total + current;
    let text2 = String(value);

    // Decimal part: "two point five", "three point one four"
    if (!lastTrailing) {
      const pt = peekWord(consumedEnd + 1);
      if (pt && pt.w === 'point' && !/[.,;:!?]$/.test(pt.raw)) {
        let k = pt.idx + 1;
        let digits = '';
        let endIdx = -1;
        let tr2 = '';
        while (k < words.length) {
          const tok = words[k];
          if (/^\s+$/.test(tok)) { k++; continue; }
          const tr = (tok.match(/[.,;:!?]+$/) || [''])[0];
          const tw = tok.toLowerCase().slice(0, tok.length - tr.length);
          if (tw in UNITS && UNITS[tw] < 10) { digits += UNITS[tw]; endIdx = k; tr2 = tr; k++; if (tr) break; }
          else if (/^\d+$/.test(tw)) { digits += tw; endIdx = k; tr2 = tr; k++; if (tr) break; }
          else break;
        }
        if (digits) { text2 = `${value}.${digits}`; consumedEnd = endIdx; lastTrailing = tr2; }
      }
    }
    out.push(text2 + lastTrailing);
    i = consumedEnd + 1;
  }
  return out.join('');
}

const CURRENCY = [
  { unit: 'INR', rx: /₹|\brs\.?(?=\s|\d|$)|\binr\b|\brupees?\b|\brupaye\b|\brupay\b|\brupaiya\b/i },
  { unit: 'USD', rx: /\$|\busd\b|\bdollars?\b|\bbucks?\b/i },
  { unit: 'EUR', rx: /€|\beur\b|\beuros?\b/i },
  { unit: 'GBP', rx: /£|\bgbp\b|\bpounds?\b/i }
];

/** Which currency (if any) a piece of text mentions. */
export function currencyOf(text) {
  for (const c of CURRENCY) if (c.rx.test(text)) return c.unit;
  return null;
}

/**
 * Find every number in a piece of UI text.
 * Understands "1,499.50", Indian grouping "1,49,999", "₹ 2,998", "-12", "45%", "(3)".
 * Returns [{ value, raw, index, percent }].
 */
export function extractNumbers(text) {
  const s = String(text ?? '');
  const out = [];
  const rx = /(?<![\w.])([-−–]?)\s?((?:\d{1,3}(?:,\d{2,3})+|\d+)(?:\.\d+)?|\.\d+)\s?(%?)/g;
  let m;
  while ((m = rx.exec(s))) {
    const digits = m[2].replace(/,/g, '');
    let value = Number(digits);
    if (!Number.isFinite(value)) continue;
    // A leading dash is a minus sign only when it is not joining two words/numbers ("3-5", "v2-1").
    const before = s.slice(Math.max(0, m.index - 1), m.index);
    const negative = Boolean(m[1]) && !/[\w)]/.test(before);
    if (negative) value = -value;
    out.push({ value, raw: m[0].trim(), index: m.index, percent: m[3] === '%' });
  }
  return out;
}

/** The single number a short piece of text is "about", or null when there is none or several. */
export function soleNumber(text) {
  const nums = extractNumbers(text);
  if (!nums.length) return null;
  if (nums.length === 1) return nums[0].value;
  // "2 of 5" / "1–10 of 37" are not single values.
  return null;
}

export function formatNumber(n) {
  if (typeof n !== 'number' || !Number.isFinite(n)) return String(n);
  if (Number.isInteger(n)) return String(n);
  return String(Math.round(n * 100) / 100);
}

export function numbersEqual(a, b, tolerance = 1e-9) {
  return Math.abs(a - b) <= tolerance * Math.max(1, Math.abs(a), Math.abs(b));
}

/** Quote a value for display in a sentence. */
export function quote(s) {
  return `"${truncate(s, 90)}"`;
}

/** Oxford-style join: ["a","b","c"] -> "a, b and c". */
export function joinList(items, word = 'and') {
  const list = items.filter(Boolean);
  if (list.length <= 1) return list.join('');
  if (list.length === 2) return `${list[0]} ${word} ${list[1]}`;
  return `${list.slice(0, -1).join(', ')} ${word} ${list[list.length - 1]}`;
}

export function capitalize(s) {
  const str = String(s ?? '');
  return str ? str[0].toUpperCase() + str.slice(1) : str;
}

/** "+0.4s", "+12s", "+1m 05s" relative to a trigger time. */
export function relTime(ms) {
  const sign = ms < 0 ? '-' : '+';
  const abs = Math.abs(ms);
  if (abs < 10000) return `${sign}${(abs / 1000).toFixed(1)}s`;
  if (abs < 60000) return `${sign}${Math.round(abs / 1000)}s`;
  const m = Math.floor(abs / 60000);
  const s = Math.round((abs % 60000) / 1000);
  return `${sign}${m}m ${String(s).padStart(2, '0')}s`;
}
