// Turns what someone said into structured, checkable expectations.
//
//   "I expect the cart count to be two"   -> { kind: 'text',   target: cart count, op: 'eq', value: 2 }
//   "Pay should stay disabled"            -> { kind: 'state',  target: pay,        op: 'disabled' }
//   "I expect an error, not success"      -> [{ kind: 'exists', kindOf: 'error', op: 'present' },
//                                             { kind: 'exists', kindOf: 'success', op: 'absent' }]
//
// The parser is deterministic: no model, no network, no key. Anything it cannot
// turn into a check becomes a `note`, which is kept in the report but never judged.

import { squash, tokenize, stem, wordsToNumbers, truncate } from './text.js';
import {
  lookupState, STATE_OPPOSITE, STATE_WORDS, splitKind, KIND_NOUN, TYPE_NOUNS, COMPOUNDS, ACTION_VERBS, WIRE_VERBS,
  PARTICIPLES, THIRD_PERSON, VISUAL_WORDS, VAGUE_WORDS, TARGET_STOPWORDS, HINGLISH_MARKERS
} from './lexicon.js';
import { hinglishToEnglish } from './hinglish.js';

// What this utterance is about, set for the length of one parseUtterance() call:
//   wire      a service is part of the recording (its requests, the calls it makes)
//   wireOnly  there is no page at all
//   peers     names of services it talks to ("slack", "stripe"), so "it should call Slack" is a request
let HEARD = { wire: false, wireOnly: false, peers: new Set() };
const mentionsPeer = (text) => tokenize(text).some((w) => HEARD.peers.has(w));

// ---------------------------------------------------------------------------
// Pre-processing
// ---------------------------------------------------------------------------

const CONTRACTIONS = [
  [/\bshouldn'?t\b/g, 'should not'], [/\bdoesn'?t\b/g, 'does not'], [/\bdon'?t\b/g, 'do not'],
  [/\bdidn'?t\b/g, 'did not'], [/\bisn'?t\b/g, 'is not'], [/\baren'?t\b/g, 'are not'],
  [/\bwasn'?t\b/g, 'was not'], [/\bweren'?t\b/g, 'were not'], [/\bwon'?t\b/g, 'will not'],
  [/\bwouldn'?t\b/g, 'would not'], [/\bcan'?t\b/g, 'can not'], [/\bcannot\b/g, 'can not'],
  [/\bcouldn'?t\b/g, 'could not'], [/\bmustn'?t\b/g, 'must not'], [/\bhasn'?t\b/g, 'has not'],
  [/\bhaven'?t\b/g, 'have not'], [/\bit's\b/g, 'it is'], [/\bthat's\b/g, 'that is'],
  [/\bthere's\b/g, 'there is'], [/\bi'm\b/g, 'i am'], [/\bi'd\b/g, 'i would'], [/\bwhat's\b/g, 'what is'],
  [/\bshould've\b/g, 'should have'], [/\bi've\b/g, 'i have'], [/\bwe're\b/g, 'we are'],
  [/\bthey're\b/g, 'they are'], [/\bit'll\b/g, 'it will'], [/\bi'll\b/g, 'i will'], [/\blet's\b/g, 'let us']
];

const FILLERS = /\b(?:um+|uh+|erm+|hmm+|you know|i mean|basically|actually|literally|honestly|obviously|of course|kind of|sort of|i think|i guess|i believe|i suppose|probably|maybe|perhaps|please|ideally|technically|logically|normally|usually|typically|really|simply|definitely|certainly|surely|clearly)\b,?/g;

// Stands for "'s" while a sentence is being taken apart, so that "chitra's status" can become
// "the status of chitra" once the subject is known. A private-use character: nothing a person
// says or types contains it, and no word pattern matches it.
const POSS = '\uE000';
const unmark = (v) => (typeof v === 'string' && v.includes(POSS) ? v.split(` ${POSS}`).join("'s").split(POSS).join("'s") : v);
function unmarkAll(o, seen = new Set()) {
  if (!o || typeof o !== 'object' || seen.has(o)) return o;
  seen.add(o);
  for (const k of Object.keys(o)) {
    if (typeof o[k] === 'string') o[k] = unmark(o[k]);
    else if (Array.isArray(o[k])) o[k] = o[k].filter((x) => x !== POSS).map((x) => (typeof x === 'string' ? unmark(x) : unmarkAll(x, seen)));
    else unmarkAll(o[k], seen);
  }
  return o;
}

const UNIT = '(?:rupees?|rs|inr|dollars?|usd|bucks?|euros?|pounds?|percent|percentage|paise|paisa|cents?|px|pixels?|ms|milliseconds?|seconds?|secs?|minutes?|mins?|hours?|days?)';
const NUM = '-?\\d+(?:\\.\\d+)?';
// Words that only say "this is a number of something": "1 quantity", "3 in number".
const MEASURE = '(?:quantit\\w*|qty|counts?|numbers?|nos|pcs|pieces?|units?|in number|in total)';

/** Pull quoted strings out so later normalisation cannot damage them. */
function protectQuotes(raw) {
  const quotes = [];
  // Nothing typed may look like the placeholder that stands in for a quotation below.
  let s = raw.replace(/qzq(\d+)qzq/gi, 'qzq $1 qzq').replace(/[\u201C\u201D\u201F]/g, '"').replace(/[\u2018\u2019\u201B]/g, "'");
  s = s.replace(/"([^"]{1,300})"|`([^`]{1,300})`|(?<=^|[\s(,:])'([^']{1,300})'(?=$|[\s),.:;!?])/g, (m, a, b, c) => {
    quotes.push(a ?? b ?? c);
    return ` qzq${quotes.length - 1}qzq `;
  });
  return { s, quotes };
}

function restoreQuotes(s, quotes) {
  return String(s).replace(/qzq(\d+)qzq/g, (m, i) => quotes[Number(i)] ?? m);
}

function preprocess(input) {
  let s = input.toLowerCase();
  for (const [rx, to] of CONTRACTIONS) s = s.replace(rx, to);
  s = s.replace(/[\uE000-\uF8FF]/g, ' ');           // nothing typed may look like the marker below
  s = s.replace(/(\w)'s\b/g, `$1 ${POSS}`);     // possessives: "product's price" keeps its "'s", as a marker, until the target is built
  s = s.replace(/[\u2013\u2014]/g, ', ').replace(/\s-\s/g, ', ');
  s = s.replace(/[!?]+/g, ' ').replace(/[()[\]{}]/g, ' ');
  s = s.replace(/(\d),(?=\d{2,3}(?:\D|$))/g, '$1'); // 1,499 -> 1499 ; 1,49,999 -> 149999
  s = s.replace(/(?:₹|\brs\.?)\s?(\d[\d.]*)/g, '$1 rupees').replace(/\$\s?(\d[\d.]*)/g, '$1 dollars')
    .replace(/€\s?(\d[\d.]*)/g, '$1 euros').replace(/£\s?(\d[\d.]*)/g, '$1 pounds').replace(/(\d)\s?%/g, '$1 percent');
  s = s.replace(/(?<![\d/:])\s*:\s+/g, ' ');       // "expect: cart count 2"
  s = s.replace(FILLERS, ' ');
  s = s.replace(/\b(should|must|will|would|to|is|are|was|were|it|i|we|only|and) just\b/g, '$1').replace(/\bjust (?=(?:be|show|say|display|have|stay|see|get|go|appear|not|a|an|the|one|\d)\b)/g, '');
  // "like" as a verbal tic: "it should like be 2", "the count is like 2"
  s = s.replace(/,\s*like\s*,/g, ' ').replace(/\b(should|must|will|would|to|is|was|are|be|not) like (?=(?:be|say|show|display|have|stay|appear|go|not|\d)\b)/g, '$1 ');
  for (const [rx, to] of COMPOUNDS) s = s.replace(rx, to);
  return s.replace(/\s+,/g, ',').replace(/\s+/g, ' ').trim();
}

/** After number words become digits: fold "268 rupees 20 paise" into one amount. */
function foldAmounts(s) {
  return s
    .replace(new RegExp(`(${NUM}) rupees?(?: and)? (\\d{1,2}) pais[ea]`, 'g'), (m, a, b) => `${Number(a) + Number(b) / 100} rupees`)
    .replace(new RegExp(`(${NUM}) dollars?(?: and)? (\\d{1,2}) cents?`, 'g'), (m, a, b) => `${Number(a) + Number(b) / 100} dollars`);
}

function splitSentences(s) {
  return s
    .split(/(?<=[a-z0-9"')])\.\s+(?=[a-z"'])|;|\n+/)
    .map((x) => x.replace(/[.\s]+$/, '').replace(/(?:[, ]+(?:and|but|or|so|then|also|plus|because))+$/, '').trim())
    .filter((x) => x && !/^(?:(?:hey|hi|ok|okay|so|and|well|here|now|yes)[, ]+)*(?:i|we|it|this|that|he|she|they|you) (?:am|is|are|was|were|will|have|has)$/.test(x));
}

// ---------------------------------------------------------------------------
// Modals, lead-ins, canonical "X should Y" form
// ---------------------------------------------------------------------------

const MODAL_RX = /\b(?:should|must|shall|gotta|will|would|(?:is|are|was|were|am) (?:supposed|meant|expected|going|required|intended|designed) to|(?:has|have|had|needs|need|needed|ought|got) to)\b/;

const hasModal = (s) => MODAL_RX.test(s);

// A sentence states an expectation when it says so: "should", "must", "expect", "I want", "make sure".
const STATES_EXPECTATION = /\b(?:should|must|shall|ought to|gotta|(?:is|are|was|were|am) (?:supposed|meant|expected|required|intended|designed) to|(?:has|have|needs|need|needed|got) to|expect\w*|make sure|ensure|verify|assert|(?:i|we) (?:\w+ ){0,2}?(?:want|wanted|need|needed|would like|hope|hoped|wish|wished))\b/;
// An opinion about what is on screen: "these are the numbers which are correct", "this looks fine".
const JUDGEMENT = /\b(?:which|that) (?:is|are) (?:all |also |quite |totally )?(?:correct|right|fine|good|wrong|incorrect|okay|ok|perfect)\b|^(?:(?:so|okay|ok|yes|and|here)[, ]+)*(?:this|that|it|these|those|they|everything|all of (?:this|it|them)) (?:is|are|looks?|seems?) (?:all |also |quite |totally |absolutely )?(?:correct|right|fine|good|wrong|incorrect|okay|ok|perfect|great|nice|bad|broken)$/;
// Talking about what one is doing or has just seen: "I am clicking ...", "checking if ...", "so that is good".
const NARRATION = /\b(?:i|we) (?:am|was|were|have|had|will|did|just) (?:\w+ ){0,2}?(?:\w+ing|clicked|pressed|added|opened|tried|checked|gone|done|click|press|add|open|try|check|go)\b|\b(?:i|we) (?:clicked|pressed|added|opened|tried|checked|went)\b|\bchecking (?:if|whether)\b|\b(?:so|and) (?:that|this|it) is (?:good|fine|okay|ok|correct|right|working|great)\b/;

const LEADINS = [
  /^(?:and|so|then|also|ok|okay|alright|yes|yeah|yep|hey|um+|uh+|hmm+|finally|firstly|secondly|lastly|after that|after this|at this point|by now|right now|and then|and now|and also|at this stage|in this case|this time|once again|well(?! (?:done|being|known)\b)|now(?! (?:\w+ing|available|live|open|or never)\b))\b[, ]*/,
  // "Next, the total ...", "first the cart ...": an opener. "Next button", "first name", "see more": a name.
  /^(?:see|look|here|next|again|right|first|plus)(?:,\s*|\s+(?=(?:the|a|an|i|we|it|this|that|there|my|our|its|so|and|now|then|when|if|after|once|all|both|every|each|no|nothing|everything|expect|make sure|ensure|verify|check)\b))/,
  /^(?:i|we|you) (?:would |do |did |still |also |now |always |fully |totally )*(?:expect|expected|expects|am expecting|are expecting|was expecting|were expecting|assume|assumed|was assuming|believe|believed|thought|was thinking|suppose|supposed|hope|hoped|was hoping|anticipate|anticipated|want|wanted|need|needed|would like|wish|wished)\b(?: that| to see that)?[, ]*/,
  /^(?:expect|expected|expecting|expectation|the expectation|my expectation|expected behaviou?r|expected result)\b(?: is| was| here is)?(?: that)?[,: ]*/,
  /^(?:make sure|ensure|verify|check|assert|confirm|validate)\b(?: that| if| whether)?[,: ]*/,
  /^(?:it is|it was) (?:expected|supposed|assumed) that[, ]*/,
  /^(?:in my opinion|to me|for me|by default|as a user|as per (?:the )?(?:spec|design|requirements?))\b[, ]*/
];

// "I don't expect to see an error", "I wasn't expecting the total to change"
const NEG_LEADIN = /^(?:i|we|you) (?:do|did|would|am|are|was|were) not (?:really |actually |ever )?(?:expect|expecting|want|wanting|anticipate|anticipating|hope|hoping|wish|wishing)\b(?: that)?[, ]*/;

function stripLeadIns(input) {
  let s = input.trim();
  let stripped = false;
  let negated = false;
  for (let guard = 0; guard < 8; guard++) {
    let changed = false;
    for (const rx of LEADINS) {
      const next = s.replace(rx, '');
      if (next !== s && next.trim()) { s = next.trim(); changed = true; stripped = true; }
    }
    if (!negated) {
      const next = s.replace(NEG_LEADIN, '');
      if (next !== s && next.trim()) { s = next.trim(); changed = true; stripped = true; negated = true; }
    }
    if (!changed) break;
  }
  if (negated) s = unexpected(s);
  return { s, stripped };
}

/** What is left of "I don't expect ...", turned into "<subject> should not <predicate>". */
function unexpected(rest) {
  if (/^to (?:see|get|have|find|notice|be|land|stay|remain|end up|go|navigate|receive)\b/.test(rest)) return `i should not ${rest.slice(3)}`;
  const inf = INF_RX.exec(rest);
  if (inf && !/^(?:i|we|you)$/.test(inf[1].trim())) return `${inf[1].trim()} should ${inf[2] ? '' : 'not '}${inf[3]}${inf[4]}`.replace(/\s+/g, ' ').trim();
  const { s } = canonicalize(rest);
  if (/(?:^| )should /.test(s + ' ')) return s.replace(/(^| )should (not )?/, (m, lead, no) => `${lead}should ${no ? '' : 'not '}`);
  return `i should not see ${rest}`;
}

const INF_VERBS = ['be', 'show', 'say', 'display', 'read', 'have', 'contain', 'include', 'stay', 'remain', 'appear',
  'disappear', 'open', 'close', 'go', 'navigate', 'redirect', 'increase', 'decrease', 'change', 'update', 'equal',
  'become', 'get', 'fail', 'succeed', 'return', 'work', 'load', 'render', 'exist', 'popup', 'pop', 'come', 'match',
  'start', 'end', 'take', 'bring', 'send', 'lead', 'list', 'mention', 'state', 'tell', 'print', 'drop', 'reduce',
  'refresh', 'vanish', 'dismiss', 'clear', 'land', 'move', 'call', 'fire', 'respond', 'throw', 'log', 'hide',
  'collapse', 'expand', 'grow', 'rise', 'fall', 'give', 'keep', 'turn', 'look', 'see', 'find', 'notice', 'receive',
  'reflect', 'total', 'add', 'error', 'pass', 'persist', 'trigger', 'shrink', 'recalculate', 'reload', 'leave'];
const INF_RX = new RegExp(`^(.+?) to (not )?(${INF_VERBS.join('|')})\\b(.*)$`);

/** "paying" -> "pay", "submitting" -> "submit", "placing" -> "place" */
function fromGerund(word) {
  const base = word.replace(/ing$/, '');
  for (const v of ACTION_VERBS) {
    if (v === base || v === base + 'e' || (base.length > 2 && base.slice(0, -1) === v && base.at(-1) === base.at(-2))) return v;
  }
  return base;
}

/** Rewrite the many ways of stating an expectation into "<subject> should <predicate>". */
function canonicalize(input) {
  let s = input.trim();
  let mood = 'modal';

  s = s.replace(/\b(?:is|are|was|were|am) not (?:supposed|meant|expected|going|required|intended|designed|allowed) to\b/, 'should not');
  const m = MODAL_RX.exec(s);
  if (m) s = (s.slice(0, m.index) + 'should' + s.slice(m.index + m[0].length)).replace(/\s+/g, ' ');

  // "should have shown" -> "should show"; "should have been" -> "should be"
  s = s.replace(/\bshould (not )?have been\b/, 'should $1be');
  s = s.replace(/\bshould (not )?have (\w+)\b/, (all, neg, w) => (PARTICIPLES[w] ? `should ${neg || ''}${PARTICIPLES[w]}` : all));

  // "I can / can't click X"
  s = s.replace(/^(i|we|you|user|the user|users) can not\b/, '$1 should not be able to')
    .replace(/^(i|we|you|user|the user|users) can\b/, '$1 should be able to');

  // "it should not let me pay" / "it should stop me from paying" -> "I should not be able to pay"
  s = s.replace(/^(?:it|this|that|they|the (?:app|page|site|form|system|button|ui)) should (not )?(?:let|allow) (?:me|us|the user|users|you|anyone|people) (?:to )?(.+)$/,
    (all, neg, rest) => `i should ${neg || ''}be able to ${rest}`);
  s = s.replace(/^(?:it|this|that|they|the (?:app|page|site|form|system|button|ui)) should (not )?(?:prevent|stop|block|keep) (?:me|us|the user|users|you|anyone|people) from (\w+ing)\b(.*)$/,
    (all, neg, gerund, rest) => `i should ${neg ? '' : 'not '}be able to ${fromGerund(gerund)}${rest}`);

  // "masala chai should cost 150" / "masala chai costs 150" -> "price of masala chai should be 150"
  const cost = /^(.+?) (?:should (not )?(?:cost|be priced at)|(?:costs|is priced at))\b(.*)$/.exec(s);
  if (cost && cost[3].trim()) {
    const subject = cost[1].replace(ARTICLE, '');
    const priced = /\b(?:price|cost|amount|total|fee|charge|rate|fare)\b/.test(subject) ? subject : `price of ${subject}`;
    const indicative = !/\bshould\b/.test(s);
    s = `${priced} should ${cost[2] || ''}be${cost[3]}`;
    if (indicative) return { s, mood: 'indicative' };
  }

  // "the cart should only 1 quantity", "the list should 3 items": a number where the verb
  // should be. Supply the verb the rest of the sentence implies.
  s = s.replace(/\bshould (not )?(?:only |just |exactly |still |now )*(\d+(?:\.\d+)?)\b(.*)$/, (all, neg, num, rest) => {
    const tail = rest.trim();
    const things = /^[a-z]/.test(tail) && !new RegExp(`^(?:${UNIT}|${MEASURE})\\b`).test(tail);
    return `should ${neg || ''}${things ? 'have' : 'be'} ${num}${rest}`;
  });
  // "should be 1 quantity": a measure word after the number adds nothing.
  s = s.replace(new RegExp(`\\b(should (?:not )?(?:only |just |exactly )?(?:be|show|say|display|read) ${NUM}) ${MEASURE}$`), '$1');

  // "total cart items should be 3", "number of cart items should be 3": a total of things is their count.
  s = s.replace(/^(?:the )?(?:total (?:number of |count of |no of )?|number of |count of )(?!number of |count of |no of )(\S.*?) (?:items|products|things|entries|results|rows) should\b/, '$1 count should');

  if (/\bshould\b/.test(s)) return { s, mood };

  // "to see an error" (what is left of "I expect to see an error")
  if (/^to (?:not )?(?:see|get|have|find|notice|be|land|stay|remain|end up|go|navigate|receive)\b/.test(s)) {
    return { s: 'i should ' + s.slice(3), mood };
  }
  // "the cart count to be 2"
  const inf = INF_RX.exec(s);
  if (inf && !/^(?:i|we|you)$/.test(inf[1].trim())) {
    return { s: `${inf[1].trim()} should ${inf[2] || ''}${inf[3]}${inf[4]}`.replace(/\s+/g, ' ').trim(), mood };
  }

  const tailCopula = /^(.+\S) (?:is|are) (not |no longer )?(visible|shown|displayed|showing|hidden|present|there|gone|missing|on the page|on screen|on the screen)$/.exec(stripTrailing(s));
  if (tailCopula && !/^there$/.test(tailCopula[1])) return { s: `${tailCopula[1]} should ${tailCopula[2] || ''}be ${tailCopula[3]}`, mood: 'indicative' };
  if (SAYS_NONE.test(s)) return { s, mood: 'elliptical' };

  // "an error saying first name is required": the verb belongs to the quoted message, not to the sentence.
  const quotedMessage = splitSaying(s);
  if (quotedMessage && splitKind(quotedMessage.head.replace(ARTICLE, ''))) return { s, mood: 'elliptical' };

  // Indicative statements: "the cart count is 2", "the button says pay", "there are 3 items".
  mood = 'indicative';
  let r = /^there (?:is|are|was|were) (not )?(.*)$/.exec(s);
  if (r) return { s: `there should ${r[1] || ''}be ${r[2]}`, mood };
  r = /^(i|we|you|user|the user) (?:do|did|does|can|could) not (see|get|have|find|notice)\b(.*)$/.exec(s);
  if (r) return { s: `${r[1]} should not ${r[2]}${r[3]}`, mood };
  r = /^(i|we|you|user|the user) (?:am |are |is )?(see|get|have|find|notice|seeing|getting|noticing)\b(.*)$/.exec(s);
  if (r) return { s: `${r[1]} should see${r[3]}`, mood };

  let best = null;
  const consider = (idx, len, replacement) => { if (idx >= 0 && (!best || idx < best.idx)) best = { idx, len, replacement }; };
  let c = /(?<=\S) (?:is|are|was|were|am) (not )?/.exec(s);
  if (c) consider(c.index, c[0].length, ` should ${c[1] || ''}be `);
  c = /(?<=\S) (?:does|do|did) not /.exec(s);
  if (c) consider(c.index, c[0].length, ' should not ');
  c = /(?<=\S) (?:has|have) (not )?/.exec(s);
  if (c) consider(c.index, c[0].length, ` should ${c[1] || ''}have `);
  // A word such as "changes" or "updates" is also a noun: "the save changes button is disabled".
  const thirdRx = new RegExp(`(?<=\\S) (${Object.keys(THIRD_PERSON).join('|')})\\b`, 'g');
  for (let third = thirdRx.exec(s); third; third = thirdRx.exec(s)) {
    const after = s.slice(third.index + third[0].length).trim();
    // "In the logs", "no updates", "the changes": right after a determiner or a preposition it is a noun.
    if (/(?:^|\s)(?:the|a|an|my|our|your|this|that|these|those|no|some|any|all|in|on|of|to|from|with|for|by|at|and|or)$/.test(s.slice(0, third.index))) continue;
    // A copula later in the same clause is the verb, unless this verb introduces what is said
    // ("the page says your cart is empty", "the indicator says page 2 of 3").
    if (!/^(?:shows|says|displays|reads|contains|includes|mentions|states|tells|prints|lists)$/.test(third[1])) {
      // Followed by the kind of thing it names ("changes button", "updates tab"), or by nothing
      // but a state or a number ("save changes greyed out"): part of a name.
      const doer = s.slice(0, third.index).trim().replace(/^(?:the|a|an) /, '');
      const takesValue = /^(?:it|this|that|they|i|we|you)$/.test(doer) || ACTOR.test(doer) || PAGEISH.test(doer) || /^(?:returns|equals|gives|gets|takes|responds|sends|throws|becomes)$/.test(third[1]);
      if (!takesValue && (TYPE_NOUNS[after.split(' ')[0] || ''] || lookupState(stripTrailing(after)) || /^\d+$/.test(stripTrailing(after)))) continue;
      const cop = /^(.*?) (?:is|are|was|were) /.exec(` ${after} `);
      if (cop && !/\b(?:when|if|after|once|because|that|which|while|until|as|and|but|so)\b/.test(cop[1])) continue;
    }
    consider(third.index, third[0].length, ` should ${THIRD_PERSON[third[1]]}`);
    break;
  }
  if (best) {
    const out = (s.slice(0, best.idx) + best.replacement + s.slice(best.idx + best.len)).replace(/\s+/g, ' ').trim();
    return { s: out, mood };
  }
  return { s, mood: 'elliptical' };
}

// ---------------------------------------------------------------------------
// Targets and values
// ---------------------------------------------------------------------------

const ORDINALS = {
  __proto__: null,
  first: 1, '1st': 1, second: 2, '2nd': 2, third: 3, '3rd': 3, fourth: 4, '4th': 4, fifth: 5, '5th': 5,
  sixth: 6, '6th': 6, seventh: 7, '7th': 7, eighth: 8, '8th': 8, ninth: 9, '9th': 9, tenth: 10, '10th': 10,
  last: -1, final: -1
};
const SCOPE_PREP = /\s(?:in|inside|within|on|under|below|beneath|above|of|for|from|at|near|beside|next to|on top of|at the top of|at the bottom of)\s(?:the |my |this |that |a |an )?/;
const DEICTIC_ALONE = /^(?:this|that|it|here|these|those|this one|that one|this thing|that thing|this here|this element|that element)$/;

// In English the head noun comes last: "pay button", "email field". Only that word says what
// sort of element is meant ("item price" is a price, not an item).
function lastTypeNoun(phrase) {
  const last = phrase.split(' ').pop() || '';
  if (TYPE_NOUNS[last]) return last;
  const singular = stem(last);
  return TYPE_NOUNS[singular] ? singular : null;
}

/**
 * Describe what a phrase points at, without yet knowing the page.
 *
 *   "the second item in the cart" -> { phrase, head: 'item', scope: 'cart', ordinal: 2, typeHint: 'listitem' }
 *   "error under the email field" -> { kindOf: 'error', scope: 'email field' }
 *   "this button"                 -> { deictic: 'pointer', typeHint: 'button' }
 *
 * `tokens` are the words that should match the element itself; `scopeTokens` the words
 * that should match where it lives. The split is a hint, not a hard rule: names such as
 * "terms of service" contain prepositions too, so the resolver also scores `allTokens`.
 */
export function makeTarget(phraseIn) {
  const said = squash(phraseIn);
  let phrase = said.replace(/^(?:the|a|an|my|our|your|its|their|some|any) /, '').trim();
  const hadArticle = phrase !== said;
  // "Chitra Iyer's status" is "the status of Chitra Iyer".
  const owner = phrase.indexOf(` ${POSS} `);
  if (owner > 0) phrase = `${phrase.slice(owner + 3)} of ${phrase.slice(0, owner)}`;
  phrase = phrase.split(POSS).join(' ').replace(/\s+/g, ' ').trim();
  if (HEARD.wire) {
    // "The name in the response", "the returned id", "the email property": where it is and what
    // it is are already known; what is left is the name of the field.
    let named = phrase;
    // With no page in the recording, "the text field" is the field called text.
    if (HEARD.wireOnly) named = named.replace(/\btextfield\b/g, 'text field').replace(/ field(?= (?:of|in|for|on) |$)/, '');
    const bare = named
      .replace(/ (?:in|of|from|on|inside|within) (?:the |this |that |its )?(?:response|response body|body|payload|result|json|reply|output|returned (?:data|object|json|body))$/, '')
      .replace(/ (?:property|attribute|param|parameter|flag|key)(?= (?:of|in|for|on) |$)/, '')
      .replace(/\be ?mail address\b/, 'email')
      .replace(/^returned (?=\S)/, '');
    if (bare) phrase = bare;
  }
  const target = { phrase };
  // "the delete button" names something; "user deleted" may simply be words on the page.
  if (hadArticle) target.article = true;

  if (DEICTIC_ALONE.test(phrase)) {
    target.deictic = phrase === 'it' ? 'last' : 'pointer';
    target.tokens = [];
    target.allTokens = [];
    return target;
  }
  const dm = /^(this|that|these|those) (.+)$/.exec(phrase);
  if (dm) { target.deictic = 'pointer'; phrase = dm[2]; }

  // "all tabs" is every tab; "the all tab" is the one called All.
  const namedAll = /^all [a-z]/.test(phrase) && !/^all (?:the|of|my|our|these|those) /.test(phrase) && !isPlural(phrase.split(SCOPE_PREP)[0].trim().split(' ').pop());
  const quant = namedAll ? null : /^(all|both|every|each|all of the|each of the|every single) (?:the |of the )?(.+)$/.exec(phrase);
  if (quant) { target.quant = 'all'; phrase = quant[2]; }

  // Ordinals: "second item", "last row", "item number 3"
  const words = phrase.split(' ');
  const kept = [];
  // "The role of the second user": the ordinal counts users, not roles.
  const prepAt = (SCOPE_PREP.exec(phrase) || { index: -1 }).index;
  let charAt = 0;
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    if (i > 0) charAt += words[i - 1].length + 1;
    if (w in ORDINALS && target.ordinal === undefined) {
      target.ordinal = ORDINALS[w];
      if (prepAt > 0 && charAt > prepAt) target.ordinalIn = 'scope';
      // "Last saved", "first name": the word may be part of what the thing is called. The page decides.
      if (/^[a-z]+$/.test(w) && words.length > 1) target.asName = phrase;
      continue;
    }
    if (w === 'number' && /^\d+$/.test(words[i + 1] || '') && target.ordinal === undefined) {
      target.ordinal = Number(words[i + 1]); i++; continue;
    }
    kept.push(w);
  }
  phrase = kept.join(' ').trim();
  target.phrase = phrase || target.phrase;

  // Soft scope: "items in the cart" -> head "items", scope "cart".
  let head = phrase;
  const sp = SCOPE_PREP.exec(phrase);
  if (sp && sp.index > 0) {
    const h = phrase.slice(0, sp.index).trim();
    const scope = phrase.slice(sp.index + sp[0].length).trim();
    if (h && scope && contentTokens(h).length + (splitKind(h) ? 1 : 0) > 0) {
      head = h;
      target.head = h;
      target.scope = scope;
      target.scopeTokens = contentTokens(scope);
    }
  }

  const kind = splitKind(head);
  if (kind) { target.kindOf = kind.kind; target.kindRest = kind.rest; }
  // Where a message goes: "a message to the orders channel", "an email to asha@ledger.test".
  const going = kind ? / ?(?:to|into|in|on) (?:the |a |an |my |our )?(.+)$/.exec(` ${kind.rest}`) : null;
  const where = going ? going[1] : (kind && target.scope && sp && /^\s(?:in|on|inside|within)\s/.test(sp[0]) ? target.scope : '');
  if (where) {
    const dest = contentTokens(where).filter((w) => !/^(?:channel|channels|room|group|thread|conversation|chat|queue|topic|inbox|list|team|user|customer|address|number|slack|discord|teams)$/.test(w));
    if (dest.length) target.dest = dest;
    if (going) { kind.rest = kind.rest.slice(0, Math.max(0, kind.rest.length - going[0].trim().length)).trim(); target.kindRest = kind.rest; target.destRest = going[0].trim(); }
  }

  // "The heading text", "the button label": the text of that element, so the element itself.
  const worded = /^(.+) (?:text|label|caption|wording|copy)$/.exec(head);
  if (worded && !kind && lastTypeNoun(worded[1])) { head = worded[1]; target.phrase = target.scope ? target.phrase : head; }

  // "pay button", "email field": the type noun comes from the head; a name such as
  // "terms of service link" keeps its type even though the split put it in the scope.
  const typeWord = lastTypeNoun(head) || (!kind && target.scope ? lastTypeNoun(target.scope) : null);
  if (typeWord && !(kind && kind.matched.split(' ').includes(typeWord))) {
    target.typeHint = TYPE_NOUNS[typeWord];
    target.typeWord = typeWord;
  }

  target.tokens = contentTokens(kind ? kind.rest : head);
  if (target.scope) target.headTokens = target.tokens;
  target.allTokens = contentTokens(kind ? `${kind.rest} ${target.scope || ''}` : target.scope ? phrase : head);
  if (namedAll) { target.tokens = ['all', ...target.tokens]; target.allTokens = ['all', ...target.allTokens]; }
  // "The current plan", "the top banner": the adjective is not part of the name, but an element
  // that has it is the likelier one.
  const soft = tokenize(head).filter((t) => /^(?:current|currently|new|main|top|bottom|left|right|small|big|little|whole|entire|next|selected|chosen|latest|recent)$/.test(t) && !target.tokens.includes(t));
  if (soft.length) target.soft = soft;

  // "The page heading", "the main title": the heading of the page, not something called "page".
  if (target.typeHint === 'heading' && !target.scope && target.tokens.every((t) => t === target.typeWord || /^(?:page|main|top|primary|big)$/.test(t))) {
    target.tokens = target.tokens.filter((t) => t === target.typeWord);
    target.allTokens = target.tokens;
  }
  // "The selected language", "the current plan": what is chosen in the control of that name.
  // "The selected tab" is whichever tab is selected - unless one is actually called "Selected".
  const chosen = /^(selected|chosen|current|active|checked|highlighted) (.+)$/.exec(head);
  if (chosen && !kind && !target.scope) {
    const rest = contentTokens(chosen[2]);
    const restIsType = rest.length > 0 && rest.every((t) => t === target.typeWord || stem(t) === target.typeWord);
    if (restIsType) target.pick = 'selected';
    else if (chosen[1] !== 'active' && chosen[1] !== 'checked' && rest.length) { target.tokens = rest; target.allTokens = rest; }
  }

  // "name and email" may be one label ("terms and conditions") or two things; keep both readings.
  const parts = phrase.split(/ (?:and|or) /).map((p) => p.trim()).filter(Boolean);
  if (parts.length > 1 && parts.length <= 4 && !target.scope) target.parts = parts;
  return target;
}

export function contentTokens(phrase) {
  const out = [];
  for (const t of tokenize(phrase)) {
    if (TARGET_STOPWORDS.has(t)) continue;
    out.push(t);
  }
  return out;
}

/** Leading number with an optional unit. Returns { value, unit, rest } or null. */
function takeNumber(s) {
  const m = new RegExp(`^(${NUM})(?: ?(${UNIT}))?(?=$|[\\s,])`).exec(s.trim());
  if (!m) return null;
  return { value: Number(m[1]), unit: normaliseUnit(m[2]), rest: s.trim().slice(m[0].length).trim() };
}

function normaliseUnit(u) {
  if (!u) return undefined;
  if (/^(rupees?|rs|inr|paise|paisa)$/.test(u)) return 'INR';
  if (/^(dollars?|usd|bucks?|cents?)$/.test(u)) return 'USD';
  if (/^euros?$/.test(u)) return 'EUR';
  if (/^pounds?$/.test(u)) return 'GBP';
  if (/^percent/.test(u)) return '%';
  if (/^(ms|milliseconds?)$/.test(u)) return 'ms';
  if (/^(seconds?|secs?)$/.test(u)) return 's';
  return u;
}

const CMP_RULES = [
  [new RegExp(`^(?:greater|more|higher|bigger|larger) than (.+)$`), 'gt'],
  [new RegExp(`^(?:above|over|beyond) (.+)$`), 'gt'],
  [new RegExp(`^(?:at least|no less than|not less than|minimum of|minimum|min) (.+)$`), 'gte'],
  [new RegExp(`^(?:less|lower|smaller|fewer) than (.+)$`), 'lt'],
  [new RegExp(`^(?:below|under|beneath) (.+)$`), 'lt'],
  [new RegExp(`^(?:at most|no more than|not more than|maximum of|maximum|max|up to) (.+)$`), 'lte'],
  [new RegExp(`^(?:around|about|approximately|roughly|nearly|close to|almost) (.+)$`), 'approx'],
  [new RegExp(`^(?:different from|other than|anything but) (.+)$`), 'ne'],
  [new RegExp(`^(?:exactly|equal to|equals|precisely|only|still) (.+)$`), 'eq']
];
const CMP_FLIP = { __proto__: null, gt: 'lte', gte: 'lt', lt: 'gte', lte: 'gt', eq: 'ne', ne: 'eq', approx: 'ne' };

/**
 * Parse the complement of "should be ..." / "should say ..." as a value.
 * Returns { type: 'number', op, value, value2?, unit } | { type: 'string', op, value, quoted } | { type: 'empty' }
 */
function parseValue(input, env) {
  let s = squash(input).replace(/[.,]+$/, '').trim();
  if (!s) return null;

  const q = /^qzq(\d+)qzq$/.exec(s);
  if (q) return { type: 'string', value: env.quotes[Number(q[1])], quoted: true };

  if (/^(?:nothing|empty|blank|none|null|nil|undefined|not set|unset)$/.test(s)) return { type: 'empty' };

  const between = new RegExp(`^between (${NUM})(?: ?${UNIT})? (?:and|to) (${NUM})(?: ?(${UNIT}))?$`).exec(s);
  if (between) return { type: 'number', op: 'between', value: Number(between[1]), value2: Number(between[2]), unit: normaliseUnit(between[3]) };

  const orMore = new RegExp(`^(${NUM})(?: ?(${UNIT}))? or (more|higher|above|greater|less|fewer|lower|below)$`).exec(s);
  if (orMore) {
    return { type: 'number', op: /more|higher|above|greater/.test(orMore[3]) ? 'gte' : 'lte', value: Number(orMore[1]), unit: normaliseUnit(orMore[2]) };
  }

  for (const [rx, op] of CMP_RULES) {
    const m = rx.exec(s);
    if (!m) continue;
    const n = takeNumber(m[1]);
    if (n && !n.rest) return { type: 'number', op, value: n.value, unit: n.unit };
    if (op === 'eq' || op === 'ne') { s = m[1]; if (op === 'ne') return { type: 'string', op: 'ne', value: restoreQuotes(s, env.quotes) }; }
  }

  const n = takeNumber(s);
  if (n && !n.rest) return { type: 'number', op: 'eq', value: n.value, unit: n.unit };

  s = s.replace(/^(?:that |like |something like |the text |the message |the words? |the label |the value |the title |text |value )/, '');
  return { type: 'string', value: restoreQuotes(s, env.quotes).trim(), quoted: /qzq\d+qzq/.test(s) };
}

const TRAILING_ADVERBS = /(?:[, ]+(?:anymore|any more|any longer|yet|too|as well|though|right now|now|here|after that|after this|at all|by default|at this point|by now|immediately|instantly|right away|automatically|again|still|already|for now|initially|at first|in this case|at the moment|currently|either|instead|correctly|properly|successfully|on its own|by itself|at the same time|as before|like before|altogether|completely|entirely|until then|until i do|first))+$/;
const LEADING_ADVERBS = /^(?:(?:still|now|always|also|then|immediately|instantly|automatically|only|currently|already|again|eventually|initially|at this point|by now|here|first|ultimately|correctly|properly|successfully|either|instead|at least once|in fact) )+/;

const stripTrailing = (s) => s.replace(TRAILING_ADVERBS, '').trim();
/** Nothing follows the verb but words such as "now" or "here". */
const onlyAdverbs = (rest) => !rest || !stripTrailing(` ${rest}`);

// ---------------------------------------------------------------------------
// Verb classes
// ---------------------------------------------------------------------------

const V = {
  goto: ['be taken back to', 'be redirected back to', 'be taken to', 'be redirected to', 'be sent to', 'be brought to',
    'be navigated to', 'be routed to', 'be moved to', 'be returned to', 'be dropped on', 'be landed on',
    'take me back to', 'take us back to', 'take the user to', 'take me to', 'take us to', 'bring me to', 'bring us to',
    'send me to', 'send us to', 'redirect me to', 'redirect us to', 'redirect the user to', 'navigate me to',
    'lead me to', 'lead to', 'route me to', 'move me to', 'land me on', 'drop me on', 'end up on', 'end up at',
    'end up in', 'land on', 'land at', 'land in', 'stay on', 'remain on', 'still be on', 'go back to', 'come back to',
    'get back to', 'return to', 'navigate back to', 'navigate to', 'redirect to', 'route to', 'move to', 'arrive at',
    'arrive on', 'reach', 'go to', 'be back on', 'be back at', 'be on', 'be at'],
  appear: ['show up', 'pop up', 'popup', 'come up', 'be displayed', 'be shown', 'be visible', 'be there', 'be present',
    'open up', 'be rendered', 'be loaded', 'be showing', 'be open', 'be opened', 'be available', 'slide in', 'fade in',
    'come in', 'be triggered', 'kick in', 'be seen', 'get shown', 'get displayed', 'appear', 'exist', 'open', 'render',
    'load', 'display', 'show', 'trigger', 'surface', 'expand'],
  disappear: ['go away', 'be gone', 'be removed', 'be dismissed', 'be closed', 'be hidden', 'fade out', 'fade away',
    'be cleared', 'slide out', 'close itself', 'close automatically', 'auto close', 'auto dismiss', 'get removed',
    'get dismissed', 'get closed', 'get cleared', 'get hidden', 'be deleted', 'get deleted', 'time out', 'disappear',
    'vanish', 'close', 'hide', 'dismiss', 'clear', 'fade', 'collapse', 'leave'],
  increase: ['go up', 'be higher', 'be more', 'be greater', 'be bigger', 'be incremented', 'get incremented',
    'be increased', 'get bigger', 'get higher', 'add up', 'increase', 'grow', 'increment', 'rise', 'bump'],
  decrease: ['go down', 'be lower', 'be less', 'be smaller', 'be decremented', 'be reduced', 'get smaller', 'get lower',
    'come down', 'decrease', 'drop', 'reduce', 'decrement', 'fall', 'shrink'],
  same: ['stay the same', 'remain the same', 'be the same', 'be unchanged', 'remain unchanged', 'stay unchanged',
    'stay as is', 'remain as is', 'stay as it is', 'stay as it was', 'be untouched', 'stay put', 'be preserved',
    'be retained', 'be kept', 'be as before', 'be same', 'stay same', 'remain same', 'be intact', 'stay intact',
    'remain intact', 'persist', 'not change', 'not be changed', 'not update', 'not be updated', 'not be affected',
    'not move', 'not be touched', 'be unaffected'],
  change: ['be updated', 'be different', 'be refreshed', 'be recalculated', 'get updated', 'be changed', 'get changed',
    'reflect the change', 'reflect that', 'reflect it', 'reflect this', 'change', 'update', 'refresh', 'recalculate'],
  succeed: ['go through', 'go ahead', 'be successful', 'be accepted', 'be allowed', 'be saved', 'be submitted', 'be placed',
    'be processed', 'be created', 'be completed', 'get through', 'get submitted', 'get saved', 'get placed',
    'get created', 'get processed', 'work fine', 'work properly', 'work correctly', 'work as expected', 'be working', 'succeed', 'pass', 'complete', 'submit', 'proceed', 'save', 'work'],
  fail: ['error out', 'be rejected', 'be blocked', 'be denied', 'be prevented', 'be declined', 'not go through',
    'be stopped', 'be refused', 'not be allowed', 'not be accepted', 'not be submitted', 'not be placed',
    'not be processed', 'not be saved', 'not be created', 'not succeed', 'not work', 'not pass', 'fail', 'error'],
  say: ['be equal to', 'be exactly', 'be set to', 'be updated to', 'be changed to', 'be showing', 'be displaying',
    'be saying', 'be reading', 'come out to', 'come out as', 'come to', 'add up to', 'amount to', 'work out to',
    'update to', 'change to', 'turn into', 'start with', 'begin with', 'end with', 'tell me', 'show me', 'give me',
    'bring up', 'come up with', 'say', 'show', 'display', 'read', 'state', 'mention', 'print', 'render', 'list', 'include', 'contain', 'equal',
    'match', 'give', 'have', 'throw', 'raise', 'present', 'flash', 'report', 'produce'],
  see: ['be presented with', 'be shown', 'be given', 'be seeing', 'be getting', 'see', 'get', 'have', 'find', 'notice',
    'receive', 'encounter', 'view', 'observe'],
  be: ['be marked as', 'be marked', 'be set as', 'come back as', 'show as', 'appear as', 'stay as', 'show up as',
    'be', 'stay', 'remain', 'become', 'get', 'look', 'seem', 'turn', 'keep', 'appear']
};

function takeVerb(pred, classes) {
  for (const cls of classes) {
    for (const v of V[cls]) {
      if (pred === v) return { cls, verb: v, rest: '' };
      if (pred.startsWith(v + ' ')) return { cls, verb: v, rest: pred.slice(v.length + 1).trim() };
    }
  }
  return null;
}

const PERSON = /^(?:i|we|you|user|the user|users|one|customer|the customer|they|a user)$/;
const EXPLETIVE = /^there$/;
const PAGEISH = /^(?:it|the page|page|this page|the app|app|the site|site|the screen|screen|the website|website|the ui|ui|the system|system|the application|application|the browser|browser|everything|the form|the view)$/;
// Whoever is doing the work, when it is not a page: "the bot should reply", "the api should return".
const ACTOR = /^(?:it|the app|app|the system|system|the application|application|everything|the bot|bot|the service|service|the backend|backend|the server|server|the api|api|the endpoint|endpoint|the handler|handler|the webhook|the integration|integration|the worker|worker|the job|the function|the lambda|the command|the slash command)$/;
const URL_SUBJ = /^(?:the )?(?:url|address|address bar|path|route|location|current url|page url|browser url|link in the address bar)$/;
// On a recording with no page, "the address" and "the location" are fields like any other.
const URL_SUBJ_WIRE = /^(?:the )?(?:url|current url|page url|browser url|address bar)$/;
const TITLE_SUBJ = /^(?:the )?(?:page title|tab title|title of the page|document title|window title|browser title|title of the tab|tab name)$/;
const CONSOLE_SUBJ = /^(?:the )?(?:console|browser console|dev console|logs?|console logs?|js console|javascript console|server logs?|application logs?|app logs?|service logs?|log output|log file|log lines?|output|server output|stdout|stderr|terminal output)$/;
const NET_WORDS = /\b(?:requests?|api|apis|calls?|endpoints?|responses?|server|backend|network|status code|http|xhr|fetch|webhook|payload)\b/;
// "get" and "delete" are ordinary verbs too, so they only count as HTTP methods next to plumbing words.
// "the get orders request" names a method too; "I should get the orders response" does not.
const METHOD = /\b(post|put|patch)\b|\b(get|delete)\b(?= (?:requests?|calls?|api|endpoint|to \/|\/))|(?:^|\b(?:the|a|an) )(get|delete)\b(?= (?:\S+ ){1,2}(?:requests?|calls?|api|endpoint)\b)/;

// ---------------------------------------------------------------------------
// Expectation constructors
// ---------------------------------------------------------------------------

function exp(kind, fields) {
  return { kind, ...fields };
}

function note(text, why) {
  return { kind: 'note', why, text };
}

// ---------------------------------------------------------------------------
// Clause parsers
// ---------------------------------------------------------------------------

function parseConsole(clause) {
  const c = clause;
  if (!/\b(?:console|javascript|js|exceptions?|uncaught|stack ?trace)\b|\b(?:in|on|from|to) (?:the )?(?:server |application |app |service )?(?:logs?|output|stdout|stderr)\b/.test(c)) return null;
  if (!/\b(?:errors?|exceptions?|warnings?|clean|empty|clear|nothing|logged|logs?|red|issues?|problems?)\b/.test(c)) return null;
  const level = /\bwarnings?\b/.test(c) && !/\berrors?\b/.test(c) ? 'warning' : 'error';
  const negative = /\b(?:no|not|zero|without|clean|empty|clear|nothing|free of|never|any)\b/.test(c);
  const positive = /\bshould (?:log|throw|show|have|be|print)\b/.test(c) && !negative;
  return exp('console', { op: positive ? 'some' : 'none', level });
}

const HTTP_CODES = '(?:200|201|202|204|301|302|303|304|307|308|400|401|403|404|405|406|408|409|410|413|415|422|429|500|501|502|503|504)';
const NET_NOUNS = '(?:requests?|api calls?|apis?|calls?|endpoints?|responses?|webhooks?|xhr|fetch)';
const NET_HEAD = new RegExp(`(?:^| )(?:${NET_NOUNS}|backend|back end|server|network)$`);
const NET_STATUS_SUBJ = /(?:^| )(?:status code|response code|http code|http status|response status|(?:request|api|call|endpoint|server) status)$/;
const NET_ADV = '(?:(?:not|never|only|still|also|always|just|actually) )*';
const NET_PRED = new RegExp(`^${NET_ADV}(?:return|respond|reply|come back|succeed|fail|pass|work|complete|finish|time ?out|error|go through|go out|happen|fire|take|be (?:called|sent|made|fired|triggered|hit|requested|issued|successful|ok|okay|fine|rejected|denied|refused|blocked|fast|quick|slow|faster|quicker|under|within|less than|completed|finished))\\b`);
const NET_ACT = new RegExp(`^${NET_ADV}(?:call|hit|send|make|fire|trigger|issue|request|fetch|ping|invoke|post to|talk to)\\b`);
const NET_FIXED = /\bno (?:failed|failing|broken) (?:requests?|calls?|api calls?)\b|\bno network errors?\b|\b(?:all|every) (?:the )?(?:requests?|calls?|api calls?) should\b|\bno (?:api |network |http |new |more |extra |additional )?(?:requests?|calls?) should\b|\bshould not (?:make|send|fire|trigger|issue) (?:any|a|an) (?:api |network |http |new |more )?(?:requests?|calls?)\b|\bnothing should fail\b/;
const NET_PERSON = /^(?:i|we|you|it|this|that|they|the app|the page|the site|the system|the form|the ui|the browser|the client|the frontend|)$/;
// Reaching another service: "call Slack", "notify Stripe", "post to the webhook".
const OUT_ACT = new RegExp(`^${NET_ADV}(?:call|hit|ping|invoke|notify|contact|reach|query|talk to|post to|send (?:a |an |the )?(?:request|call|event|payload|data|webhook) to|make (?:a |an )?(?:request|call) to|reach out to|request)\\b`);

// HTTP statuses by name. "Not found" and "no content" must be read before "not" and "no" are.
const STATUS_NAMES = {
  __proto__: null,
  'internal server error': 500, 'unprocessable entity': 422, 'unprocessable content': 422, 'unsupported media type': 415,
  'method not allowed': 405, 'too many requests': 429, 'service unavailable': 503, 'payload too large': 413, 'gateway timeout': 504,
  'request timeout': 408, 'payment required': 402, 'not implemented': 501, 'not acceptable': 406, 'moved permanently': 301,
  'not modified': 304, 'bad gateway': 502, 'bad request': 400, 'no content': 204, 'not found': 404, 'server error': '5xx',
  'client error': '4xx', unprocessable: 422, unauthorized: 401, unauthorised: 401, unauthenticated: 401, 'rate limited': 429,
  forbidden: 403, conflict: 409, accepted: 202, created: 201, redirect: '3xx', 'a redirect': '3xx'
};
const STATUS_NAME_RX = Object.keys(STATUS_NAMES).sort((a, b) => b.length - a.length).join('|');

const DURATION_RX = `\\b(?:less than|under|within|below|faster than|in under|in less than|at most|no more than|in|inside) (${NUM}|a|an|one|half a) ?(ms|milliseconds?|seconds?|secs?|s)\\b`;
// Words in a sentence about a request that say nothing about which request it is.
const NET_STOP = /\b(?:should|not|never|be|the|a|an|to|it|i|we|you|of|with|from|for|and|that|this|my|our|any|all|every|no|there|as|at|on|in|by|out|back|up|its|their)\b/g;
const NET_PLUMBING = /\b(?:post|put|patch|get|delete|call|calls|called|calling|send|sends|sent|make|makes|made|hit|hits|fire|fires|fired|trigger|triggers|triggered|return|returns|returned|respond|responds|reply|replies|answer|answers|succeed|succeeds|fail|fails|gets|receive|receives|received|status|code|once|twice|times?|only|exactly|successful|successfully|success|ok|okay|error|errors|failed|go|goes|come|comes|give|gives|happen|happens|issued|issue|requested|sees?|new|another|second|finish|finishes|complete|completes|take|takes|done|time|latency|duration|notify|notified|contact|contacted|reach|reached|pinged|ping|invoke|invoked|query|queried|messaged|talk|talks|quick|quickly|fast|slow|fine|pass|work|works|through|rejected|denied|refused|blocked|timeout|service|bot|handler|integration|worker|system|app|application|page|site|client|frontend|browser|form|ui|outbound|outgoing|external)\b/g;
// "The call to Slack", "a request to the payments api": a request named by where it goes.
const CALL_TO = /^(?:(?:api|http|network|outbound|outgoing|external) )?(?:calls?|requests?) (?:to|for|against) \S/;
const CALL_NOUN = /^(?:there should (not |never )?be )?(no |an? |any |one |(\d+) )?(?:(?:api|http|network|outbound|outgoing|external) )?(?:calls?|requests?) (?:to|for|against) \S/;
const BEING_CALLED = /^(?:not |never )?(?:be|get) (?:called|sent|made|fired|triggered|hit|requested|issued|notified|contacted|pinged|reached|invoked|messaged)\b/;

/**
 * Is this sentence about the wire rather than the page? "Call", "request", "response" and
 * "server" are ordinary words too ("the Call plumber task", "missed calls should be 250"), so the
 * subject has to be a request and the predicate something a request does, or the sentence has to
 * name a path, a service, or a status code. Returns { subj, pred, ... } or null.
 */
function aboutNetwork(c, pathLit, getStatus) {
  const at = (' ' + c + ' ').indexOf(' should ');
  const subj = at === -1 ? '' : c.slice(0, Math.max(0, at)).trim().replace(/^(?:the|a|an|my|our|this|that|every|each|any) /, '');
  const pred = at === -1 ? '' : c.slice(at + 'should '.length).trim();
  const parts = { subj, pred };
  if (pathLit || getStatus || NET_FIXED.test(c)) return parts;
  // "There should be no call to Slack", "a request to the payments api"
  if (CALL_NOUN.test(c)) return { ...parts, callNoun: true };
  if (at === -1) {
    // "login request 401", "orders api 200"
    if (new RegExp(`(?:^| )(?:request|api|api call|call|endpoint|response|status code)s? (?:status )?(?:code )?(?:is |= ?)?${HTTP_CODES}$`).test(c)) return parts;
    // "a 404", "a 200 response", "status 201"
    const bare = new RegExp(`^(a |an |the )?(?:http )?(status )?(?:code )?(?:of )?(?:[1-5]xx|${HTTP_CODES})( response| status| status code| error| code| back)?$`).exec(c);
    if (bare && (bare[1] || bare[2] || bare[3] || HEARD.wireOnly)) return { ...parts, bare: true };
    // "not found", "a bad request response"
    const name = HEARD.wire ? new RegExp(`^(?:a |an |the )?(${STATUS_NAME_RX})( response| status| error)?$`).exec(c) : null;
    if (name && (name[2] || HEARD.wireOnly)) return { ...parts, named: STATUS_NAMES[name[1]], namedText: name[1] };
    return null;
  }
  const p = stripTrailing(pred);
  const head = NET_HEAD.test(subj) || CALL_TO.test(subj);
  const actor = NET_PERSON.test(subj) || ACTOR.test(subj);
  // "It should return not found", "I should get unauthorized", "the response should be forbidden"
  if (actor || head) {
    const be = head || (HEARD.wire && /^(?:it|this|that|)$/.test(subj)) ? '|be' : '';
    const named = new RegExp(`^${NET_ADV}(?:return|respond with|reply with|answer with|come back (?:as|with)|give(?: me| us)?|get|receive|send back${be})(?: back)?(?: a| an| the)?(?: status)?(?: code)?(?: of)? (${STATUS_NAME_RX})(?: status| response| error| code)?$`).exec(p);
    // "It should be accepted" and "it should be created" say that it worked, not which status.
    const outcomeWord = named && !head && /^(?:not |never )?be /.test(p) && /^(?:accepted|created|redirect|a redirect)$/.test(named[1]);
    if (named && !outcomeWord) return { ...parts, named: STATUS_NAMES[named[1]], namedText: named[1] };
  }
  if (NET_STATUS_SUBJ.test(subj)) return parts;
  // "The status should be 2xx"
  if (/(?:^| )status$/.test(subj) && /^(?:be|equal|return|show)(?: a| an)? [1-5]xx$/.test(p)) return parts;
  if (head) {
    if (NET_PRED.test(pred)) return parts;
    // "the response should be 200" - but "missed calls should be 250" is a number on the page.
    const code = new RegExp(`^${NET_ADV}(?:be|equal|show|say|read|give|have)(?: a| an| the)?(?: status)?(?: code)?(?: of)? ${HTTP_CODES}$`).test(p);
    if (code && !/s$/.test(subj)) return parts;
  }
  // "it should call the login api", "it should send a request", "it should make an api call"
  if (actor && NET_ACT.test(pred) && new RegExp(`\\b(?:${NET_NOUNS}|server|backend)\\b`).test(pred)) return parts;
  // "it should call Slack", "it should notify the payment service"
  if (actor && OUT_ACT.test(pred) && mentionsPeer(pred)) return parts;
  // "Slack should be called", "Stripe should return 200", "Slack should not be notified"
  const who = tokenize(subj);
  if (who.length && who.length <= 3 && who.every((w) => HEARD.peers.has(w)) && (NET_PRED.test(pred) || /^(?:not |never )?(?:be (?:notified|contacted|pinged|reached|invoked|messaged)|receive|get|answer)\b/.test(pred))) return parts;
  // "it should respond in under 200 ms", "the response time should be under a second"
  if (actor && new RegExp(`^${NET_ADV}(?:respond|reply|answer|return|come back|finish|complete|be done|take)\\b.*\\b(?:ms|milliseconds?|seconds?|secs?)\\b`).test(pred)) return parts;
  if (/(?:^| )(?:response time|latency|round trip|time taken|duration)$/.test(subj) && /\b(?:ms|milliseconds?|seconds?|secs?)\b/.test(pred)) return parts;
  return null;
}

/** Which request a sentence names, from the words that are not plumbing. */
function requestHint(c, pathLit) {
  if (pathLit) return pathLit[1];
  const clean = (s) => squash(s
    .replace(new RegExp(DURATION_RX, 'g'), ' ')
    .replace(NET_STOP, ' ')
    .replace(new RegExp(NET_WORDS.source, 'g'), ' ')
    .replace(NET_PLUMBING, ' ')
    .replace(/\b[1-5](?:\d\d|xx)\b/g, ' ')
    .replace(/\d+/g, ' '));
  const at = (' ' + c + ' ').indexOf(' should ');
  const pre = at === -1 ? c : c.slice(0, Math.max(0, at));
  const post = at === -1 ? '' : c.slice(at + 'should '.length);
  // Named before "should": "the login request should return 401", "Slack should be called".
  const named = clean(pre);
  if (named || !post) return named;
  // Named as what is called: "it should call the login api", "a request should be sent to Twilio".
  if (NET_ACT.test(post) || OUT_ACT.test(post) || BEING_CALLED.test(post) || /^(?:not |never )?be (?:no |an? |any )?(?:calls?|requests?)\b/.test(post)) return clean(post);
  // Or as where the answer comes from: "I should get a 401 from the login api". Anything else
  // after the verb ("for a missing user", "when the cart is empty") describes, and names nothing.
  const from = /\b(?:from|to|by|against) (?:the |a |an )?(.+)$/.exec(post);
  if (from && (NET_WORDS.test(from[1]) || mentionsPeer(from[1]))) return clean(from[1]);
  return '';
}

function parseNetwork(clauseIn, env) {
  let c = stripTrailing(clauseIn);
  const pathLit = /(?:^|\s)(\/[a-z0-9_\-./:{}]+)/.exec(c);
  // "I should get a 401", "it should return 200", "we should get 200 from the server". Not "I should
  // get 200 points" or "I should see a 404 page", which are about the page.
  const getStatus = new RegExp(`\\bshould (?:not )?(?:(?:get|receive|return|respond with|come back with|give(?: me| us)?) (?:back )?(?:a |an |the )?(?:http )?(?:status )?(?:code )?(?:of )?(?:[1-5]xx|${HTTP_CODES})|see (?:a |an )(?:http )?(?:status )?(?:code )?(?:of )?(?:[1-5]xx|${HTTP_CODES}))(?= (?:status|response|error|code|from|for|when|after|on|back|and|but|here|now|instead)\\b|$)`).test(c);
  const about = aboutNetwork(c, pathLit, getStatus);
  if (!about) return null;
  // A status given by name is taken out before the rest is read: "not found" is not a negation.
  const namedNeg = about.named !== undefined && /\bshould (?:not|never)\b/.test(c);
  if (about.named !== undefined) c = c.replace(new RegExp(`\\b${about.namedText}\\b(?: status| response| error| code)?`), ' ').replace(/\s+/g, ' ').trim();
  // What the request does is in the predicate; "the api call should succeed" is not "should call".
  const pred = about.pred || c;

  const mm = METHOD.exec(c);
  const method = mm ? (mm[1] || mm[2] || mm[3]) : undefined;
  const neg = /\bshould not\b|\bshould never\b|^no\b|\bnot be\b/.test(c);

  const hint = requestHint(c, pathLit);
  const target = hint ? { phrase: hint, tokens: pathLit ? tokenize(hint) : contentTokens(hint), path: pathLit ? pathLit[1] : undefined } : null;
  const base = { target, method: method ? method.toUpperCase() : undefined };

  if (/\bno (?:failed|failing|broken) (?:requests?|calls?|api calls?)\b|\bno network errors?\b|\b(?:all|every) (?:the )?(?:requests?|calls?|api calls?) should (?:succeed|pass|be successful|work|be ok|return 200)\b|\bno (?:requests?|calls?) should fail\b|\bnothing should fail\b/.test(c)) {
    return exp('network', { ...base, target: null, op: 'allOk' });
  }
  if (/\bno (?:api |network |http |new |more |extra |additional )?(?:requests?|calls?) should\b|\bshould not (?:make|send|fire|trigger|issue) (?:any|a|an) (?:api |network |http |new |more )?(?:requests?|calls?)\b/.test(c) && !hint) {
    return exp('network', { ...base, target: null, op: 'none' });
  }
  // "There should be no call to Slack", "a call to Stripe", "there should be 2 requests to the orders api"
  if (about.callNoun) {
    const m = CALL_NOUN.exec(c);
    const none = Boolean(m[1]) !== (m[2] === 'no ');
    return exp('network', { ...base, op: none ? 'notCalled' : 'called', value: m[3] && !none ? Number(m[3]) : undefined });
  }

  if (about.named !== undefined) return exp('network', { ...base, op: 'status', value: about.named, negated: namedNeg || undefined });
  const code = /\b([1-5]\d\d)\b/.exec(c);
  const cls = /\b([1-5])xx\b/.exec(c);
  const dur = new RegExp(DURATION_RX).exec(c);
  if (dur) {
    const n = /^(?:a|an|one)$/.test(dur[1]) ? 1 : dur[1] === 'half a' ? 0.5 : Number(dur[1]);
    const ms = /^(?:ms|milli)/.test(dur[2]) ? n : n * 1000;
    return exp('network', { ...base, op: 'duration', value: ms, negated: neg || undefined });
  }
  if (code && (about.bare || /\b(?:status|return|respond|response|code|get|receive|give|come back|be|with)\b/.test(c))) {
    return exp('network', { ...base, op: 'status', value: Number(code[1]), negated: neg || undefined });
  }
  if (cls) return exp('network', { ...base, op: 'status', value: `${cls[1]}xx`, negated: neg || undefined });

  if (new RegExp(`^${NET_ADV}(?:succeed|be successful|be ok|be okay|work|pass|go through|return (?:ok|success|successfully)|be fine|complete|finish)\\b`).test(pred)) {
    return exp('network', { ...base, op: 'status', value: neg ? 'fail' : 'ok' });
  }
  if (new RegExp(`^${NET_ADV}(?:fail|error|be rejected|be denied|be refused|be blocked|return an error|time ?out)\\b`).test(pred)) {
    return exp('network', { ...base, op: 'status', value: neg ? 'ok' : 'fail' });
  }
  const times = /\b(once|twice|only once|exactly once|(\d+) times?)\b/.exec(c);
  if (new RegExp(`^${NET_ADV}(?:be called|be sent|be made|be fired|be triggered|be hit|be requested|be issued|be notified|be contacted|be pinged|be reached|be invoked|be messaged|go out|happen|fire|call|hit|send|make|trigger|issue|request|fetch|ping|invoke|notify|contact|reach|query|post to|talk to|receive|get)\\b`).test(pred)) {
    if (neg) return exp('network', { ...base, op: 'notCalled' });
    let count;
    if (times) count = times[2] ? Number(times[2]) : /twice/.test(times[1]) ? 2 : 1;
    return exp('network', { ...base, op: 'called', value: count });
  }
  return null;
}

function pagePhrase(s) {
  return squash(stripTrailing(s)
    .replace(/^(?:the|a|an|my|our|this|that) /, '')
    .replace(/ (?:page|screen|view|route|url|section|tab|site|step)$/, ''));
}

function parseUrlClause(subj, pred, neg, env) {
  // Subject is the URL itself.
  if (/^(?:not )?(?:change|update|move)\b/.test(pred) || takeVerb(pred, ['same'])) {
    const same = Boolean(takeVerb(pred, ['same'])) !== neg;
    return exp('url', { op: same ? 'unchanged' : 'changed' });
  }
  const m = /^(?:be|equal|be equal to|match|contain|include|have|end with|start with|begin with|say|show|read|become|change to|update to)\b ?(.*)$/.exec(pred);
  if (!m) return null;
  const verb = pred.slice(0, pred.length - m[1].length).trim();
  const value = restoreQuotes(stripTrailing(m[1]), env.quotes).replace(/^(?:the |a )/, '');
  if (!value) return null;
  let op = 'contains';
  if (/^(?:be|equal|be equal to|become|change to|update to)$/.test(verb)) op = /^\/|^https?:/.test(value) ? 'equals' : 'contains';
  if (verb === 'end with') op = 'endsWith';
  if (verb === 'start with' || verb === 'begin with') op = 'startsWith';
  return exp('url', { op, value, negated: neg || undefined });
}

/** "<kind> saying <text>" -> { head, text } */
function splitSaying(obj) {
  const m = /^(.*?)\s(?:saying|that says|which says|that said|that reads|reading|stating|that states|with (?:the )?(?:text|message|label|title|content|words?|heading|caption)|telling me|mentioning|containing|that contains|that mentions|which reads|like|with)\s(.+)$/.exec(obj);
  if (!m) return null;
  return { head: m[1].trim(), text: m[2].trim() };
}

const ARTICLE = /^(?:a|an|the|some|any|one|my|our|this|that) /;

// "No users match your filters", "No results found", "No orders yet": what an empty page says.
// Unlike "no errors" or "no items in the cart", it has a verb of its own.
const SAYS_NONE = /^no (?:[a-z0-9]+ ){1,4}(?:match|matches|matched|matching|found|available|yet|exist|exists|to (?:show|display|see|list|report)|here|for (?:this|that|your|the|these)|is|are|was|were|have|has|can|could)\b|^nothing (?:[a-z]+ ){0,2}(?:here|found|yet|available|matches|matched|to (?:show|display|see|do|report)|in (?:your|the|this))\b/;

const COUNT_BOUND = {
  __proto__: null,
  'exactly': 'eq', 'only': 'eq', 'just': 'eq', 'at least': 'gte', 'at most': 'lte', 'more than': 'gt', 'less than': 'lt', 'fewer than': 'lt',
  'no more than': 'lte', 'not more than': 'lte', 'no less than': 'gte', 'no fewer than': 'gte', 'not less than': 'gte', 'not fewer than': 'gte',
  'up to': 'lte', 'a minimum of': 'gte', 'minimum': 'gte', 'a maximum of': 'lte', 'maximum': 'lte', 'over': 'gt', 'above': 'gt', 'under': 'lt', 'below': 'lt'
};
const COUNT_RX = new RegExp(`^(?:(${Object.keys(COUNT_BOUND).sort((a, b) => b.length - a.length).join('|')}) )?(\\d+) (?:or (more|fewer|less) )?(?!${UNIT}\\b)([a-z].*)$`);

/** "3 items", "at least 2 results", "no more than 4 users", "5 or more rows" -> { op, value, noun, bound } */
function takeCount(s) {
  const m = COUNT_RX.exec(s);
  if (!m || /^(?:of|out of|percent|to|and|or)\b/.test(m[4])) return null;
  let op = m[1] ? COUNT_BOUND[m[1]] : 'eq';
  if (m[3]) op = m[3] === 'more' ? 'gte' : 'lte';
  return { op, value: Number(m[2]), noun: m[4].replace(/ (?:back|in return|in total|altogether)$/, ''), bound: Boolean((m[1] && op !== 'eq') || m[3]) };
}

function makeScoped(phrase, scopePhrase) {
  const t = makeTarget(phrase);
  if (scopePhrase && !t.scope) {
    t.scope = scopePhrase;
    t.scopeTokens = contentTokens(scopePhrase);
    t.head = t.head || t.phrase;
    t.headTokens = t.headTokens || t.tokens;
  }
  return t;
}

// Things a service sends rather than shows.
const SENDABLE = /^(?:e?mails?|sms|texts?|webhooks?|events?|notifications?|messages?|alerts?|requests?|calls?|jobs?|tasks?|repl(?:y|ies)|reactions?|invites?|invitations?|receipts?|invoices?|reminders?|pings?|pushes|dms?|tickets?|comments?|payloads?|updates?)$/;

/** Object of "should see ..." / "there should be ..." */
function parseObject(objIn, neg, env, scopePhrase) {
  let obj = stripTrailing(objIn).replace(/^(?:that |like )/, '');
  if (!obj) return null;
  const whole = objIn.trim().replace(/^(?:that |like )/, '');

  let absent = neg;
  // "no more than 4 users" is a bound, not the absence of "more than 4 users".
  const bounded = takeCount(obj);
  if (bounded && bounded.bound && !absent) {
    return exp('count', { target: makeScoped(bounded.noun, scopePhrase), op: bounded.op, value: bounded.value });
  }
  // "nothing here yet", "no results found": what an empty page says, in full. ("No errors here"
  // and "no orders yet" end in an adverb, and mean there are none.)
  if (SAYS_NONE.test(obj) || /^nothing /.test(whole) && SAYS_NONE.test(whole)) {
    const said = SAYS_NONE.test(obj) ? obj : whole.replace(/(?:[, ]+(?:as well|too|also|though|now|right now|at this point|anymore|still|already|for now|at the moment|currently))+$/, '');
    return exp('exists', { op: absent ? 'absent' : 'present', text: restoreQuotes(said, env.quotes), target: null });
  }
  if (/^(?:no|zero|none of the|not any|not a|not an|nothing like) /.test(obj)) {
    absent = !absent;
    obj = obj.replace(/^(?:no|zero|none of the|not any|not a|not an|nothing like) /, '');
  }
  if (/^(?:nothing|none)$/.test(obj)) return exp('activity', { op: absent ? 'something' : 'nothing' });

  const withScope = (t) => {
    if (scopePhrase && !t.scope) {
      t.scope = scopePhrase;
      t.scopeTokens = contentTokens(scopePhrase);
      t.head = t.head || t.phrase;
      t.headTokens = t.headTokens || t.tokens;
    }
    return t;
  };

  // Counts: "3 items", "at least 2 results", "exactly 1 error"
  const cnt = takeCount(obj);
  if (cnt && !absent) {
    return exp('count', { target: withScope(makeTarget(cnt.noun)), op: cnt.op, value: cnt.value, literal: cnt.bound ? undefined : `${cnt.value} ${cnt.noun}` });
  }
  const bare = takeNumber(obj);
  if (bare && !bare.rest && !absent) {
    return exp('text', { target: scopePhrase ? makeTarget(scopePhrase) : { phrase: 'it', deictic: 'last', tokens: [] }, op: 'eq', value: bare.value, unit: bare.unit, valueType: 'number' });
  }

  // "a toast saying order placed"
  const saying = splitSaying(obj);
  if (saying) {
    const head = saying.head.replace(ARTICLE, '');
    const text = restoreQuotes(saying.text, env.quotes);
    const t = head ? makeTarget(head) : null;
    if (t && (t.kindOf || /^(?:text|label|words?|line|sentence|string|something|anything)$/.test(head) === false)) {
      if (/^(?:text|label|words?|line|sentence|string|something|anything)$/.test(head)) {
        return exp('exists', { op: absent ? 'absent' : 'present', text, target: null });
      }
      return exp('exists', { op: absent ? 'absent' : 'present', target: withScope(t), text });
    }
    return exp('exists', { op: absent ? 'absent' : 'present', text, target: null });
  }

  const quoted = /^qzq(\d+)qzq$/.exec(obj);
  if (quoted) return exp('exists', { op: absent ? 'absent' : 'present', text: env.quotes[Number(quoted[1])], target: null, quoted: true });

  const textOnly = /^(?:the )?(?:text|words?|message|label) (.+)$/.exec(obj);
  if (textOnly && !splitKind(obj)) {
    return exp('exists', { op: absent ? 'absent' : 'present', text: restoreQuotes(textOnly[1], env.quotes), target: null });
  }

  const hadArticle = ARTICLE.test(obj);
  const t = withScope(makeTarget(obj));
  if (!t.tokens.length && !t.kindOf && !t.deictic) return null;

  // "no items in the cart" is a count of zero; "no error" is the absence of a kind of thing.
  if (absent && !t.kindOf && isPlural((t.head || t.phrase).split(' ').pop())) {
    // The words as said ("no orders yet") are kept: a page that says exactly that has none.
    return exp('count', { target: t, op: 'eq', value: 0, orAbsent: true, literal: /^no /.test(whole) && !neg ? restoreQuotes(whole, env.quotes) : undefined });
  }
  // "try again", "saved successfully": the last word may be part of what the page says.
  const full = !hadArticle && !t.kindOf && whole !== obj ? restoreQuotes(whole, env.quotes) : undefined;
  return exp('exists', { op: absent ? 'absent' : 'present', target: t, bare: !hadArticle || undefined, full });
}

function isPlural(word) {
  return /s$/.test(word) && stem(word) !== word;
}

/** Complement of BE-like verbs when the subject is an element. */
function parseBeComplement(target, compIn, neg, env) {
  let comp = compIn.replace(LEADING_ADVERBS, '').trim();
  if (!comp) return null;

  if (/^(?:not |no longer )/.test(comp) && !/^not (?:found|modified|acceptable|implemented|allowed)$/.test(stripTrailing(comp))) { neg = !neg; comp = comp.replace(/^(?:not |no longer )/, ''); }

  // State words, tried with and without trailing adverbs.
  for (const candidate of [comp, stripTrailing(comp)]) {
    const state = lookupState(candidate);
    if (state) {
      const op = neg ? STATE_OPPOSITE[state] : state;
      if (op === 'visible') return exp('exists', { op: 'present', target });
      if (op === 'hidden') return exp('exists', { op: 'gone', target });
      return exp('state', { target, op, word: candidate, not: neg || undefined });
    }
  }
  const cleaned = stripTrailing(comp);

  if (/^(?:the same|unchanged|same as before|as before|as it was|untouched|intact)(?: as (?:before|earlier))?$/.test(cleaned)) {
    return exp('change', { target, op: neg ? 'changed' : 'unchanged' });
  }
  if (/^(?:different|updated|changed|refreshed|recalculated|new)$/.test(cleaned)) {
    return exp('change', { target, op: neg ? 'unchanged' : 'changed' });
  }
  // "should be 1 less", "should be 2 more than before"
  const delta = new RegExp(`^(${NUM}) (more|higher|greater|up|less|fewer|lower|down)(?: than (?:before|earlier|it was|last time))?$`).exec(cleaned);
  if (delta) {
    const up = /^(?:more|higher|greater|up)$/.test(delta[2]);
    if (neg) return exp('change', { target, op: up ? 'notIncrease' : 'notDecrease' });
    return exp('change', { target, op: up ? 'increase' : 'decrease', by: Number(delta[1]) });
  }
  if (/^(?:higher|more|greater|bigger|larger|increased)$/.test(cleaned)) return exp('change', { target, op: neg ? 'notIncrease' : 'increase' });
  if (/^(?:lower|less|smaller|fewer|reduced|decreased)$/.test(cleaned)) return exp('change', { target, op: neg ? 'notDecrease' : 'decrease' });

  if (VISUAL_WORDS.test(cleaned) && cleaned.split(' ').length <= 3) {
    return note(null, 'EXPECT checks behaviour and content, not colours or styling yet');
  }

  // "Should be a number", "should be a valid email", "should be positive": what kind of value it is.
  const fmt = /^(?:a |an )?(?:valid |proper |real )?(number|numeric|integer|int|whole number|float|decimal|string|boolean|bool|array|list|object|date|datetime|timestamp|uuid|guid|email|email address|url|uri|link|positive|negative)(?: value| number| field| type)?$/.exec(cleaned);
  if (fmt) {
    const format = { __proto__: null, numeric: 'number', int: 'integer', 'whole number': 'integer', float: 'number', decimal: 'number', bool: 'boolean', list: 'array', datetime: 'date', timestamp: 'date', guid: 'uuid', 'email address': 'email', uri: 'url', link: 'url' }[fmt[1]] || fmt[1];
    return exp('format', { target, format, negated: neg || undefined });
  }

  // "should be clickable" style adjectives handled above; now values.
  let val = parseValue(cleaned, env);
  if (!val) return null;
  if (val.type === 'empty') return exp('state', { target, op: neg ? 'filled' : 'empty' });
  if (val.type === 'number') {
    const op = neg ? CMP_FLIP[val.op] : val.op;
    return exp('text', { target, op, value: val.value, value2: val.value2, unit: val.unit, valueType: 'number' });
  }
  // A label keeps all its words: "Pay now" must not lose "now".
  const short = val;
  if (!val.quoted) val = parseValue(stripTrailingForValue(comp), env) || val;
  const out = exp('text', { target, op: neg || val.op === 'ne' ? 'ne' : 'equals', value: val.value, valueType: 'string', quoted: val.quoted || undefined });
  if (short.type === 'string' && !val.quoted && short.value && short.value !== val.value) out.valueAlt = short.value;
  // "the total should be the same as the subtotal": the value may name another element.
  const ref = /^(?:the same as |same as |equal to |identical to )?(?:the|my|its|their) (.+)$/.exec(String(val.value).toLowerCase());
  if (ref && !val.quoted) out.valueRef = makeTarget(ref[1]);
  return out;
}

function parseSayComplement(target, verb, restIn, neg, env, subjIsPage) {
  let rest = restIn.replace(LEADING_ADVERBS, '').trim();
  if (!rest) return null;

  // "have focus", "have an error", "have 2 items", "have the value abc"
  if (verb === 'have') {
    if (/^(?:the )?focus$/.test(stripTrailing(rest))) return exp('state', { target, op: neg ? 'blurred' : 'focused' });
    const hv = /^(?:a |the )?(?:value|text|label|title|content|placeholder)(?: of)? (.+)$/.exec(rest);
    if (hv) rest = hv[1];
  }

  // Counting: "the cart should have 2 items", "the list should show 3 results".
  // "The badge should say 2 items" is about the words on the badge, so it stays a text check.
  const textual = /^(?:say|read|state|mention|print|tell me|be saying|be reading)$/.test(verb);
  const cnt = new RegExp(`^(exactly |only |at least |at most |more than |less than |fewer than |no more than |up to )?(\\d+) (?!${UNIT}\\b)([a-z].*)$`).exec(stripTrailing(rest));
  if (cnt && !/^(?:of|out of|percent)\b/.test(cnt[3])) {
    const opMap = { 'at least ': 'gte', 'at most ': 'lte', 'more than ': 'gt', 'less than ': 'lt', 'fewer than ': 'lt', 'no more than ': 'lte', 'up to ': 'lte' };
    if (textual) {
      let top = opMap[cnt[1]] || 'eq';
      if (neg) top = CMP_FLIP[top];
      return exp('text', { target, op: top, value: Number(cnt[2]), valueType: 'number', literal: `${cnt[2]} ${cnt[3]}` });
    }
    const counted = makeTarget(cnt[3]);
    if (target && !target.deictic && target.phrase) {
      counted.scope = target.phrase; counted.scopeTokens = target.allTokens || target.tokens;
      counted.head = counted.head || counted.phrase; counted.headTokens = counted.headTokens || counted.tokens;
      if (target.ordinal) counted.scopeOrdinal = target.ordinal;
    }
    let op = opMap[cnt[1]] || 'eq';
    if (neg) op = CMP_FLIP[op];
    return exp('count', { target: counted, op, value: Number(cnt[2]), literal: `${cnt[2]} ${cnt[3]}`, on: target || undefined });
  }

  if (subjIsPage) {
    const plain = stripTrailing(rest);
    // "it should say it was successful", "it should tell me it failed": a message of that kind.
    const told = /^(?:that )?(?:it|this|that|the \w+|everything) (?:was|is|has been|went|got) (?:(successful|a success|done|completed|complete|saved|ok|okay|fine|through|accepted)|(unsuccessful|a failure|rejected|declined|denied|not successful|invalid|wrong|not ok|not okay))$/.exec(plain)
      || /^(?:that )?(?:it|this|that|the \w+) (?:(succeeded|worked|passed|went through)|(failed|did not work|did not go through|could not be \w+))$/.exec(plain);
    if (told) {
      const good = Boolean(told[1]);
      return exp('exists', { op: neg ? 'absent' : 'present', target: makeTarget(good ? 'success message' : 'error message') });
    }
    // "it should show success", "it should give error": the bare word names a kind of message.
    const bareKind = !/^(?:say|read|state|mention|print|tell me|be saying|be reading)$/.test(verb) && /^(?:success|error|errors|failure|confirmation|warning)$/.test(plain);
    if (bareKind) return exp('exists', { op: neg ? 'absent' : 'present', target: makeTarget(plain) });
  }

  // "show an error", "display a spinner", "show no errors", "have an error message saying x"
  const lead = SAYS_NONE.test(rest) ? null : /^(?:a|an|the|some|any|no|zero|one) /.exec(rest);
  if (lead) {
    const noun = rest.slice(lead[0].length);
    const saying = splitSaying(noun);
    const head = saying ? saying.head : stripTrailing(noun);
    const k = splitKind(head);
    const negLead = /^(?:no|zero) /.test(rest);
    // "The response should have an id", "the table should contain a delete button": something by
    // that name is in it. ("Should contain the word X" and "should have the text X" are about words.)
    const holds = /^(?:have|include|contain|list|carry|come with)$/.test(verb) && !/^(?:word|words|text|message|label|value|title|phrase|string|letters?|characters?|digits?|numbers?|same|following|right|correct|wrong) /.test(noun + ' ') && !/^\d/.test(noun);
    if (k || subjIsPage || holds) {
      const t = makeTarget(head);
      if (holds && !k) t.article = true;
      if (target && !subjIsPage && !target.deictic && target.phrase) {
        t.scope = target.phrase; t.scopeTokens = target.allTokens || target.tokens;
        t.head = t.phrase; t.headTokens = t.tokens;
      }
      const absent = neg !== negLead;
      if (t.tokens.length || t.kindOf) {
        return exp('exists', {
          op: absent ? 'absent' : 'present', target: t,
          text: saying ? restoreQuotes(saying.text, env.quotes) : undefined
        });
      }
    }
  }

  const short = parseValue(stripTrailing(rest), env);
  const asSaid = parseValue(verb === 'say' || verb === 'read' || verb === 'state' || verb === 'mention' || verb === 'print' || verb === 'tell me'
    ? rest : stripTrailingForValue(rest), env);
  // "shows 7 here", "should say 2 now": a number is a number whatever comes after it.
  const val = short && (short.type !== 'string' || short.quoted) ? short : asSaid;
  if (!val) return null;
  if (val.type === 'empty') return exp('state', { target, op: neg ? 'filled' : 'empty' });
  if (val.type === 'number') {
    const op = neg ? CMP_FLIP[val.op] : val.op;
    return exp('text', { target, op, value: val.value, value2: val.value2, unit: val.unit, valueType: 'number' });
  }
  let op = 'contains';
  if (/^(?:equal|be equal to|be exactly|match|be set to|be updated to|be changed to|update to|change to|turn into)$/.test(verb)) op = 'equals';
  if (verb === 'start with' || verb === 'begin with') op = 'startsWith';
  if (verb === 'end with') op = 'endsWith';
  if (neg) op = op === 'equals' ? 'ne' : 'notContains';
  const out = exp('text', { target, op, value: val.value, valueType: 'string', quoted: val.quoted || undefined });
  // "says Suspended here": the last word may be part of the label ("Click here") or just an adverb.
  if (short && short.type === 'string' && !val.quoted && short.value && short.value !== val.value) out.valueAlt = short.value;
  const ref = op === 'equals' ? /^(?:the|my|its|their) (.+)$/.exec(String(val.value).toLowerCase()) : null;
  if (ref && !val.quoted) out.valueRef = makeTarget(ref[1]);
  return out;
}

// Values keep their words ("pay now"), but a few sentence-final adverbs are never part of a label.
function stripTrailingForValue(s) {
  return s.replace(/[, ]+(?:anymore|any more|any longer|as well|though|right away|at all|after that|after this|at this point|by now)$/, '').trim();
}

/** Parse "<subject> should <predicate>". Returns an array of expectations/notes. */
function parseShould(clause, env) {
  const idx = (' ' + clause + ' ').indexOf(' should ');
  let subj = clause.slice(0, Math.max(0, idx)).trim().replace(/[, ]+$/, '');
  let pred = clause.slice(idx + 'should '.length).trim();
  if (clause.startsWith('should ')) { subj = ''; pred = clause.slice(7).trim(); }

  pred = pred.replace(/(?:[, ]+as well)+$/, '');
  let neg = false;
  const stripNeg = () => {
    const m = /^(?:not|never|no longer|not ever|by no means)\b ?/.exec(pred);
    if (m) { neg = !neg; pred = pred.slice(m[0].length).trim(); return true; }
    return false;
  };
  stripNeg();
  pred = pred.replace(LEADING_ADVERBS, '').trim();
  stripNeg();
  pred = pred.replace(/^(?:be able to|be allowed to) (see|find|view|notice|read)\b/, '$1');
  if (!pred) return [note(clause, 'incomplete sentence')];

  // "an error saying invalid coupon should appear", "a toast with the text saved should be shown"
  const told = splitSaying(subj);
  if (told && splitKind(told.head.replace(ARTICLE, ''))) {
    const p = stripTrailing(pred);
    const be = /^(?:be|stay|remain|still be) (.+)$/.exec(p);
    const state = be ? lookupState(be[1]) : null;
    const shows = state === 'visible' || Boolean(takeVerb(p, ['appear']) && !takeVerb(p, ['appear']).rest) || /^(?:(?:be|get) (?:sent|posted|delivered|published|returned|received|raised|logged|thrown|given|sent back|sent out)|go out|come back)$/.test(p);
    const hides = state === 'hidden' || Boolean(takeVerb(p, ['disappear']) && !takeVerb(p, ['disappear']).rest);
    if (shows || hides) {
      const o = parseObject(subj, shows === neg, env);
      if (o) return [o];
    }
  }

  // The subject is itself words on the page: '"order placed" should be visible', "no results found should be shown".
  const quotedSubj = /^qzq\d+qzq$/.test(subj);
  const sentenceSubj = subj.split(' ').length >= 3 && /\b(?:is|are|was|were|has been|have been|cannot|can not|could not|must|does not|do not|did not|will be)\b/.test(subj) && !/\b(?:that|which|who|what|where|whose)\b/.test(subj);
  if (quotedSubj || sentenceSubj || SAYS_NONE.test(subj)) {
    const p = stripTrailing(pred);
    const be = /^(?:be|stay|remain|still be) (.+)$/.exec(p);
    const state = be ? lookupState(be[1]) : null;
    const shows = state === 'visible' || Boolean(takeVerb(p, ['appear']) && !takeVerb(p, ['appear']).rest);
    const hides = state === 'hidden' || Boolean(takeVerb(p, ['disappear']) && !takeVerb(p, ['disappear']).rest);
    if (shows || hides) return [exp('exists', { op: shows !== neg ? 'present' : 'absent', text: restoreQuotes(subj, env.quotes), target: null, quoted: quotedSubj || undefined })];
  }

  // "no errors should appear", "nothing should happen", "none of the items should be selected"
  let noneOf = false;
  if (/^(?:no|zero|none of the) /.test(subj)) { neg = !neg; subj = subj.replace(/^(?:no|zero|none of the) /, ''); noneOf = true; }
  if (noneOf && neg && !splitKind(subj) && isPlural(subj.split(' ').pop())) {
    // "no users should be shown": a count of none, where the page has users to count.
    const p = stripTrailing(pred);
    const be = /^(?:be|stay|remain|still be) (.+)$/.exec(p);
    const place = be ? /^(?:shown|listed|visible|displayed|there|present|left|remaining|showing)?\s*(?:(?:in|on|inside|within|under|at) (?:the |my )?(.+))?$/.exec(be[1]) : null;
    const shows = (be && (lookupState(be[1]) === 'visible' || (place && (place[0] || place[1])))) || Boolean(takeVerb(p, ['appear']) && !takeVerb(p, ['appear']).rest);
    if (shows) return [exp('count', { target: makeTarget(place && place[1] ? `${subj} in ${place[1]}` : subj), op: 'eq', value: 0, orAbsent: true })];
  }
  if (/^(?:nothing|none|no one)$/.test(subj)) {
    if (/^(?:happen|change|be different|move|update|be updated|be affected|occur|be triggered|fire|be sent|reload|break)\b/.test(pred)) {
      return [exp('activity', { op: neg ? 'something' : 'nothing' })];
    }
    if (/^(?:fail|break|error)\b/.test(pred)) return [exp('network', { target: null, op: 'allOk' })];
    return [exp('activity', { op: 'nothing' })];
  }
  if (/^(?:everything|all of it|the rest)$/.test(subj) && takeVerb(pred, ['same'])) return [exp('activity', { op: 'nothing' })];

  // "The log should say user created", "the logs should not mention the password"
  if (CONSOLE_SUBJ.test(subj)) {
    const said = /^(?:say|show|contain|include|mention|have|print|read|list)\b ?(.*)$/.exec(pred);
    const lead = /^(?:the (?:text|message|line|words?) |a line (?:saying|with|that says) |an entry (?:saying|for) )/;
    const short = said ? stripTrailing(said[1]).replace(lead, '') : '';
    const quoted = /^qzq\d+qzq$/.test(short);
    const words = quoted ? short : (said ? stripTrailingForValue(said[1]).replace(lead, '') : '');
    if (words && !/^(?:an? |any |no |some )?(?:errors?|exceptions?|warnings?)$/.test(short)) {
      return [exp('console', { op: neg ? 'notSays' : 'says', text: restoreQuotes(words, env.quotes), textAlt: !quoted && short && short !== words ? restoreQuotes(short, env.quotes) : undefined, quoted: quoted || undefined })];
    }
  }
  // "It should log an error", "an error should be logged", "it should log user created"
  const logs = /^log (?!in\b|out\b|me\b|us\b|him\b|her\b|them\b|the user\b)(.+)$/.exec(stripTrailing(pred)) || (/^be logged$/.test(stripTrailing(pred)) && subj ? [null, subj] : null);
  if (logs && (logs[0] === null || ACTOR.test(subj) || PERSON.test(subj) || subj === '')) {
    const what = logs[1].replace(/^(?:an? |any |the |some )/, '');
    const none = /^no /.test(logs[1]) || /^(?:nothing|none)$/.test(logs[1]);
    const level = /^(?:no )?(?:errors?|exceptions?)$/.test(what) ? 'error' : /^(?:no )?warnings?$/.test(what) ? 'warning' : null;
    if (level) return [exp('console', { op: neg !== none ? 'none' : 'some', level })];
    if (none) return [exp('console', { op: neg ? 'some' : 'none', level: 'error' })];
    return [exp('console', { op: neg ? 'notSays' : 'says', text: restoreQuotes(logs[1], env.quotes) })];
  }
  // Console
  if (CONSOLE_SUBJ.test(subj) || parseConsole(clause)) {
    const c = parseConsole(clause) || exp('console', {
      op: /\b(?:clean|empty|clear|no|zero|without|nothing|free of)\b/.test(pred) !== neg ? 'none' : 'some',
      level: /\bwarnings?\b/.test(pred) && !/\berrors?\b/.test(pred) ? 'warning' : 'error'
    });
    return [c];
  }
  // Network
  const net = parseNetwork(clause, env);
  if (net) return [net];

  // URL / title subjects
  if ((HEARD.wireOnly ? URL_SUBJ_WIRE : URL_SUBJ).test(subj)) {
    const u = parseUrlClause(subj, pred, neg, env);
    if (u) return [u];
  }
  if (TITLE_SUBJ.test(subj)) {
    const m = /^(?:be|say|show|read|contain|include|equal|match|become|change to|update to|display|have)\b ?(.*)$/.exec(pred);
    if (m && m[1]) {
      const verb = pred.slice(0, pred.length - m[1].length).trim();
      const value = restoreQuotes(stripTrailingForValue(m[1]), env.quotes);
      const op = /^(?:be|equal|become|change to|update to)$/.test(verb) ? 'equals' : 'contains';
      return [exp('title', { op, value, negated: neg || undefined })];
    }
  }

  const isPerson = PERSON.test(subj) || subj === '';
  const isThere = EXPLETIVE.test(subj);
  // With no page in the recording, "the page" is a field ("page": 2), and so is "the form".
  const isPage = HEARD.wireOnly ? ACTOR.test(subj) : (PAGEISH.test(subj) || ACTOR.test(subj));

  // A number as the subject is a count: "3 items should be in the cart", "2 errors should appear".
  const counted = takeCount(subj);
  const ns = counted ? [subj, counted.bound ? 'bound' : '', String(counted.value), counted.noun] : null;
  if (ns) {
    const place = /^(?:be|appear|show up|be shown|be listed|be displayed|be visible|be there|be present|exist|show|display|remain|stay|be left|be added)\b ?(.*)$/.exec(pred);
    if (place) {
      const complement = stripTrailing(place[1]);
      const where = /^(?:in|on|inside|within|under|at) (?:the |my )?(.+)$/.exec(complement);
      if (where || !complement || /^(?:visible|shown|listed|displayed|there|present|left|remaining|showing|returned|sent|sent back|received|fetched|found|included|loaded|retrieved|given|given back|delivered|posted|created|queued)$/.test(complement)) {
        let op = counted.op;
        if (neg) op = CMP_FLIP[op];
        return [exp('count', { target: makeTarget(where ? `${ns[3]} in ${where[1]}` : ns[3]), op, value: Number(ns[2]), literal: ns[1] ? undefined : `${ns[2]} ${ns[3]}` })];
      }
    }
  }

  // Navigation: "I should be on the checkout page", "it should take me to the cart"
  const go = takeVerb(pred, ['goto']);
  if (go && go.rest && (isPerson || isPage || /\b(?:take|bring|send|redirect|navigate|lead|route|land|drop|move)\b/.test(go.verb))) {
    const dest = /^(?:the |this |that )?(?:page|screen|site|app|website|view|tab|window)$/.test(stripTrailing(go.rest)) && !/^stay|^remain|^still/.test(go.verb) ? '' : pagePhrase(go.rest);
    if (/^(?:same|current|this|that)(?: page| screen)?$|^here$|^where i (?:am|was)$/.test(dest) || /^(?:the )?(?:same|current|this) (?:page|screen)/.test(go.rest)) {
      return [exp('url', { op: neg ? 'changed' : 'unchanged' })];
    }
    if (dest) {
      const literal = /^(?:\/|https?:)/.test(dest);
      return [exp('url', { op: literal ? 'contains' : 'on', value: restoreQuotes(dest, env.quotes), negated: neg || undefined })];
    }
  }
  if ((isPage || isPerson) && /^(?:reload|refresh|navigate|redirect|leave|navigate away|go anywhere|go elsewhere|move away|change pages?|jump)\b/.test(pred)) {
    return [exp('url', { op: neg ? 'unchanged' : 'changed', reload: /^(?:reload|refresh)/.test(pred) || undefined })];
  }
  if (isPage && /^(?:change|update|move|be different|be affected)$/.test(stripTrailing(pred)) && neg) return [exp('activity', { op: 'nothing' })];
  if (isPage && takeVerb(pred, ['same']) && !neg) return [exp('activity', { op: 'nothing' })];

  // "I should (not) be able to click pay"
  const able = /^be (?:able|allowed|permitted) to (.+)$/.exec(pred);
  if (able && (isPerson || isPage)) {
    const act = new RegExp(`^(${ACTION_VERBS.join('|')})(?:(?: on| into| in| the)* (.+))?$`).exec(stripTrailing(able[1]));
    if (act) {
      // "click the checkout button" names the control; "pay" or "add to cart" *is* the control.
      const pointing = /^(?:double click|right click|click|press|tap|hit|push|select|choose|pick|type|enter|input|fill|fill in|fill out|write|open|close|check|uncheck|tick|untick|toggle|switch|hover|focus|scroll|edit|change|update|clear)$/.test(act[1]);
      const phrase = act[2] ? (pointing ? act[2] : `${act[1]} ${act[2]}`) : act[1];
      return [exp('state', { target: makeTarget(phrase), op: neg ? 'disabled' : 'enabled', via: act[1] })];
    }
    return [note(clause, 'could not tell which element this is about')];
  }

  // "The response should be an error", "it should be a failure"
  if (/^(?:it|this|that|the (?:response|result|reply|answer|request|call|api))$/.test(subj) && /^be (?:an? )?(?:error|failure|error response|failure response)$/.test(stripTrailing(pred))) {
    return [exp('exists', { op: neg ? 'absent' : 'present', target: makeTarget('error'), inResponse: HEARD.wire || undefined })];
  }
  // "The token should be in the response", "the password should not be in the body"
  if (HEARD.wire && subj && !isPage && !isPerson && /^(?:be|appear|show up|be present|be included) (?:in|on|inside|within|part of) (?:the |this )?(?:response|response body|body|payload|result|reply|output|json|returned (?:data|object))$/.test(stripTrailing(pred))) {
    return [exp('exists', { op: neg ? 'absent' : 'present', target: { ...makeTarget(subj), article: true } })];
  }
  // "It should return 3 users", "the api should return an error", "it should give back the token"
  if (isPage || isPerson || /^(?:the )?(?:response|request|api|endpoint|call|server|backend|service|query)$/.test(subj)) {
    const back = /^(?:return|give back|send back|hand back|respond with|reply with|answer with|come back with|produce|yield|output|give me|give us)\b ?(?:back )?(.+)$/.exec(pred);
    if (back) {
      const rest = stripTrailing(back[1]);
      if (/^(?:nothing|no (?:content|body|data)|an? empty (?:response|body|object|payload))$/.test(rest)) return [exp('state', { target: makeTarget('response'), op: neg ? 'filled' : 'empty', word: 'empty', not: neg || undefined })];
      if (/^(?:ok|okay|success|successfully|fine|a success|an ok)(?: response| status| result)?$/.test(rest)) return [exp('outcome', { op: neg ? 'failure' : 'success' })];
      if (/^(?:an? )?empty (?:list|array|collection|set|result set|results?)$|^no (?:results|items|records|entries|rows)$/.test(rest)) return [exp('count', { target: makeTarget('results'), op: neg ? 'gt' : 'eq', value: 0 })];
      const o = parseObject(back[1], neg, env);
      // "It should return an error" is about the answer itself, not about a call it made that failed.
      if (o && o.kind === 'exists' && o.target && o.target.kindOf) o.inResponse = true;
      if (o) return [o];
    }
  }
  // "The bot should reply", "it should answer in the thread": a message goes out.
  if (HEARD.wire && (isPage || isPerson)) {
    const says = /^(.*?),? (?:saying|that says|which says|with the (?:text|message|words?)) (.+)$/.exec(stripTrailingForValue(pred));
    const act = says ? says[1] : stripTrailing(pred);
    if (/^(?:reply|write back|answer back|message back|post back|post a reply|send a reply|say something)(?: back)?(?: (?:in|on|to) (?:the |a )?(?:thread|channel|chat|conversation|user|customer|me|them))?$/.test(act)) {
      return [exp('exists', { op: neg ? 'absent' : 'present', target: makeTarget('message'), text: says ? restoreQuotes(says[2], env.quotes) : undefined, quoted: (says && /^qzq\d+qzq$/.test(says[2])) || undefined })];
    }
    // "It should respond saying user not found": those words, wherever the service put them.
    if (says && /^(?:respond|answer)$/.test(act)) return [exp('exists', { op: neg ? 'absent' : 'present', text: restoreQuotes(says[2], env.quotes), quoted: /^qzq\d+qzq$/.test(says[2]) || undefined })];
  }
  // "It should respond": it answers, and the answer is not a failure.
  if (HEARD.wireOnly && isPage && /^(?:respond|answer)$/.test(stripTrailing(pred))) return [exp('outcome', { op: neg ? 'failure' : 'success' })];
  // "It should send an email", "it should post a message to the orders channel", "it should open a dialog"
  if (isPage || isPerson) {
    const made = /^(?:send|post|publish|deliver|push|dispatch|emit|fire|queue|enqueue|schedule|write|raise|open|trigger|leave|drop|create|make|add) (?:out |off )?((?:a|an|the|one|some|no|another|\d+) .+)$/.exec(stripTrailing(pred));
    if (made) {
      const o = parseObject(made[1], neg, env);
      if (o && (o.kind === 'exists' || o.kind === 'count') && (HEARD.wire || (o.target && o.target.kindOf))) {
        if (HEARD.wire && o.target && !o.target.kindOf) o.sentOut = true;
        return [o];
      }
    }
    // "It should email the customer", "it should notify the kitchen"
    const did = HEARD.wire ? /^(email|message|notify|text|sms|dm|alert|charge|refund|page) (?!me\b|us\b)(.+)$/.exec(stripTrailing(pred)) : null;
    const money = did && /^(?:charge|refund)$/.test(did[1]) ? parseValue(did[2].replace(/^(?:the (?:card|customer|user) )/, ''), env) : null;
    if (money && money.type === 'number') return [exp('text', { target: makeTarget(`${did[1]} amount`), op: neg ? CMP_FLIP[money.op] : money.op, value: money.value, value2: money.value2, unit: money.unit, valueType: 'number' })];
    if (did && !mentionsPeer(did[2])) {
      const noun = { __proto__: null, email: 'email', message: 'message', notify: 'notification', text: 'sms', sms: 'sms', dm: 'message', alert: 'alert', charge: 'charge', refund: 'refund', page: 'alert' }[did[1]];
      const t = makeTarget(`${noun} ${did[2].replace(ARTICLE, '')}`);
      return [exp('exists', { op: neg ? 'absent' : 'present', target: t })];
    }
  }

  // "I should see ...", "there should be ..."
  if (isPerson) {
    const see = takeVerb(pred, ['see']);
    if (see && see.rest) {
      const got = /^(?:get|receive|be given|be getting)$/.test(see.verb);
      const o = parseObject(/^(?:get|receive|have)$/.test(see.verb) ? stripTrailing(see.rest).replace(/ back$/, '') : see.rest, neg, env);
      if (o && got && o.kind === 'exists' && o.target && o.target.kindOf) o.inResponse = true;
      if (o) return [o];
    }
    const outcomeP = takeVerb(pred, ['succeed', 'fail']);
    if (outcomeP) return [exp('outcome', { op: (outcomeP.cls === 'succeed') !== neg ? 'success' : 'failure' })];
  }
  if (isThere) {
    const m = /^(?:be|exist|appear|show up|come up)\b ?(.*)$/.exec(pred);
    if (m && m[1]) {
      // "there should be an error under the email field"
      const o = parseObject(m[1], neg, env);
      if (o) return [o];
    }
  }

  // "this should be the checkout page", "it is the settings page": where you are.
  if (/^(?:this|it|that|here)$/.test(subj)) {
    const pg = /^be (?:on |at )?(?:the |a |an |my |our )?(.+?) (?:page|screen|view)$/.exec(stripTrailing(pred));
    if (pg && !/^(?:same|current|right|wrong|correct|next|previous|last|first|new|whole|entire)$/.test(pg[1])) {
      return [exp('url', { op: 'on', value: restoreQuotes(pg[1], env.quotes), negated: neg || undefined })];
    }
  }

  // From here on the subject names something on the page (or is "it"/"this").
  const target = isPage && subj !== 'it' ? null : makeTarget(subj || 'it');
  const subjIsPage = isPage;

  if (!subj && !isPerson) return [note(clause, 'no subject')];

  // Vague predicates
  if (VAGUE_WORDS.test(pred)) {
    return [note(clause, 'too vague to check automatically - say what should be visible, enabled, or equal to what')];
  }

  // "should go from 12 to 11", "should change from Active to Suspended"
  const span = /^(?:go|change|update|move|drop|rise|increase|decrease|jump|fall|switch|grow|shrink|be updated|be changed|be reduced|be increased|turn) from (.+?) to (.+)$/.exec(stripTrailing(pred));
  if (span && !subjIsPage) {
    const from = parseValue(span[1], env);
    const to = parseValue(span[2], env);
    if (from && to && from.type !== 'empty' && to.type !== 'empty') {
      return [exp('change', { target: target || makeTarget('it'), op: neg ? 'notFromTo' : 'fromTo', from: from.value, to: to.value, valueType: from.type === 'number' && to.type === 'number' ? 'number' : 'string' })];
    }
  }

  // Change over time
  for (const cls of ['same', 'increase', 'decrease', 'change']) {
    const v = takeVerb(pred, [cls]);
    if (!v) continue;
    const by = new RegExp(`^by (${NUM})(?: ?(${UNIT}))?$`).exec(stripTrailing(v.rest));
    const to = new RegExp(`^to (${NUM})(?: ?(${UNIT}))?$`).exec(stripTrailing(v.rest));
    if (to) return [exp('text', { target: target || makeTarget('it'), op: 'eq', value: Number(to[1]), unit: normaliseUnit(to[2]), valueType: 'number' })];
    if (!by && !onlyAdverbs(v.rest) && cls !== 'same') break; // "change to X" etc. handled as text below
    if (subjIsPage && (cls === 'same' || cls === 'change')) {
      return [exp('activity', { op: (cls === 'same') !== neg ? 'nothing' : 'something' })];
    }
    let op = cls === 'same' ? 'unchanged' : cls === 'change' ? 'changed' : cls;
    if (neg) op = { unchanged: 'changed', changed: 'unchanged', increase: 'notIncrease', decrease: 'notDecrease' }[op];
    return [exp('change', { target: target || makeTarget('it'), op, by: by ? Number(by[1]) : undefined })];
  }

  // "A message should be sent to the orders channel", "the token should be returned", "an email
  // should be queued": something comes into being. On a page only for the kinds of thing that
  // are sent ("a notification should be sent"); with a service in the recording, for anything.
  if (!subjIsPage && target) {
    // What it should say may come last: "... should be posted to the orders channel saying new order".
    const sayTail = /^(.*?),? (?:saying|that says|which says|that reads|reading|with the (?:text|message|words?)) (.+)$/.exec(stripTrailingForValue(pred));
    const sentPred = sayTail ? sayTail[1] : stripTrailing(pred);
    const sent = /^(?:(?:be|get) (sent|posted|delivered|published|dispatched|emitted|queued|enqueued|scheduled|received|pushed|fired|triggered|raised|issued|returned|included|provided|added|created|made|recorded|written|placed|opened)(?: out)?|go out|be on its way)(?: (?:to|in|into|on|for) (.+))?$/.exec(sentPred);
    if (sent) {
      // "A message saying new order should be posted ...": what it says is part of the check.
      const subjSay = /^(.*?),? (?:saying|that says|which says|that reads|reading|with the (?:text|message|words?)) (.+)$/.exec(subj);
      if (subjSay && !sayTail) {
        const named = makeTarget(subjSay[1]);
        const where = sent[2] && !/^(?:the )?(?:response|body|payload|result|reply|output)$/.test(sent[2]) ? makeTarget(`${subjSay[1]} to ${sent[2]}`) : named;
        if (HEARD.wire || named.kindOf) {
          return [exp('exists', { op: neg ? 'absent' : 'present', target: where, text: restoreQuotes(subjSay[2], env.quotes), quoted: /^qzq\d+qzq$/.test(subjSay[2]) || undefined, sentOut: HEARD.wire && !where.kindOf ? true : undefined })];
        }
      }
      const verb = sent[1] || 'sent';
      const back = /^(?:returned|included|provided)$/.test(verb);                    // in the answer
      const made = /^(?:added|created|made|recorded|written|placed|opened)$/.test(verb);
      const indefinite = /^(?:a|an|one|some|another|no) /.test(subj);
      const sendable = Boolean(target.kindOf) || SENDABLE.test((target.head || target.phrase).split(' ').pop());
      // "The status should be delivered" says what the status is; "an email should be delivered" that one went out.
      const meant = target.kindOf ? (HEARD.wire || /^(?:sent|posted|delivered|published|dispatched|emitted|pushed|raised|issued)$/.test(verb))
        : HEARD.wire && (back || (made ? indefinite : (indefinite || sendable)));
      if (meant) {
        const t = sent[2] && !/^(?:the )?(?:response|body|payload|result|reply|output)$/.test(sent[2]) ? makeTarget(`${subj} to ${sent[2]}`) : target;
        const words = sayTail ? restoreQuotes(sayTail[2], env.quotes) : undefined;
        return [exp('exists', { op: neg ? 'absent' : 'present', target: t, text: words, quoted: (sayTail && /^qzq\d+qzq$/.test(sayTail[2])) || undefined, sentOut: HEARD.wire && !back && !t.kindOf ? true : undefined })];
      }
    }
  }

  // Disappear / appear
  const dis = takeVerb(pred, ['disappear']);
  if (dis && (onlyAdverbs(dis.rest) || /^(?:after|when|once|on|by|in|within|automatically)\b/.test(dis.rest))) {
    if (subjIsPage) return [note(clause, 'could not tell which element this is about')];
    // "should close", "should be closed", "should collapse": a state, which for anything that
    // cannot say whether it is open means it is no longer on the page.
    const shut = /^(?:be closed|get closed|close|close itself|close automatically|auto close)$/.test(dis.verb) ? 'closed' : /^collapse$/.test(dis.verb) ? 'collapsed' : null;
    if (shut) return [exp('state', { target, op: neg ? STATE_OPPOSITE[shut] : shut, word: shut, not: neg || undefined })];
    return [exp('exists', { op: neg ? 'present' : 'gone', target })];
  }
  const app = takeVerb(pred, ['appear']);
  const SAYING = /^(?:saying|that says|which says|reading|stating|telling me|with (?:the )?(?:text|message|label|title|words?)) (.+)$/;
  if (app && !subjIsPage && (onlyAdverbs(app.rest) || SAYING.test(app.rest) || /^(?:after|when|once|on|by|in|within|automatically|at(?! least| most)|under|below|above|next)\b/.test(app.rest))) {
    const saying = app.rest ? SAYING.exec(app.rest) : null;
    const opened = saying ? null : /^(?:be open|be opened|open up|open)$/.test(app.verb) ? 'open' : /^expand$/.test(app.verb) ? 'expanded' : null;
    if (opened) return [exp('state', { target, op: neg ? STATE_OPPOSITE[opened] : opened, word: opened, not: neg || undefined })];
    return [exp('exists', { op: neg ? 'absent' : 'present', target, text: saying ? restoreQuotes(saying[1], env.quotes) : undefined })];
  }

  // Outcomes: "the payment should fail", "the order should go through"
  const outcome = takeVerb(pred, ['fail', 'succeed']);
  if (outcome && (onlyAdverbs(outcome.rest) || /^(?:with|because|when|if|and)\b/.test(outcome.rest))) {
    const withError = /^with (?:a |an |the )?(.+)$/.exec(outcome.rest || '');
    const success = (outcome.cls === 'succeed') !== neg;
    const out = [exp('outcome', { op: success ? 'success' : 'failure', about: subjIsPage ? undefined : subj })];
    const reason = withError ? /^(?:error |failure )?(?:message|text|reason|error|code)(?: saying| of| that says)? (.+)$/.exec(withError[1]) : null;
    if (reason && !success) out.push(exp('exists', { op: 'present', target: makeTarget('error'), text: restoreQuotes(stripTrailingForValue(reason[1]), env.quotes), inResponse: HEARD.wire || undefined }));
    else if (withError && splitKind(withError[1])) out.push(exp('exists', { op: 'present', target: makeTarget(stripTrailing(withError[1])) }));
    return out;
  }

  // "X should say/show/contain/have V"
  const say = takeVerb(pred, ['say']);
  if (say && say.rest) {
    const r = parseSayComplement(target, say.verb, say.rest, neg, env, subjIsPage);
    if (r) {
      if (r.kind === 'text' && subjIsPage) {
        // "it should say order placed": "it" is the app, so look for that text anywhere on the page.
        // "it should say 2" is too loose for that; it means the thing just used or pointed at.
        if (r.valueType === 'string') {
          return [exp('exists', { op: /^(?:ne|notContains)$/.test(r.op) ? 'absent' : 'present', text: String(r.value), textAlt: r.valueAlt, target: null, quoted: r.quoted })];
        }
        r.target = makeTarget('it');
      }
      return [r];
    }
  }

  // "X should be/stay/remain ..."
  const be = takeVerb(pred, ['be']);
  if (be && be.rest) {
    if (subjIsPage && subj !== 'it') {
      const o = parseObject(be.rest, neg, env);
      if (o && o.kind === 'exists' && (o.target?.kindOf || o.text)) return [o];
    }
    const r = parseBeComplement(target || makeTarget('it'), be.rest, neg, env);
    if (r) {
      if (r.kind === 'note') return [note(clause, r.why)];
      return [r];
    }
  }

  // Bare "should appear" for page-ish subjects is meaningless; everything else is a note.
  return [note(clause, 'could not turn this into a check')];
}

/** No modal and no verb: "cart count 2", "pay button disabled", "no error", "error toast". */
function parseElliptical(clauseIn, env) {
  let c = stripTrailing(clauseIn.trim());
  if (!c) return [];

  const consoleExp = parseConsole(c);
  if (consoleExp) return [consoleExp];
  const net = parseNetwork(c, env);
  if (net) return [net];

  if (/^(?:nothing|no change|no changes|nothing happens|nothing changes)$/.test(c)) return [exp('activity', { op: 'nothing' })];

  // "an error saying first name is required": a message and its words, before anything else
  // gets a chance to read "required" as a state.
  const message = splitSaying(c);
  if (message && splitKind(message.head.replace(ARTICLE, ''))) {
    const o = parseObject(c, false, env);
    if (o) return [o];
  }

  if (SAYS_NONE.test(c)) return [exp('exists', { op: 'present', text: restoreQuotes(c, env.quotes), target: null })];
  const no = /^(?:no|zero|not|without|not any|not a|not an|never) (.+)$/.exec(c);
  if (no) {
    const o = parseObject(no[1], true, env);
    if (o) return [o];
  }

  // "on the checkout page", "checkout page"
  const onPage = /^(?:on|at|in) (?:the |my )?(.+?) (?:page|screen|view|route)$/.exec(c) || /^(?:the |my )?(.+?) (?:page|screen)$/.exec(c);
  if (onPage) return [exp('url', { op: 'on', value: onPage[1] })];

  // "2 items in the cart"
  const cnt = takeCount(c);
  if (cnt) return [exp('count', { target: makeTarget(cnt.noun), op: cnt.op, value: cnt.value, literal: cnt.bound ? undefined : `${cnt.value} ${cnt.noun}` })];

  // "cart count 2", "total 300 rupees", "total = 300"
  const tv = new RegExp(`^(.+?) (?:=|==|equals?|as|to|at)? ?(${NUM})(?: ?(${UNIT}))?$`).exec(c);
  if (tv && contentTokens(tv[1]).length) {
    return [exp('text', { target: makeTarget(tv[1]), op: 'eq', value: Number(tv[2]), unit: normaliseUnit(tv[3]), valueType: 'number' })];
  }

  // "pay button disabled", "terms checkbox not checked", "modal closed"
  const words = c.split(' ');
  for (let k = Math.min(4, words.length - 1); k >= 1; k--) {
    const suffix = words.slice(-k).join(' ');
    let prefix = words.slice(0, -k).join(' ');
    let state = lookupState(suffix);
    if (!state) continue;
    let negated = false;
    if (/ not$/.test(' ' + prefix)) { state = STATE_OPPOSITE[state]; prefix = prefix.replace(/ ?not$/, ''); negated = true; }
    if (!contentTokens(prefix).length && !DEICTIC_ALONE.test(prefix)) continue;
    const t = makeTarget(prefix);
    if (state === 'visible') return [exp('exists', { op: 'present', target: t })];
    if (state === 'hidden') return [exp('exists', { op: 'gone', target: t })];
    return [exp('state', { target: t, op: state, word: suffix, not: negated || undefined })];
  }
  const unchanged = /^(.+?) (?:unchanged|the same|same|untouched)$/.exec(c);
  if (unchanged) return [exp('change', { target: makeTarget(unchanged[1]), op: 'unchanged' })];

  const quoted = /^qzq(\d+)qzq$/.exec(c);
  if (quoted) return [exp('exists', { op: 'present', text: env.quotes[Number(quoted[1])], target: null, quoted: true })];

  // "an error", "success toast", "the cart drawer"
  const o = parseObject(c, false, env);
  if (o && o.kind === 'exists') {
    const t = o.target;
    if (o.text || t?.kindOf) return [o];
    if (t && t.tokens.length && t.tokens.length <= 4 && env.explicit) return [{ ...o, weak: true }];
  }
  return [note(clauseIn, 'could not turn this into a check')];
}

function parseClause(clauseIn, env) {
  const { s: stripped, stripped: hadLeadIn } = stripLeadIns(clauseIn);
  const { s, mood } = canonicalize(stripped);
  const clauseEnv = { ...env, explicit: env.explicit || hadLeadIn };
  let out;
  if (/(?:^| )should /.test(s + ' ')) out = parseShould(s, clauseEnv);
  else out = parseElliptical(s, clauseEnv);
  for (const e of out) {
    if (e.kind === 'note' && !e.text) e.text = clauseIn;
    e.mood = e.mood || mood;
    e.source = clauseIn;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Sentence level: conditions ("when I click pay, ..."), contrasts, conjunctions
// ---------------------------------------------------------------------------

const COND_KW = '(?:when|whenever|once|after|as soon as|if|upon|on|while|every time|each time|the moment|by)';
// "deleting", "choosing", "getting": how a verb is written with -ing.
const gerundOf = (v) => (/[^aeiou]e$/.test(v) || /ue$/.test(v) ? v.slice(0, -1) : /^(?:get|put|run|hit|dm|tap|drag|drop|submit|log|scan)$/.test(v) ? v + v.slice(-1) : v) + 'ing';
// "placed", "submitted", "applied", and the ones that follow no rule.
const IRREGULAR_PP = { __proto__: null, send: ['sent'], pay: ['paid'], buy: ['bought'], choose: ['chosen'], write: ['written'], hit: ['hit'], put: ['put'], run: ['run'], read: ['read'], get: ['got', 'gotten'], leave: ['left'], go: ['gone'], pick: ['picked'] };
function participlesOf(v) {
  if (IRREGULAR_PP[v]) return IRREGULAR_PP[v];
  if (/e$/.test(v)) return [v + 'd'];
  if (/[^aeiou]y$/.test(v)) return [v.slice(0, -1) + 'ied'];
  // "submitted", and "cancelled" or "canceled": a final consonant is doubled or not.
  if (/[aeiou][bdglmnprt]$/.test(v) && !/[aeiou]{2}[bdglmnprt]$/.test(v)) return [v + 'ed', v + v.slice(-1) + 'ed'];
  return [v + 'ed'];
}
const E_GERUNDS = ACTION_VERBS.filter((v) => gerundOf(v) !== v + 'ing' && !v.includes(' ')).map(gerundOf).join('|');
const COND_START = new RegExp(`^(${COND_KW}) ((?:i|we|you|the user|user|someone) )?(?:(?:have|has|had) )?((?:${ACTION_VERBS.join('|')})(?:ed|d|ing|s|es|ping|ting|ging)?|${E_GERUNDS})\\b`);

// With a service in the recording: "when I post an order", "after creating a user", "once I mention the bot".
const WIRE_VERB_RX = [...new Set(WIRE_VERBS)].join('|');
const WIRE_GERUND_RX = [...new Set(WIRE_VERBS)].map(gerundOf).join('|');
const COND_START_WIRE = new RegExp(`^(${COND_KW}) (?:((?:i|we|you|the user|user|someone|the client|the tester) )(?:(?:have|has|had|just) )?((?:${WIRE_VERB_RX})(?:ed|d|s|es)?)|()(${WIRE_GERUND_RX}))\\b`);
const COND_TAIL_WIRE = new RegExp(`^(.*\\bshould\\b.*?),? (${COND_KW}) (?:((?:i|we|you|the user|user|someone) )(?:(?:have|has|had|just) )?((?:${WIRE_VERB_RX})(?:ed|d|s|es)?)|()(${WIRE_GERUND_RX}))\\b (.+)$`);
const ALL_VERBS = [...ACTION_VERBS, ...WIRE_VERBS];

// "When the order is placed", "once the form has been submitted": the same condition, said of
// the thing instead of the person. Words that describe how something is ("checked", "closed",
// "selected") are a state to be looked at, not an action to wait for.
const STATE_NOT_ACTION = /^(?:checked|unchecked|ticked|unticked|selected|closed|opened|filled|cleared|focused|hovered|toggled|switched|left|gone|read|run|put|hit)$/;
const passiveMap = (verbs) => {
  const map = new Map();
  for (const v of verbs) if (!v.includes(' ')) for (const pp of participlesOf(v)) if (!STATE_NOT_ACTION.test(pp) && !map.has(pp)) map.set(pp, v);
  return map;
};
const PASSIVE_PAGE = passiveMap(ACTION_VERBS);
const PASSIVE_WIRE = passiveMap(ALL_VERBS);
const passiveRx = (map) => new RegExp(`^(${COND_KW}) ((?:the|a|an|my|our|this|that|each|every|any|some|one|another) .+?|\\w+) (?:(is|are|gets|get|is being|are being)|(has been|have been|was|were|got)) (${[...map.keys()].join('|')})\\b ?(.*)$`);
const PASSIVE_RX_PAGE = passiveRx(PASSIVE_PAGE);
const PASSIVE_RX_WIRE = passiveRx(PASSIVE_WIRE);

// "When the cart is empty", "if the user is an admin": not something to wait for but something
// that has to be so. It is checked first, and what follows is only judged if it holds.
const STATE_COND = /^(when|whenever|if|once|while|as long as|given that|given|assuming that|assuming|provided that|provided|in case|unless) (.+)$/;
const STATE_VERB = /\b(?:is|are|was|were|has|have|shows?|says?|contains?|equals?|reads?|exists?|isn't|aren't|is not|are not|does not|doesn't|there is|there are)\b/;

/** Where the main clause begins in "…condition… the total should be 300": at a comma, or at the last thing that could be its subject. */
function mainClauseAt(text) {
  const modal = MODAL_RX.exec(text);
  const comma = text.search(/,\s*(?:then\s+)?/);
  if (comma !== -1 && (!modal || comma < modal.index)) return comma;
  if (!modal) return -1;
  const before = text.slice(0, modal.index);
  const starters = [...before.matchAll(/(?:^|\s)(?:then |and )?(?=(?:i|we|it|there|this|that|nothing|everything|the|a|an|my|no|these|those|its|their|every|each|all) )/g)];
  return starters.length ? starters[starters.length - 1].index : -1;
}

/**
 * Does this read as a condition? "On clicking pay" and "after I click pay" do. "On type query"
 * and "by order id" are a preposition and a noun: with those words an action is a gerund.
 */
function plausibleCond(keyword, subject, verbForm) {
  if (/^(?:on|upon|by)$/.test(keyword)) return /ing$/.test(verbForm);
  if (/^(?:after|while)$/.test(keyword)) return Boolean(subject) || /(?:ing|ed)$/.test(verbForm);
  return true;
}

/**
 * Split "when I click pay, it should show an error" into the condition and the main clause.
 * Returns { cond: { keyword, tense, phrase } | null, main }.
 */
function extractCondition(sentence) {
  let m = COND_START.exec(sentence);
  if (m && !plausibleCond(m[1], m[2], m[3])) m = null;
  if (!m && HEARD.wire) {
    const w = COND_START_WIRE.exec(sentence);
    if (w) m = Object.assign([w[0], w[1], w[2] ?? w[4], w[3] ?? w[5]], { index: w.index });
    if (m && !plausibleCond(m[1], m[2], m[3])) m = null;
  }
  if (!m) {
    // Trailing form: "it should show an error when I click pay"
    // Free-text values ("it should say click here when ready") must not be cut in half.
    const tail = new RegExp(`^(.*\\bshould\\b.*?),? (${COND_KW}) ((?:i|we|you|the user|user) )?(?:(?:have|has|had) )?((?:${ACTION_VERBS.join('|')})(?:ed|d|ing|s)?)\\b (.+)$`).exec(sentence);
    const place = tail && /^(?:on|at|in)$/.test(tail[2]) && /^(?:page|screen|view|form|section|tab|panel|field|button|link|modal|dialog|menu|box|bar|area|window)\b/.test(tail[5]);
    if (tail && !place && plausibleCond(tail[2], tail[3], tail[4]) && !/\bshould (?:not )?(?:say|read|state|mention|print|tell)\b/.test(tail[1])) {
      return { cond: buildCond(tail[2], tail[4], tail[5]), main: tail[1].trim() };
    }
    // "It should return 201 when I post an order"
    const w = HEARD.wire && !tail ? COND_TAIL_WIRE.exec(sentence) : null;
    if (w && plausibleCond(w[2], w[3] ?? w[5], w[4] ?? w[6]) && !/\bshould (?:not )?(?:say|read|state|mention|print|tell)\b/.test(w[1])) {
      return { cond: buildCond(w[2], w[4] ?? w[6], w[7]), main: w[1].trim() };
    }
    // "When the order is placed, a message should be sent": the action, said of the thing it is done to.
    const p = (HEARD.wire ? PASSIVE_RX_WIRE : PASSIVE_RX_PAGE).exec(sentence);
    if (p && !MODAL_RX.test(p[2]) && p[6]) {
      const at = mainClauseAt(p[6]);
      const main = (at === -1 ? '' : p[6].slice(at)).replace(/^[,\s]+(?:then\s+)?/, '').replace(/^(?:then|and) /, '').trim();
      if (main && hasModal(main)) {
        const rest = at > 0 ? p[6].slice(0, at).trim() : '';
        const object = `${p[2]}${rest ? ` ${rest}` : ''}`;
        const verb = (HEARD.wire ? PASSIVE_WIRE : PASSIVE_PAGE).get(p[5]);
        return { cond: { keyword: p[1], tense: p[4] ? 'past' : 'present', verb, phrase: squash(object.replace(/^(?:the|a|an|my|our) /, '')), tokens: contentTokens(object), passive: true }, main };
      }
    }
    // "When the cart is empty, the button should be disabled": a state that has to hold.
    const st = STATE_COND.exec(sentence);
    if (st) {
      const at = mainClauseAt(st[2]);
      const clause = at > 0 ? st[2].slice(0, at).trim().replace(/,$/, '') : '';
      const main = at > 0 ? st[2].slice(at).replace(/^[,\s]+(?:then\s+)?/, '').replace(/^(?:then|and) /, '').trim() : '';
      if (clause && main && hasModal(main) && !hasModal(clause) && STATE_VERB.test(clause) && clause.split(' ').length >= 3) {
        return { cond: null, when: { text: clause, negated: st[1] === 'unless' || undefined }, main };
      }
    }
    return { cond: null, main: sentence };
  }
  const afterVerb = sentence.slice(m[0].length);
  let boundary = -1;
  const comma = afterVerb.search(/,\s*(?:then\s+)?/);
  const modal = MODAL_RX.exec(afterVerb);
  if (comma !== -1 && (!modal || comma < modal.index)) boundary = comma;
  else if (modal) {
    // No comma: the main clause starts at the last subject-starter before the modal.
    const before = afterVerb.slice(0, modal.index);
    const starters = [...before.matchAll(/(?:^|\s)(?:then |and )?(?=(?:i|we|it|there|this|that|nothing|everything|the|a|an|my|no|these|those) )/g)];
    if (starters.length) boundary = starters[starters.length - 1].index;
  }
  if (boundary === -1) return { cond: null, main: sentence };
  const condRest = afterVerb.slice(0, boundary).trim();
  const main = afterVerb.slice(boundary).replace(/^[,\s]+(?:then\s+)?/, '').replace(/^(?:then|and) /, '').trim();
  if (!main) return { cond: null, main: sentence };
  return { cond: buildCond(m[1], m[3], condRest), main };
}

function buildCond(keyword, verbForm, rest) {
  const past = /(?:ed|d)$/.test(verbForm) && !ALL_VERBS.includes(verbForm);
  const gerund = /ing$/.test(verbForm);
  let tense = 'present';
  if (past || (gerund && /^(?:after|upon|on|by)$/.test(keyword))) tense = 'past';
  const base = ALL_VERBS.find((v) => verbForm === v) || ALL_VERBS.find((v) => verbForm === gerundOf(v) || verbForm.startsWith(v.replace(/e$/, ''))) || verbForm;
  return { keyword, tense, verb: base, phrase: squash(rest.replace(/^(?:on|the|in|into|at|to) /, '')), tokens: contentTokens(rest) };
}

// A fragment that starts with a verb continues the previous clause: "... and say hello".
const PRED_START = new RegExp(`^(?:not |no longer |never |still |also )*(?:${[...V.be, ...V.say, ...V.appear, ...V.disappear, ...V.increase, ...V.decrease, ...V.same, ...V.change, ...V.goto, ...V.see, ...V.fail, ...V.succeed].sort((a, b) => b.length - a.length).join('|')})\\b`);

const NOT_TAIL = /^(.*?)(?:,| and| but)? (?:instead of|rather than|and not|but not|as opposed to) (.+)$/;
const COMMA_NOT_TAIL = /^(.*?), not (.+)$/;
const BARE_NOT_TAIL = /^(.*?[a-z0-9]) not (.+)$/;
const VERBAL_BEFORE_NOT = /\b(?:should|do|does|did|is|are|was|were|can|could|will|would|must|be|may|might|has|have|had|am|or|if|but|and|been|being|shall)$/;

// Words after which "not ..." is part of what the page should say: "an error saying not a valid
// coupon", "the status should say not found".
const QUOTING_BEFORE_NOT = /\b(?:saying|says?|said|reading|reads?|stating|states?|showing|shows?|displaying|displays?|containing|contains?|mentioning|mentions?|telling me|text|message|label|title|words?|heading|caption|like)$/;

function splitNotTail(sentence) {
  let m = NOT_TAIL.exec(sentence) || COMMA_NOT_TAIL.exec(sentence);
  // "Should return not found", "should be not modified": the name of a status.
  if (!m && /\b(?:return|returns|get|gets|receive|respond with|reply with|give|be|as|with|back) (?:a |an |the )?(?:method )?not (?:found|modified|acceptable|implemented|allowed)\b/.test(sentence)) return null;
  if (!m && / not (?:found|modified|acceptable|implemented|allowed|available|supported|authorized|authorised|permitted|valid|set|defined)$/.test(stripTrailing(sentence))) return null;
  if (!m) {
    const b = BARE_NOT_TAIL.exec(sentence);
    const quoting = b && /\b(?:saying|says?|said|reading|reads?|stating|states?|that says|which says|telling me|with the (?:text|message|words?))\b[^,]*$/.test(b[1]);
    if (b && !quoting && !VERBAL_BEFORE_NOT.test(b[1]) && !QUOTING_BEFORE_NOT.test(b[1]) && b[2].split(' ').length <= 4 && !hasModal(b[2])) m = b;
  }
  if (!m || !m[1].trim() || !m[2].trim()) return null;
  if (hasModal(m[2])) return null;
  // "visible and not disabled" continues the predicate; it is not "X instead of Y".
  const tail = m[2].trim();
  if (lookupState(stripTrailing(tail)) || PRED_START.test(tail)) return null;
  return { main: m[1].trim(), tail };
}

const DOING = /^(?:(?:okay|ok|so|now|again|then|here|and) )*(?:i|we) (?:am|was|were|have|had|will|did|just|clicked|pressed|added|opened|tried|checked|went)\b/;
const INDICATIVE_VERB = new RegExp(`\\b(?:is|are|was|were|does|did|has|have|${Object.keys(THIRD_PERSON).join('|')})\\b`);

/**
 * Split a sentence into clauses. Each clause is { text, inherit?, bare?, observation? }:
 *   inherit      - a predicate with no subject ("... and enabled"); takes the previous subject
 *   observation  - what the speaker saw, stated before what they expected ("it shows 1, it should be 2")
 */
function splitConjunctions(sentence) {
  const raw = sentence.split(/(\s*(?:,\s*and\s+also|,\s*and\s+then|,\s*and|,\s*also|,\s*but|;|,|\band also\b|\band then\b|\band\b|\balso\b|\bplus\b|\bas well as\b|\bbut\b)\s*)/);
  const pieces = [];
  const joinOf = new Map();
  for (let i = 0; i < raw.length; i += 2) {
    const p = raw[i].trim();
    if (!p) continue;
    pieces.push(p);
    // How it was joined to what came before: "a, b" or "a and b".
    const sep = i > 0 ? raw[i - 1].trim() : '';
    joinOf.set(p, sep === ',' ? ', ' : sep === 'and' || sep === ', and' ? ' and ' : null);
  }
  if (pieces.length <= 1) return [{ text: sentence }];

  // "between 2 and 5" must not be split.
  if (/\bbetween \S+(?: \S+)? and \S+/.test(sentence) && pieces.length === 2) return [{ text: sentence }];

  const anyModal = pieces.some(hasModal);
  const clauses = [];
  let pendingSubject = [];
  for (const p of pieces) {
    if (hasModal(p) || /^(?:i|we) (?:expect|expected|want)\b|^expect\b|^there (?:is|are)\b/.test(p)) {
      // Compound subject collected so far: "name and email should be empty".
      clauses.push({ text: [...pendingSubject, p].join(' and ') });
      pendingSubject = [];
    } else if (clauses.length && PRED_START.test(p)) {
      clauses.push({ text: p, inherit: true });
    } else if (clauses.length && lookupState(stripTrailing(p.replace(/^(?:not|never|no longer) /, '')))) {
      clauses.push({ text: p, inherit: true, bare: true });
    } else if (anyModal && !clauses.length) {
      // "I am clicking add to cart twice and the cart count should be two": the first half is
      // what the speaker is doing, not part of the subject.
      if (DOING.test(p)) clauses.push({ text: p, observation: true, narration: true });
      else if (INDICATIVE_VERB.test(p)) clauses.push({ text: p, observation: true });
      else pendingSubject.push(p);
    } else {
      clauses.push({ text: p, join: clauses.length ? joinOf.get(p) : null });
    }
  }
  if (pendingSubject.length) clauses.push({ text: pendingSubject.join(' and ') });
  return clauses;
}

function subjectOf(clause) {
  const { s } = canonicalize(stripLeadIns(clause).s);
  const idx = (' ' + s + ' ').indexOf(' should ');
  if (idx <= 0) return null;
  return s.slice(0, idx).trim();
}

const PRONOUN_SUBJ = /^(?:it|this|that|they|these|those)$/;
const QUESTION = /^(?:why|how come|what is|what happened|what the|is it|does it|did it|is this|is that|is there|are there|shall i|should i|can i|could i|do i|did i|am i|how is|how does|how did|how do|where is|where did|where are|who|which one|wait)\b/;
// "... because the form is empty", "... until I fill the form": context, not part of the check.
const REASON_TAIL = /[, ]+(?:because|since|as long as|until|unless|so that|given that|even though|even if|although|considering|cause|coz|cuz) (?:i|we|it|the|this|that|there|my|no|a|an|all|you|nothing|they|its|every|each)\b.*$/;
const REASON_LEAD = /^(?:because|since|given that|considering that|even though|although|as) (?:i|we|it|the|this|that|there|my|no|a|an|all|you|nothing|they)\b[^,]*,\s*/;

const SEEN_LEAD = '(?:(?:(?:and|but|though|while|whereas|however|yet|instead) )?(?:(?:right now|now|currently|actually|instead) )*(?:it|this|the page|the app)|(?:and|but|though|while|whereas|however|yet|instead) that)';
const SEEN_ADV = '(?:currently |still |only |actually |just |now |instead )*';
// "... it is showing 4", "... it says 4": unmistakably a report of what was seen.
const SEEN_STRONG = new RegExp(`^(.*?\\S)[, ]+${SEEN_LEAD} (?:(?:is|was) ${SEEN_ADV}(?:showing|displaying|saying|giving|reading)|${SEEN_ADV}(?:shows|showed|displays|displayed|says|said|gives|gave|reads))\\b.*$`);
// "... it is 4", "... it is enabled": could also be part of a message the page should show.
const SEEN_WEAK = new RegExp(`^(.*?\\S)[, ]+${SEEN_LEAD} (?:is|was|has|had|stays|stayed|remains|remained)\\b.+$`);

/** Cut "<expectation> it is showing <what I saw>" down to the expectation. */
function dropTrailingObservation(sentence, env) {
  const strong = SEEN_STRONG.exec(sentence);
  const m = strong || SEEN_WEAK.exec(sentence);
  if (!m) return sentence;
  const head = m[1].trim();
  // The part before must be a whole expectation: "should say it is showing" is not cut.
  if (!(hasModal(head) || INF_RX.test(head))) return sentence;
  if (VERBAL_BEFORE_NOT.test(head) || QUOTING_BEFORE_NOT.test(head)) return sentence;
  if (!strong) {
    // "should say sorry it is closed": only drop "it is ..." when a number or a state is
    // expected, never when the expectation is free text the words could belong to.
    const parsed = parseClause(head, env).filter((e) => e.kind !== 'note');
    const freeText = (e) => (e.kind === 'text' && e.valueType !== 'number') || (e.kind === 'exists' && (e.text || !e.target || !e.target.kindOf));
    if (!parsed.length || parsed.some(freeText)) return sentence;
  }
  return head;
}

// Words a spoken sentence is rounded off with: "... right", "... okay", "... for sure".
const TAG_END = /[, ]+(?:as well|right|okay|ok|for sure|yeah|yes|yep|yup|correct|i think|i guess|i believe|i suppose|i mean|i would say|i reckon|you know|you see|is it not|na|no|please|thanks|thank you|man|bro|guys|yaar|boss|or something|and all|and stuff|hopefully|obviously|of course|as such|at this point|at this moment|at the moment|at this stage|as of now|by the way|in my opinion|to be honest|honestly|basically|actually|definitely|surely|certainly|only)$/;
// ... unless the word is the thing itself: "should say ok", "should be right", "swipe right", "read only".
const TAG_IS_CONTENT = /(?:^|\s)(?:say|says|said|read|reads|show|shows|display|displays|be|is|are|was|were|become|see|called|named|labelled|labeled|titled|press|click|tap|select|choose|hit|the|a|an|and|or|not|should|must|equal|equals|contain|contains|have|has|mention|state|print)$/;
// "It should return ok", "it should come back okay": there the word is the answer.
const OK_IS_CONTENT = /(?:^|\s)(?:return|returns|respond|responds|respond with|reply|replies|reply with|answer|answers|come back|comes back|came back|give|gives|as|with|status)$/;
const RIGHT_IS_CONTENT = /(?:^|\s)(?:to|swipe|turn|align|aligned|move|go|scroll|slide|top|bottom|upper|lower|far|all)$/;
const ONLY_IS_CONTENT = /(?:^|\s)(?:read|view|admin|admins|member|members|staff|invite|text|numbers|digits|letters|adults|display)$/;

function dropTags(sentence) {
  let s = sentence;
  for (let guard = 0; guard < 5; guard++) {
    const m = TAG_END.exec(s);
    if (!m) break;
    const before = s.slice(0, m.index).trim();
    const tag = m[0].replace(/^[, ]+/, '');
    if (!before || before.split(' ').length < 2 || TAG_IS_CONTENT.test(before)) break;
    if (tag === 'right' && RIGHT_IS_CONTENT.test(before)) break;
    if (/^(?:ok|okay|yes|no|correct)$/.test(tag) && OK_IS_CONTENT.test(before)) break;
    if (tag === 'only' && ONLY_IS_CONTENT.test(before)) break;
    s = before;
  }
  return s;
}

function parseSentence(sentenceRaw, env) {
  const results = [];
  const sentenceIn = dropTags(sentenceRaw);
  const { s: lead0, stripped: hadLeadIn } = stripLeadIns(sentenceIn);
  if (QUESTION.test(lead0) && !/\bexpect/.test(lead0)) {
    return [{ kind: 'note', text: sentenceIn, why: 'sounds like a question or an observation - say what you expected to happen', source: sentenceIn, mood: 'elliptical' }];
  }
  let lead = lead0.replace(REASON_LEAD, '');
  const reasonCut = lead.replace(REASON_TAIL, '').trim();
  if (reasonCut && reasonCut !== lead && (hasModal(reasonCut) || !hasModal(lead))) lead = reasonCut;

  const { cond, when, main: afterCond } = extractCondition(lead);
  let sentence = stripLeadIns(afterCond).s;
  const sentEnv = { ...env, explicit: hadLeadIn || /\bexpect/.test(sentenceIn) };

  // Contrast: "it shows 1 but it should show 2" -> keep the expectation, remember the subject.
  let inheritedSubject = null;
  const contrast = /^(.*?)[, ]+(?:but|however|whereas|although|though|while)[, ]+(.*)$/.exec(sentence);
  if (contrast) {
    const [, a, b] = contrast;
    const aExp = hasModal(a) || /\bexpect/.test(a);
    const bExp = hasModal(b) || /\bexpect/.test(b);
    if (!aExp && bExp) {
      const { s: ca } = canonicalize(a);
      const i = (' ' + ca + ' ').indexOf(' should ');
      inheritedSubject = i > 0 ? ca.slice(0, i).trim() : null;
      sentence = b.trim();
    } else if (aExp && !bExp && /^(?:it |this |that |i |we )?(?:actually |currently |instead |now |still |only )*(?:is|are|shows?|says?|displays?|does|has|did|was|goes|stays|seems|appears|remains|get|got|see|saw)\b/.test(b)) {
      sentence = a.trim();
    }
  }

  // Speech has no commas: "cart quantity must be three it is showing four". What follows the
  // expectation is what the speaker saw, not more of what they expected.
  sentence = dropTrailingObservation(sentence, sentEnv);

  // "an error, not success"
  let notTail = null;
  const nt = splitNotTail(sentence);
  if (nt) { sentence = nt.main; notTail = nt.tail; }

  const clauses = splitConjunctions(sentence);
  let lastSubject = null;
  for (let i = 0; i < clauses.length; i++) {
    const cl = clauses[i];
    let text = cl.text;

    // "the cart shows 1, it should be 2": the first half is what was seen. Keep its subject
    // for the pronoun in the second half and do not treat it as an expectation.
    if (cl.narration) continue;
    if (cl.observation) {
      const next = clauses[i + 1];
      const nextSubj = next ? subjectOf(next.text) : null;
      if (nextSubj && PRONOUN_SUBJ.test(nextSubj)) {
        const seenSubj = subjectOf(text);
        if (seenSubj && !PRONOUN_SUBJ.test(seenSubj)) inheritedSubject = seenSubj;
        continue;
      }
    }

    if (cl.inherit && lastSubject) {
      let frag = text.replace(/^should /, '');
      if (cl.bare) {
        const nm = /^(?:not|never|no longer) /.exec(frag);
        if (nm) frag = frag.slice(nm[0].length);
        text = `${lastSubject} should ${nm ? 'not ' : ''}be ${frag}`;
      } else {
        text = `${lastSubject} should ${frag}`;
      }
    } else if (inheritedSubject) {
      const canon = canonicalize(stripLeadIns(text).s).s;
      if (/^(?:it|this|that|they) should\b/.test(canon)) text = canon.replace(/^(?:it|this|that|they) should/, `${inheritedSubject} should`);
    }

    const found = parseClause(text, sentEnv);
    // "should say welcome back, asha", "should say terms and conditions": a piece that says
    // nothing on its own is the rest of the words that were being quoted.
    if (cl.join && found.every((e) => e.kind === 'note' || e.weak) && text.split(' ').length <= 5 && !ARTICLE.test(text)) {
      const prev = results[results.length - 1];
      const tail = restoreQuotes(text, env.quotes);
      if (prev && prev.kind === 'text' && prev.valueType === 'string' && !prev.quoted && !prev.valueRef) {
        prev.value = `${prev.value}${cl.join}${tail}`;
        const short = stripTrailing(prev.value);
        prev.valueAlt = short && short !== prev.value ? short : undefined;
        continue;
      }
      if (prev && prev.kind === 'title' && !prev.quoted) { prev.value = `${prev.value}${cl.join}${tail}`; continue; }
      if (prev && prev.kind === 'exists' && typeof prev.text === 'string' && !prev.quoted) { prev.text = `${prev.text}${cl.join}${tail}`; continue; }
      if (prev && prev.kind === 'exists' && prev.target && !prev.target.kindOf && !prev.target.article && !prev.target.typeHint) {
        prev.target = makeTarget(`${prev.target.phrase}${cl.join}${text}`.replace(/,/g, ''));
        if (prev.full) prev.full = `${prev.full}${cl.join}${tail}`;
        continue;
      }
    }
    for (const e of found) results.push(e);
    const subj = subjectOf(text);
    if (subj && !PERSON.test(subj) && !EXPLETIVE.test(subj)) lastSubject = subj;
  }

  if (notTail) {
    const first = results.find((e) => e.kind !== 'note');
    if (first && first.kind === 'exists' && first.op === 'present') {
      const t = makeTarget(stripTrailing(notTail).replace(ARTICLE, ''));
      if (t.tokens.length || t.kindOf) results.push({ kind: 'exists', op: 'absent', target: t, mood: first.mood, source: `not ${notTail}` });
    } else if (first && first.kind === 'outcome') {
      // "it should fail, not succeed" adds nothing.
    } else if (first) {
      first.insteadOf = restoreQuotes(notTail, env.quotes);
    }
  }

  if (cond) for (const e of results) e.cond = cond;
  if (when) {
    // The condition is read as a statement of its own: "the cart is empty".
    const pre = parseSentence(when.text, env).filter((k) => !k.when);
    const checks = pre.filter((k) => k.kind !== 'note');
    for (const e of results) if (e.kind !== 'note') e.when = { text: restoreQuotes(when.text, env.quotes), negated: when.negated, expectations: checks };
  }
  return results;
}

// ---------------------------------------------------------------------------
// Describing an expectation before it has been resolved against a page
// ---------------------------------------------------------------------------

const OP_WORDS = { __proto__: null, eq: 'is', ne: 'is not', gt: 'is more than', gte: 'is at least', lt: 'is less than', lte: 'is at most', approx: 'is about' };

function targetLabel(t) {
  if (!t) return 'the page';
  if (t.deictic && !t.tokens?.length) return t.deictic === 'pointer' ? 'the element you pointed at' : 'the element you just used';
  const ord = t.ordinal ? (t.ordinal === -1 ? 'last ' : `#${t.ordinal} `) : '';
  return `${ord}"${t.phrase}"`;
}

function unitSuffix(u) {
  if (!u) return '';
  if (u === '%') return '%';
  return ` ${u}`;
}

/** One line saying how EXPECT understood the sentence. */
export function describeExpectation(e) {
  switch (e.kind) {
    case 'text': {
      const tl = targetLabel(e.target);
      if (e.valueType === 'number') {
        if (e.op === 'between') return `${tl} is between ${e.value} and ${e.value2}${unitSuffix(e.unit)}`;
        return `${tl} ${OP_WORDS[e.op] || 'is'} ${e.value}${unitSuffix(e.unit)}`;
      }
      const verb = { equals: 'says', contains: 'contains', notContains: 'does not contain', ne: 'does not say', startsWith: 'starts with', endsWith: 'ends with' }[e.op] || 'says';
      return `${tl} ${verb} "${truncate(e.value, 60)}"`;
    }
    case 'state': return `${targetLabel(e.target)} is ${STATE_WORDS[e.op] || e.op}`;
    case 'exists': {
      const what = e.target ? (e.target.kindOf && !e.target.tokens.length ? KIND_NOUN[e.target.kindOf] : targetLabel(e.target)) : 'the text';
      const where = e.target?.scope && e.target.kindOf ? ` for "${e.target.scope}"` : '';
      const txt = e.text ? ` "${truncate(e.text, 60)}"` : '';
      if (e.op === 'present') return `${what}${e.target ? (txt ? ` saying${txt}` : '') : txt}${where} is shown`;
      if (e.op === 'absent') return `${what}${e.target ? (txt ? ` saying${txt}` : '') : txt}${where} is not shown`;
      return `${what}${where} goes away`;
    }
    case 'count': {
      const cmp = { eq: 'exactly', gte: 'at least', lte: 'at most', gt: 'more than', lt: 'fewer than', ne: 'not' }[e.op] || 'exactly';
      const scope = e.target.scope ? ` in "${e.target.scope}"` : '';
      return `${cmp} ${e.value} × "${e.target.head || e.target.phrase}"${scope}`;
    }
    case 'url':
      if (e.op === 'on') return `${e.negated ? 'not on' : 'on'} the "${e.value}" page`;
      if (e.op === 'unchanged') return e.reload ? 'the page does not reload' : 'stays on the same page';
      if (e.op === 'changed') return e.reload ? 'the page reloads' : 'navigates to another page';
      return `URL ${e.negated ? 'does not ' : ''}${{ contains: 'contains', equals: 'is', endsWith: 'ends with', startsWith: 'starts with' }[e.op]} "${e.value}"`;
    case 'title': return `page title ${e.negated ? 'does not ' : ''}${e.op === 'equals' ? 'is' : 'contains'} "${e.value}"`;
    case 'console':
      if (e.op === 'says' || e.op === 'notSays') return `the log ${e.op === 'says' ? 'says' : 'does not say'} "${truncate(e.text, 60)}"`;
      return e.op === 'none' ? `no console ${e.level}s` : `a console ${e.level} is logged`;
    case 'format': return `${targetLabel(e.target)} is ${e.negated ? 'not ' : ''}${{ __proto__: null, number: 'a number', integer: 'a whole number', string: 'a string', boolean: 'true or false', array: 'a list', object: 'an object', date: 'a date', uuid: 'a UUID', email: 'an email address', url: 'a URL' }[e.format] || e.format}`;
    case 'network': {
      const what = e.target ? `"${e.target.phrase}" request` : 'request';
      const m = e.method ? `${e.method} ` : '';
      if (e.op === 'allOk') return 'no request fails';
      if (e.op === 'none') return 'no request is sent';
      if (e.op === 'notCalled') return `${m}${what} is not sent`;
      if (e.op === 'called') return `${m}${what} is sent${e.value ? ` ${e.value === 1 ? 'once' : `${e.value} times`}` : ''}`;
      if (e.op === 'duration') return `${m}${what} takes under ${e.value} ms`;
      const v = e.value === 'ok' ? 'succeeds' : e.value === 'fail' ? 'fails' : `${e.negated ? 'does not return' : 'returns'} ${e.value}`;
      return `${m}${what} ${v}`;
    }
    case 'change': {
      if (e.op === 'fromTo' || e.op === 'notFromTo') return `${targetLabel(e.target)} ${e.op === 'fromTo' ? 'goes' : 'does not go'} from ${e.from} to ${e.to}`;
      const w = { increase: 'goes up', decrease: 'goes down', unchanged: 'stays the same', changed: 'changes', notIncrease: 'does not go up', notDecrease: 'does not go down' }[e.op];
      return `${targetLabel(e.target)} ${w}${e.by !== undefined ? ` by ${e.by}` : ''}`;
    }
    case 'activity': return e.op === 'nothing' ? 'nothing changes' : 'something changes';
    case 'outcome': return e.op === 'success' ? `${e.about ? `"${e.about}"` : 'the action'} succeeds` : `${e.about ? `"${e.about}"` : 'the action'} fails`;
    default: return e.text || '';
  }
}

// Said while pointing: "... written over here", "... on it". It says where, not what.
const POINTING_TAIL = /(?:[, ]+(?:written|shown|displayed|mentioned|printed))?[, ]+(?:(?:over|right|up|down|out) )?(?:here|there)$|[, ]+(?:written |shown |displayed |printed )?on (?:it|this|that|top)$|[, ]+(?:written|shown|displayed|printed)$/i;

const CONFIDENCE = { __proto__: null, modal: 0.9, indicative: 0.72, elliptical: 0.62 };

const QUOTE_MARK = /qzq\d+qzq/;

/**
 * A name given in quotes - the "Place order" button, when I click "Pay" - is still a name. The
 * quotation was set aside while the sentence was taken apart; put it back and read the target again.
 */
function requote(e, quotes) {
  const again = (t) => {
    if (!t || typeof t.phrase !== 'string' || !QUOTE_MARK.test(t.phrase)) return t;
    const fresh = makeTarget(restoreQuotes(t.phrase, quotes).toLowerCase());
    for (const k of ['article', 'deictic', 'ordinal', 'quant', 'pick', 'path']) if (t[k] !== undefined && fresh[k] === undefined) fresh[k] = t[k];
    return fresh;
  };
  if (e.target) e.target = again(e.target);
  if (e.valueRef) e.valueRef = again(e.valueRef);
  if (e.on) e.on = again(e.on);
  if (e.cond && typeof e.cond.phrase === 'string' && QUOTE_MARK.test(e.cond.phrase)) {
    e.cond.phrase = restoreQuotes(e.cond.phrase, quotes).toLowerCase();
    e.cond.tokens = contentTokens(e.cond.phrase);
  }
  for (const k of ['literal', 'full', 'about']) if (typeof e[k] === 'string' && QUOTE_MARK.test(e[k])) e[k] = restoreQuotes(e[k], quotes);
}

/** Words written with a capital in mid-sentence ("Kavya Das"): names, in lower case. */
function properNouns(original) {
  const out = new Set();
  for (const m of String(original).matchAll(/(?<=[\p{Ll}\d,] )\p{Lu}\p{Ll}+/gu)) out.add(m[0].toLowerCase());
  return out;
}

/**
 * Parse one utterance.
 * @param {string} raw            what was said (or typed)
 * @returns {{ raw, normalized, lang, expectations: object[] }}
 */
export function parseUtterance(raw, heard) {
  const before = HEARD;
  HEARD = { wire: Boolean(heard && heard.wire), wireOnly: Boolean(heard && heard.wireOnly), peers: new Set(heard && heard.peers ? heard.peers : []) };
  try { return parseHeard(raw); } finally { HEARD = before; }
}

function parseHeard(raw) {
  const original = squash(raw);
  if (!original) return { raw: original, normalized: '', lang: 'en', expectations: [] };

  const { s: protectedText, quotes } = protectQuotes(original);
  let text = preprocess(protectedText);
  let lang = 'en';
  if (HINGLISH_MARKERS.test(text)) {
    const h = hinglishToEnglish(text, properNouns(original));
    if (h && h !== text) { text = h; lang = 'hinglish'; }
  }
  text = foldAmounts(wordsToNumbers(text));

  const env = { quotes };
  const parts = splitSentences(text).map((sentence) => ({ sentence, stated: STATES_EXPECTATION.test(sentence), found: parseSentence(sentence, env) }));
  let expectations = [];
  if (parts.some((p) => p.stated && p.found.some((e) => e.kind !== 'note'))) {
    // People talk while they test: "I want the cart to update. It is still showing 1, and I have
    // added it twice." Only the sentence that states an expectation is checked. The rest is what
    // the speaker did or saw, which is EXPECT's job to record, not to judge.
    for (const p of parts) {
      const modal = p.found.some((e) => e.kind !== 'note' && e.mood === 'modal');
      if (p.stated) expectations.push(...p.found.filter((e) => e.kind === 'note' || !modal || e.mood !== 'indicative'));
      else expectations.push(...p.found.filter((e) => e.kind !== 'note' && e.mood === 'elliptical' && !NARRATION.test(p.sentence)));
    }
  } else if (NARRATION.test(text)) {
    expectations = [{ kind: 'note', text: original, why: 'sounds like a description of what you did or saw - say what should be true, for example "the cart count should be 2"', mood: 'elliptical' }];
  } else if (JUDGEMENT.test(text)) {
    expectations = [{ kind: 'note', text: original, why: 'says that something looks right or wrong, not what it should be - for example "the cart count should be 2"', mood: 'elliptical' }];
  } else {
    for (const p of parts) expectations.push(...p.found);
  }

  // If one sentence produced both checks and "could not parse" fragments, the fragments are noise.
  const real = expectations.filter((e) => e.kind !== 'note');
  const kept = real.length ? real.concat(expectations.filter((e) => e.kind === 'note' && e.why && /vague|colours/.test(e.why))) : expectations.slice(0, 1);

  for (const e of kept) requote(e, quotes);
  // In Hindi the verb comes last, so "order status placed hona chahiye" does not say where the
  // name ends and the value begins. The page decides (see evalExists).
  if (lang === 'hinglish') {
    for (const e of kept) {
      const t = e.target;
      if (e.kind === 'exists' && e.op === 'present' && t && !t.kindOf && !t.article && !t.typeHint && !t.deictic && !e.text && (t.allTokens || t.tokens || []).length >= 2) e.orValue = true;
    }
  }
  kept.forEach((e, i) => {
    e.index = i;
    if (e.kind === 'note') {
      e.text = restoreQuotes(e.text || original, quotes);
      e.confidence = 0;
      e.understood = '';
    } else {
      // Speech has no reliable capitalisation, so comparisons ignore case; but showing
      // "Welcome back" the way it was said reads better than "welcome back".
      if (e.kind === 'text' && typeof e.value === 'string' && e.target && e.target.deictic) {
        const bare = e.value.replace(POINTING_TAIL, '').trim();
        if (bare) e.value = bare;
      }
      if (typeof e.value === 'string' && !e.quoted && e.kind !== 'url' && e.kind !== 'network') e.value = recase(e.value, original);
      if (typeof e.text === 'string' && !e.quoted) e.text = recase(e.text, original);
      e.confidence = (CONFIDENCE[e.mood] ?? 0.6) - (e.weak ? 0.2 : 0);
      e.understood = describeExpectation(e);
      // The condition it depends on is an expectation of its own, read the same way.
      if (e.when) {
        e.when.text = unmark(e.when.text);
        for (const k of e.when.expectations) {
          if (k.understood) continue;
          requote(k, quotes);
          if (typeof k.value === 'string' && !k.quoted && k.kind !== 'url' && k.kind !== 'network') k.value = recase(k.value, original);
          if (typeof k.text === 'string' && !k.quoted) k.text = recase(k.text, original);
          k.understood = describeExpectation(k);
          unmarkAll(k);
        }
      }
    }
    if (e.source) e.source = restoreQuotes(e.source, quotes);
  });

  for (const e of kept) unmarkAll(e);
  return { raw: original, normalized: unmark(restoreQuotes(text, quotes)), lang, expectations: kept };
}

/** Find `value` in what was originally said, ignoring case and spacing, and return it as spoken. */
function recase(value, original) {
  if (!value || value.length > 160) return value;
  const esc = (x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // Same words, any spacing: "welcome back" -> "Welcome back".
  let m = new RegExp(value.trim().split(/\s+/).map(esc).join('\\s+'), 'i').exec(original);
  if (m) return m[0];
  // Words the pre-processor joined: "signin" -> "sign in".
  if (/^[a-z0-9 ]+$/i.test(value)) {
    m = new RegExp(value.replace(/\s+/g, '').split('').map(esc).join('[\\s\\-]*'), 'i').exec(original);
    if (m) return m[0];
  }
  return value;
}

export { stem as _stem };
