// The many ways a tester says the same thing. Each family takes a fact about a page ("the
// total users figure is 12") and yields sentences that should match, and sentences that
// should not, so every phrasing is tested in both directions.

const WORDS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen',
  'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen', 'twenty'];
const words = (n) => (Number.isInteger(n) && n >= 0 && n <= 20 ? WORDS[n] : null);
const the = (L) => (/^(?:the|a|an|my|this|that|[A-Z])/.test(L) ? L : `the ${L}`);
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);

const out = (list, family, template, say, want) => { if (say) list.push({ family, template, say, want }); };

// ---------------------------------------------------------------------------
// A number shown somewhere: "the total users should be 12"
// ---------------------------------------------------------------------------

const NUM_EQ = {
  'should be': (L, x) => `${the(L)} should be ${x}`,
  'bare should be': (L, x) => `${L} should be ${x}`,
  'I expect to be': (L, x) => `I expect ${the(L)} to be ${x}`,
  'I expect bare': (L, x) => `I expect ${L} to be ${x}`,
  'must be': (L, x) => `${the(L)} must be ${x}`,
  'is': (L, x) => `${the(L)} is ${x}`,
  'bare is': (L, x) => `${L} is ${x}`,
  'should show': (L, x) => `${the(L)} should show ${x}`,
  'should say': (L, x) => `${the(L)} should say ${x}`,
  'shows': (L, x) => `${the(L)} shows ${x}`,
  'should equal': (L, x) => `${the(L)} should equal ${x}`,
  'should be equal to': (L, x) => `${L} should be equal to ${x}`,
  'has to be': (L, x) => `${the(L)} has to be ${x}`,
  'needs to be': (L, x) => `${the(L)} needs to be ${x}`,
  'is supposed to be': (L, x) => `${the(L)} is supposed to be ${x}`,
  'expect to be': (L, x) => `expect ${L} to be ${x}`,
  'make sure is': (L, x) => `make sure ${the(L)} is ${x}`,
  'verify that is': (L, x) => `verify that ${the(L)} is ${x}`,
  'check that is': (L, x) => `check that ${the(L)} is ${x}`,
  'should read': (L, x) => `${the(L)} should read ${x}`,
  'should display': (L, x) => `${the(L)} should display ${x}`,
  'elliptical': (L, x) => `${L} ${x}`,
  'ought to be': (L, x) => `${the(L)} ought to be ${x}`,
  'now should be': (L, x) => `now ${the(L)} should be ${x}`,
  'should now be': (L, x) => `${the(L)} should now be ${x}`,
  'should still be': (L, x) => `${the(L)} should still be ${x}`,
  'should be exactly': (L, x) => `${the(L)} should be exactly ${x}`,
  'so ... right now': (L, x) => `so ${the(L)} should be ${x} right now`,
  'okay prefix': (L, x) => `okay ${the(L)} should be ${x}`,
  'sentence case with stop': (L, x) => `${cap(the(L))} should be ${x}.`,
  'I want to be': (L, x) => `I want ${the(L)} to be ${x}`,
  'I am expecting': (L, x) => `I'm expecting ${the(L)} to be ${x}`,
  'I was expecting': (L, x) => `I was expecting ${the(L)} to be ${x}`,
  'should have been': (L, x) => `${the(L)} should have been ${x}`,
  'should be showing': (L, x) => `${the(L)} should be showing ${x}`,
  'must show': (L, x) => `${L} must show ${x}`,
  'value of': (L, x) => `the value of ${the(L)} should be ${x}`,
  'hinglish': (L, x) => `${L} ${x} hona chahiye`,
  'fillers': (L, x) => `um so basically ${the(L)} should like be ${x} you know`,
  'it should be for': (L, x) => `for ${the(L)} it should be ${x}`,
  'I think': (L, x) => `I think ${the(L)} should be ${x}`,
  'should come to': (L, x) => `${the(L)} should come to ${x}`
};
const NUM_NEQ = {
  'should not be': (L, x) => `${the(L)} should not be ${x}`,
  "shouldn't be": (L, x) => `${the(L)} shouldn't be ${x}`,
  'must not be': (L, x) => `${the(L)} must not be ${x}`,
  'should not show': (L, x) => `${the(L)} should not show ${x}`
};
const NUM_CMP = {
  'at least': [(L, x) => `${the(L)} should be at least ${x}`, (a, x) => a >= x],
  'at most': [(L, x) => `${the(L)} should be at most ${x}`, (a, x) => a <= x],
  'more than': [(L, x) => `${the(L)} should be more than ${x}`, (a, x) => a > x],
  'greater than': [(L, x) => `${the(L)} should be greater than ${x}`, (a, x) => a > x],
  'less than': [(L, x) => `${the(L)} should be less than ${x}`, (a, x) => a < x],
  'no more than': [(L, x) => `${the(L)} should be no more than ${x}`, (a, x) => a <= x],
  'not less than': [(L, x) => `${the(L)} should not be less than ${x}`, (a, x) => a >= x],
  'above': [(L, x) => `${the(L)} should be above ${x}`, (a, x) => a > x],
  'below': [(L, x) => `${the(L)} should be below ${x}`, (a, x) => a < x]
};

/**
 * @param {{ L: string[], n: number, v?: string[], w: number, wv?: string[] }} f
 *   L labels; n the true value; v ways to write it; w a wrong value; wv ways to write that
 */
export function numberCases(f) {
  const list = [];
  const truths = f.v || [String(f.n)];
  const wrongs = f.wv || [String(f.w)];
  f.L.forEach((L, li) => {
    for (const [id, make] of Object.entries(NUM_EQ)) {
      // Every template with the first label; a rotating sample with the others.
      if (li > 0 && (hash(id + L) % 3) !== 0) continue;
      out(list, 'number', id, make(L, truths[0]), 'match');
      out(list, 'number', id, make(L, wrongs[0]), 'mismatch');
    }
    for (const [id, make] of Object.entries(NUM_NEQ)) {
      out(list, 'number', id, make(L, wrongs[0]), 'match');
      out(list, 'number', id, make(L, truths[0]), 'mismatch');
    }
    if (li === 0) {
      for (const v of truths.slice(1)) out(list, 'number', 'written another way', NUM_EQ['should be'](L, v), 'match');
      for (const v of wrongs.slice(1)) out(list, 'number', 'written another way', NUM_EQ['should be'](L, v), 'mismatch');
      if (words(f.n)) out(list, 'number', 'in words', NUM_EQ['should be'](L, words(f.n)), 'match');
      if (words(f.w)) out(list, 'number', 'in words', NUM_EQ['should be'](L, words(f.w)), 'mismatch');
      const step = Number.isInteger(f.n) ? 1 : 0.5;
      for (const [id, [make, holds]] of Object.entries(NUM_CMP)) {
        for (const x of [f.n - step, f.n, f.n + step]) {
          if (x < 0) continue;
          out(list, 'number', id, make(L, String(x)), holds(f.n, x) ? 'match' : 'mismatch');
        }
      }
      if (f.n - step >= 0) out(list, 'number', 'between', `${the(L)} should be between ${f.n - step} and ${f.n + step}`, 'match');
      out(list, 'number', 'between', `${the(L)} should be between ${f.n + step} and ${f.n + 3 * step}`, 'mismatch');
      // Dictation with what was seen tacked on: only the expectation is checked.
      out(list, 'number', 'trailing observation', `${the(L)} should be ${truths[0]} it's showing ${wrongs[0]}`, 'match');
      out(list, 'number', 'trailing observation', `${the(L)} should be ${wrongs[0]} but it's showing ${truths[0]}`, 'mismatch');
      out(list, 'number', 'narration then expectation', `I am looking at the page now. ${cap(the(L))} should be ${truths[0]}.`, 'match');
      out(list, 'number', 'narration then expectation', `Okay, I clicked it. ${cap(the(L))} should be ${wrongs[0]}.`, 'mismatch');
    }
  });
  return list;
}

// ---------------------------------------------------------------------------
// Text shown somewhere: "the heading should say Users"
// ---------------------------------------------------------------------------

const TEXT_EQ = {
  'should say': (L, x) => `${the(L)} should say ${x}`,
  'bare should say': (L, x) => `${L} should say ${x}`,
  'should read': (L, x) => `${the(L)} should read ${x}`,
  'says': (L, x) => `${the(L)} says ${x}`,
  'I expect to say': (L, x) => `I expect ${the(L)} to say ${x}`,
  'should show': (L, x) => `${the(L)} should show ${x}`,
  'should be': (L, x) => `${the(L)} should be ${x}`,
  'should display': (L, x) => `${the(L)} should display ${x}`,
  'must say': (L, x) => `${the(L)} must say ${x}`,
  'quoted': (L, x) => `${the(L)} should say "${x}"`,
  'is': (L, x) => `${the(L)} is ${x}`,
  'make sure says': (L, x) => `make sure ${the(L)} says ${x}`,
  'should contain': (L, x) => `${the(L)} should contain ${x}`,
  'should have the text': (L, x) => `${the(L)} should have the text ${x}`,
  'text should be': (L, x) => `${the(L)} text should be ${x}`,
  'I expect to be': (L, x) => `I expect ${the(L)} to be ${x}`,
  'should be showing': (L, x) => `${the(L)} should be showing ${x}`,
  'sentence case with stop': (L, x) => `${cap(the(L))} should say ${x}.`,
  'should be set to': (L, x) => `${the(L)} should be set to ${x}`
};
const TEXT_NEQ = {
  'should not say': (L, x) => `${the(L)} should not say ${x}`,
  "shouldn't say": (L, x) => `${the(L)} shouldn't say ${x}`,
  'should not be': (L, x) => `${the(L)} should not be ${x}`
};

/** @param {{ L: string[], t: string[], u: string[], only?: string[] }} f  t true texts, u wrong texts */
export function textCases(f) {
  const list = [];
  f.L.forEach((L, li) => {
    for (const [id, make] of Object.entries(TEXT_EQ)) {
      if (f.only && !f.only.includes(id)) continue;
      if (li > 0 && (hash(id + L) % 3) !== 0) continue;
      out(list, 'text', id, make(L, f.t[0]), 'match');
      out(list, 'text', id, make(L, f.u[0]), 'mismatch');
    }
    if (f.only) return;
    for (const [id, make] of Object.entries(TEXT_NEQ)) {
      out(list, 'text', id, make(L, f.u[0]), 'match');
      out(list, 'text', id, make(L, f.t[0]), 'mismatch');
    }
    if (li === 0) {
      for (const t of f.t.slice(1)) out(list, 'text', 'written another way', TEXT_EQ['should say'](L, t), 'match');
      for (const u of f.u.slice(1)) out(list, 'text', 'written another way', TEXT_EQ['should say'](L, u), 'mismatch');
    }
  });
  return list;
}

// ---------------------------------------------------------------------------
// A state: "the export button should be disabled"
// ---------------------------------------------------------------------------

const STATE = {
  'should be': (L, a) => `${the(L)} should be ${a}`,
  'bare should be': (L, a) => `${L} should be ${a}`,
  'is': (L, a) => `${the(L)} is ${a}`,
  'I expect to be': (L, a) => `I expect ${the(L)} to be ${a}`,
  'must be': (L, a) => `${the(L)} must be ${a}`,
  'elliptical': (L, a) => `${L} ${a}`,
  'make sure is': (L, a) => `make sure ${the(L)} is ${a}`,
  'should still be': (L, a) => `${the(L)} should still be ${a}`,
  'needs to be': (L, a) => `${the(L)} needs to be ${a}`,
  'is supposed to be': (L, a) => `${the(L)} is supposed to be ${a}`,
  'right now': (L, a) => `${the(L)} should be ${a} right now`,
  'should stay': (L, a) => `${the(L)} should stay ${a}`,
  'should remain': (L, a) => `${the(L)} should remain ${a}`,
  'sentence case with stop': (L, a) => `${cap(the(L))} should be ${a}.`,
  'hinglish': (L, a) => `${L} ${a} hona chahiye`,
  'I want to be': (L, a) => `I want ${the(L)} to be ${a}`,
  'has to be': (L, a) => `${the(L)} has to be ${a}`
};
const STATE_NOT = {
  'should not be': (L, a) => `${the(L)} should not be ${a}`,
  "shouldn't be": (L, a) => `${the(L)} shouldn't be ${a}`,
  'is not': (L, a) => `${the(L)} is not ${a}`,
  'must not be': (L, a) => `${the(L)} must not be ${a}`
};

/** @param {{ L: string[], yes: string[], no: string[] }} f  adjectives that are true / false of it */
export function stateCases(f) {
  const list = [];
  f.L.forEach((L, li) => {
    f.yes.forEach((a, ai) => {
      for (const [id, make] of Object.entries(STATE)) {
        if ((li > 0 || ai > 0) && (hash(id + L + a) % 4) !== 0) continue;
        if (id === 'hinglish' && / /.test(a)) continue;
        out(list, 'state', id, make(L, a), 'match');
      }
      if (!/^not /.test(a)) for (const [id, make] of Object.entries(STATE_NOT)) out(list, 'state', id, make(L, a), 'mismatch');
    });
    f.no.forEach((a, ai) => {
      for (const [id, make] of Object.entries(STATE)) {
        if ((li > 0 || ai > 0) && (hash(id + L + a) % 4) !== 0) continue;
        if (id === 'hinglish' && / /.test(a)) continue;
        out(list, 'state', id, make(L, a), 'mismatch');
      }
      if (!/^not /.test(a)) for (const [id, make] of Object.entries(STATE_NOT)) out(list, 'state', id, make(L, a), 'match');
    });
  });
  return list;
}

// ---------------------------------------------------------------------------
// Something is on the page, or is not: "I should see Bilal Khan"
// ---------------------------------------------------------------------------

const SEE = {
  'I should see': (x) => `I should see ${x}`,
  'should be visible': (x) => `${x} should be visible`,
  'should be shown': (x) => `${x} should be shown`,
  'I expect to see': (x) => `I expect to see ${x}`,
  'should be on the page': (x) => `${x} should be on the page`,
  'should be displayed': (x) => `${x} should be displayed`,
  'I can see': (x) => `I can see ${x}`,
  'we should see': (x) => `we should see ${x}`,
  'should be there': (x) => `${x} should be there`,
  'should be present': (x) => `${x} should be present`,
  'should show up': (x) => `${x} should show up`,
  'is visible': (x) => `${x} is visible`,
  'must be visible': (x) => `${x} must be visible`,
  'I should be able to see': (x) => `I should be able to see ${x}`,
  'sentence case with stop': (x) => `I should see ${x}.`,
  'make sure I see': (x) => `make sure I can see ${x}`,
  'hinglish': (x) => `${x} dikhna chahiye`
};
const NOT_SEE = {
  'I should not see': (x) => `I should not see ${x}`,
  'should not be visible': (x) => `${x} should not be visible`,
  'should not be shown': (x) => `${x} should not be shown`,
  "I shouldn't see": (x) => `I shouldn't see ${x}`,
  'should not be on the page': (x) => `${x} should not be on the page`,
  'should not be displayed': (x) => `${x} should not be displayed`,
  'should not be there': (x) => `${x} should not be there`,
  'I do not expect to see': (x) => `I don't expect to see ${x}`,
  'should be hidden': (x) => `${x} should be hidden`,
  'is not visible': (x) => `${x} is not visible`,
  'must not be visible': (x) => `${x} must not be visible`,
  'should not appear': (x) => `${x} should not appear`,
  'hinglish': (x) => `${x} nahi dikhna chahiye`
};

/** @param {{ yes: string[], no: string[] }} f  things that are visible / not visible */
export function seeCases(f) {
  const list = [];
  f.yes.forEach((x, i) => {
    for (const [id, make] of Object.entries(SEE)) { if (i === 0 || hash(id + x) % 3 === 0) out(list, 'see', id, make(x), 'match'); }
    for (const [id, make] of Object.entries(NOT_SEE)) { if (i === 0 || hash(id + x) % 3 === 0) out(list, 'see', id, make(x), 'mismatch'); }
  });
  f.no.forEach((x, i) => {
    for (const [id, make] of Object.entries(SEE)) { if (i === 0 || hash(id + x) % 3 === 0) out(list, 'see', id, make(x), 'mismatch'); }
    for (const [id, make] of Object.entries(NOT_SEE)) { if (i === 0 || hash(id + x) % 3 === 0) out(list, 'see', id, make(x), 'match'); }
  });
  return list;
}

// ---------------------------------------------------------------------------
// How many: "there should be 5 users"
// ---------------------------------------------------------------------------

const COUNT = {
  'there should be': (N, c) => `there should be ${c} ${N}`,
  'I should see': (N, c) => `I should see ${c} ${N}`,
  'there are': (N, c) => `there are ${c} ${N}`,
  'should be shown': (N, c) => `${c} ${N} should be shown`,
  'should be listed': (N, c) => `${c} ${N} should be listed`,
  'I expect': (N, c) => `I expect ${c} ${N}`,
  'I expect to see': (N, c) => `I expect to see ${c} ${N}`,
  'the number of': (N, c) => `the number of ${N} should be ${c}`,
  'number of': (N, c) => `number of ${N} should be ${c}`,
  'count should be': (N, c) => `the ${N} count should be ${c}`,
  'exactly': (N, c) => `there should be exactly ${c} ${N}`,
  'there must be': (N, c) => `there must be ${c} ${N}`,
  'elliptical': (N, c) => `${c} ${N}`,
  'only': (N, c) => `there should only be ${c} ${N}`,
  'we should have': (N, c) => `we should have ${c} ${N}`,
  'total number of': (N, c) => `the total number of ${N} should be ${c}`,
  'it should show': (N, c) => `it should show ${c} ${N}`,
  'it should list': (N, c) => `it should list ${c} ${N}`,
  'sentence case with stop': (N, c) => `There should be ${c} ${N}.`,
  'I should have': (N, c) => `I should have ${c} ${N}`,
  'hinglish': (N, c) => `${c} ${N} hone chahiye`
};
const COUNT_IN = {
  'container should have': (N, c, C) => `${the(C)} should have ${c} ${N}`,
  'container should contain': (N, c, C) => `${the(C)} should contain ${c} ${N}`,
  'container should show': (N, c, C) => `${the(C)} should show ${c} ${N}`,
  'there should be in': (N, c, C) => `there should be ${c} ${N} in ${the(C)}`,
  'I should see in': (N, c, C) => `I should see ${c} ${N} in ${the(C)}`
};
const COUNT_CMP = {
  'at least': [(N, c) => `there should be at least ${c} ${N}`, (a, x) => a >= x],
  'at most': [(N, c) => `there should be at most ${c} ${N}`, (a, x) => a <= x],
  'more than': [(N, c) => `there should be more than ${c} ${N}`, (a, x) => a > x],
  'fewer than': [(N, c) => `there should be fewer than ${c} ${N}`, (a, x) => a < x],
  'less than': [(N, c) => `there should be less than ${c} ${N}`, (a, x) => a < x],
  'no more than': [(N, c) => `there should be no more than ${c} ${N}`, (a, x) => a <= x]
};
const COUNT_ZERO = {
  'there should be no': (N) => `there should be no ${N}`,
  'I should not see any': (N) => `I should not see any ${N}`,
  'there should not be any': (N) => `there should not be any ${N}`,
  'no ... should be shown': (N) => `no ${N} should be shown`,
  'there are no': (N) => `there are no ${N}`
};

/**
 * @param {{ N: string[], c: number, w: number, C?: string[], total?: boolean }} f
 *   nouns, the true count, a wrong count, containers. total: false where the page shows a figure
 *   it calls a total, which is then what "the total number of ..." means.
 */
export function countCases(f) {
  const list = [];
  f.N.forEach((N, ni) => {
    for (const [id, make] of Object.entries(COUNT)) {
      if (ni > 0 && hash(id + N) % 3 !== 0) continue;
      if (id === 'total number of' && f.total === false) continue;
      out(list, 'count', id, make(N, f.c), 'match');
      out(list, 'count', id, make(N, f.w), 'mismatch');
    }
    if (ni === 0) {
      if (words(f.c)) out(list, 'count', 'in words', COUNT['there should be'](N, words(f.c)), 'match');
      if (words(f.w)) out(list, 'count', 'in words', COUNT['there should be'](N, words(f.w)), 'mismatch');
      for (const [id, [make, holds]] of Object.entries(COUNT_CMP)) {
        for (const x of [f.c - 1, f.c, f.c + 1]) if (x >= 0) out(list, 'count', id, make(N, x), holds(f.c, x) ? 'match' : 'mismatch');
      }
      for (const [id, make] of Object.entries(COUNT_ZERO)) out(list, 'count', id, make(N), f.c === 0 ? 'match' : 'mismatch');
    }
    for (const C of f.C || []) {
      for (const [id, make] of Object.entries(COUNT_IN)) {
        out(list, 'count', id, make(N, f.c, C), 'match');
        out(list, 'count', id, make(N, f.w, C), 'mismatch');
      }
    }
  });
  return list;
}

// ---------------------------------------------------------------------------
// Where you are: "I should be on the settings page"
// ---------------------------------------------------------------------------

const ON_PAGE = {
  'I should be on': (p) => `I should be on the ${p} page`,
  'we should be on': (p) => `we should be on the ${p} page`,
  'it should take me to': (p) => `it should take me to the ${p} page`,
  'I should land on': (p) => `I should land on the ${p} page`,
  'I should end up on': (p) => `I should end up on the ${p} page`,
  'this should be': (p) => `this should be the ${p} page`,
  'I am on': (p) => `I am on the ${p} page`,
  'the url should contain': (p) => `the url should contain ${p}`,
  'the address should contain': (p) => `the address should contain ${p}`,
  'page should be open': (p) => `the ${p} page should be open`,
  'I expect to be on': (p) => `I expect to be on the ${p} page`,
  'sentence case with stop': (p) => `I should be on the ${p} page.`,
  'hinglish': (p) => `mujhe ${p} page par hona chahiye`
};
const NOT_ON_PAGE = {
  'I should not be on': (p) => `I should not be on the ${p} page`,
  'the url should not contain': (p) => `the url should not contain ${p}`,
  "I shouldn't be on": (p) => `I shouldn't be on the ${p} page`
};
const WENT_TO = {
  'it should redirect to': (p) => `it should redirect to the ${p} page`,
  'I should be redirected to': (p) => `I should be redirected to the ${p} page`,
  'it should navigate to': (p) => `it should navigate to the ${p} page`,
  'it should go to': (p) => `it should go to the ${p} page`,
  'page should open': (p) => `the ${p} page should open`,
  'page should load': (p) => `the ${p} page should load`,
  'I should be taken to': (p) => `I should be taken to the ${p} page`
};

/** @param {{ on: string[], off: string[], moved?: boolean, title?: string, titleWord?: string, wrongTitle?: string }} f */
export function pageCases(f) {
  const list = [];
  const sets = [[ON_PAGE, 'match', 'mismatch'], [NOT_ON_PAGE, 'mismatch', 'match']];
  if (f.moved) sets.push([WENT_TO, 'match', 'mismatch']);
  for (const [set, ifOn, ifOff] of sets) {
    for (const [id, make] of Object.entries(set)) {
      // A page goes by several names (its address, its heading); only the first is in the URL.
      const names = /url|address/.test(id) ? f.on.slice(0, 1) : f.on;
      names.forEach((p, i) => { if (i === 0 || hash(id + p) % 2 === 0) out(list, 'page', id, make(p), ifOn); });
      f.off.forEach((p, i) => { if (i === 0 || hash(id + p) % 2 === 0) out(list, 'page', id, make(p), ifOff); });
    }
  }
  if (f.title) {
    out(list, 'page', 'title should be', `the page title should be ${f.title}`, 'match');
    out(list, 'page', 'title should be', `the page title should be ${f.wrongTitle}`, 'mismatch');
    out(list, 'page', 'title should say', `the title of the page should say ${f.title}`, 'match');
    out(list, 'page', 'tab title should be', `the tab title should be ${f.wrongTitle}`, 'mismatch');
    out(list, 'page', 'title should contain', `the page title should contain ${f.titleWord}`, 'match');
    out(list, 'page', 'title should contain', `the page title should contain ${f.wrongTitle}`, 'mismatch');
    out(list, 'page', 'title should not be', `the page title should not be ${f.wrongTitle}`, 'match');
  }
  if (f.moved === false) {
    out(list, 'page', 'stay on the same page', 'I should stay on the same page', 'match');
    out(list, 'page', 'should not navigate', 'it should not navigate away', 'match');
    out(list, 'page', 'the page should not change', 'the url should not change', 'match');
    out(list, 'page', 'still on', `I should still be on the ${f.on[0]} page`, 'match');
  }
  return list;
}

// ---------------------------------------------------------------------------
// A change caused by the last action: "the total users should go down"
// ---------------------------------------------------------------------------

const DOWN = ['should go down', 'should decrease', 'should drop', 'should reduce', 'should be lower', 'should have gone down', 'should have decreased',
  'should come down', 'should be reduced', 'must go down', 'should get smaller', 'kam hona chahiye'];
const UP = ['should go up', 'should increase', 'should rise', 'should be higher', 'should have gone up', 'should have increased', 'should grow',
  'must go up', 'should get bigger', 'badhna chahiye'];
const SAME = ['should stay the same', 'should not change', 'should remain the same', 'should be unchanged', "shouldn't change", 'should stay as it is',
  'should remain unchanged', 'should be the same as before'];
const CHANGED = ['should change', 'should update', 'should be updated', 'should be different', 'should have changed', 'should not stay the same', 'should refresh'];

/** @param {{ L: string[], from: number, to: number }} f */
export function changeCases(f) {
  const list = [];
  const diff = f.to - f.from;
  const by = Math.abs(diff);
  for (const L of f.L) {
    for (const p of DOWN) out(list, 'change', p, `${the(L)} ${p}`, diff < 0 ? 'match' : 'mismatch');
    for (const p of UP) out(list, 'change', p, `${the(L)} ${p}`, diff > 0 ? 'match' : 'mismatch');
    for (const p of SAME) out(list, 'change', p, `${the(L)} ${p}`, diff === 0 ? 'match' : 'mismatch');
    for (const p of CHANGED) out(list, 'change', p, `${the(L)} ${p}`, diff !== 0 ? 'match' : 'mismatch');
    if (diff !== 0) {
      const [right, wrongWay] = diff < 0 ? ['go down', 'go up'] : ['go up', 'go down'];
      const [dec, inc] = diff < 0 ? ['decrease', 'increase'] : ['increase', 'decrease'];
      out(list, 'change', 'by N', `${the(L)} should ${right} by ${by}`, 'match');
      out(list, 'change', 'by N', `${the(L)} should ${right} by ${by + 1}`, 'mismatch');
      out(list, 'change', 'by N', `${the(L)} should ${dec} by ${words(by) || by}`, 'match');
      out(list, 'change', 'by N', `${the(L)} should ${wrongWay} by ${by}`, 'mismatch');
      out(list, 'change', 'by N', `${the(L)} should ${inc} by ${by}`, 'mismatch');
      out(list, 'change', 'from A to B', `${the(L)} should go from ${f.from} to ${f.to}`, 'match');
      out(list, 'change', 'from A to B', `${the(L)} should change from ${f.from} to ${f.to}`, 'match');
      out(list, 'change', 'from A to B', `${the(L)} should go from ${f.from} to ${f.to + 1}`, 'mismatch');
      out(list, 'change', 'become', `${the(L)} should become ${f.to}`, 'match');
      out(list, 'change', 'become', `${the(L)} should become ${f.from}`, 'mismatch');
      out(list, 'change', 'N less/more', `${the(L)} should be ${by} ${diff < 0 ? 'less' : 'more'}`, 'match');
      out(list, 'change', 'N less/more', `${the(L)} should be ${by} ${diff < 0 ? 'more' : 'less'}`, 'mismatch');
    } else {
      out(list, 'change', 'still be', `${the(L)} should still be ${f.to}`, 'match');
      out(list, 'change', 'remain', `${the(L)} should remain ${f.to}`, 'match');
      out(list, 'change', 'remain', `${the(L)} should remain ${f.to + 1}`, 'mismatch');
    }
  }
  return list;
}

// ---------------------------------------------------------------------------
// The request behind the last action: "the login request should return 401"
// ---------------------------------------------------------------------------

/** @param {{ R: string[], status: number, wrong: number }} f */
export function requestCases(f) {
  const list = [];
  const failed = f.status >= 400;
  const say = (id, text, want) => out(list, 'request', id, text, want);
  for (const R of f.R) {
    for (const [status, want] of [[f.status, 'match'], [f.wrong, 'mismatch']]) {
      say('request should return', `the ${R} request should return ${status}`, want);
      say('api should return', `the ${R} api should return ${status}`, want);
      say('call should return', `the ${R} call should return ${status}`, want);
      say('should respond with', `the ${R} request should respond with ${status}`, want);
      say('should return a', `the ${R} request should return a ${status}`, want);
      say('endpoint should return', `the ${R} endpoint should return ${status}`, want);
      say('status should be', `the ${R} request status should be ${status}`, want);
    }
    say('should not return', `the ${R} request should not return ${f.wrong}`, 'match');
    say('should not return', `the ${R} request should not return ${f.status}`, 'mismatch');
    say('request should fail', `the ${R} request should fail`, failed ? 'match' : 'mismatch');
    say('request should succeed', `the ${R} request should succeed`, failed ? 'mismatch' : 'match');
    say('request should be successful', `the ${R} request should be successful`, failed ? 'mismatch' : 'match');
    say('api call should fail', `the ${R} api call should fail`, failed ? 'match' : 'mismatch');
    say('should be called', `the ${R} api should be called`, 'match');
    say('should call', `it should call the ${R} api`, 'match');
    say('should not be called', `the ${R} api should not be called`, 'mismatch');
    say('a request should be sent', `a request should be sent to the ${R} api`, 'match');
  }
  for (const [status, want] of [[f.status, 'match'], [f.wrong, 'mismatch']]) {
    say('I should get a', `I should get a ${status}`, want);
    say('server should respond with', `the server should respond with ${status}`, want);
    say('server should return', `the server should return ${status}`, want);
    say('request should return', `the request should return ${status}`, want);
    say('api should return', `the api should return ${status}`, want);
    say('it should return', `it should return a ${status}`, want);
    say('status code should be', `the status code should be ${status}`, want);
    say('response should be', `the response status should be ${status}`, want);
    say('response code', `the response code should be ${status}`, want);
    say('we should get', `we should get ${status} from the server`, want);
  }
  say('the request should fail', 'the request should fail', failed ? 'match' : 'mismatch');
  say('the request should succeed', 'the request should succeed', failed ? 'mismatch' : 'match');
  say('the api call should succeed', 'the api call should succeed', failed ? 'mismatch' : 'match');
  say('no failed requests', 'there should be no failed requests', failed ? 'mismatch' : 'match');
  say('no failed requests', 'no failed requests', failed ? 'mismatch' : 'match');
  say('all requests should succeed', 'all requests should succeed', failed ? 'mismatch' : 'match');
  say('no network errors', 'there should be no network errors', failed ? 'mismatch' : 'match');
  say('a request should be sent', 'a request should be sent', 'match');
  say('no request should be sent', 'no request should be sent', 'mismatch');
  return list;
}

// ---------------------------------------------------------------------------
// A message after the last action: "I expect an error saying invalid email or password"
// ---------------------------------------------------------------------------

const ERROR_SHOWN = ['I expect an error', 'it should show an error', 'an error should appear', 'an error message should be shown', 'there should be an error',
  'I should see an error', 'it should give an error', 'I should get an error message', 'an error should pop up', 'I should see an error message',
  'there should be an error message', 'it should display an error', 'expect an error', 'an error should be displayed', 'I expect to see an error',
  'it should show an error message', 'an error message should appear', 'we should get an error', 'error aana chahiye', 'I expect an error here',
  'it must show an error', 'it should throw an error', 'this should show an error', 'I should be shown an error'];
const NO_ERROR = ['there should be no error', 'I should not see an error', 'it should not show an error', 'no error should appear', 'there should not be any error',
  'I should not get an error', 'no error message should be shown', 'I expect no error', 'there should be no error message', "it shouldn't show an error",
  'no errors should be shown', 'koi error nahi aana chahiye', 'it should not give an error', 'I do not expect an error', 'there should not be an error message'];
const SUCCESS_SHOWN = ['I should see a success message', 'it should show a success message', 'a success message should appear', 'there should be a success message',
  'I expect a success message', 'it should show success', 'a confirmation message should appear', 'I should see a confirmation', 'a success toast should appear',
  'it should say it was successful'];
const NO_SUCCESS = ['I should not see a success message', 'it should not show a success message', 'there should be no success message', 'no success message should appear',
  'it should not show success', 'success nahi dikhna chahiye'];
const FAILS = ['it should fail', 'this should fail', 'it should not work', 'it should not succeed', 'it should be rejected', 'it should not go through', 'it should not be allowed'];
const WORKS = ['it should succeed', 'it should work', 'it should go through', 'it should be successful', 'this should succeed', 'it should be accepted'];

/**
 * @param {{ kind: 'error'|'success'|'none', text?: string, wrongText?: string, subject?: string[], outcome?: boolean }} f
 *   kind     what appeared after the action
 *   subject  what was attempted ("the login", "the save"), for "the login should fail"
 *   outcome  false to leave out "it should fail / work" (when nothing was attempted)
 */
export function messageCases(f) {
  const list = [];
  const say = (id, text, want) => out(list, 'message', id, text, want);
  for (const s of ERROR_SHOWN) say(s, s, f.kind === 'error' ? 'match' : 'mismatch');
  for (const s of NO_ERROR) say(s, s, f.kind === 'error' ? 'mismatch' : 'match');
  for (const s of SUCCESS_SHOWN) say(s, s, f.kind === 'success' ? 'match' : 'mismatch');
  for (const s of NO_SUCCESS) say(s, s, f.kind === 'success' ? 'mismatch' : 'match');
  if (f.kind !== 'none' && f.outcome !== false) {
    for (const s of FAILS) say(s, s, f.kind === 'error' ? 'match' : 'mismatch');
    for (const s of WORKS) say(s, s, f.kind === 'success' ? 'match' : 'mismatch');
    for (const subj of f.subject || []) {
      say('the X should fail', `${the(subj)} should fail`, f.kind === 'error' ? 'match' : 'mismatch');
      say('the X should succeed', `${the(subj)} should succeed`, f.kind === 'success' ? 'match' : 'mismatch');
      say('the X should work', `${the(subj)} should work`, f.kind === 'success' ? 'match' : 'mismatch');
      say('the X should be successful', `${the(subj)} should be successful`, f.kind === 'success' ? 'match' : 'mismatch');
      say('the X should not go through', `${the(subj)} should not go through`, f.kind === 'error' ? 'match' : 'mismatch');
    }
    say('error not success', 'I expect an error, not success', f.kind === 'error' ? 'match' : 'mismatch');
    say('success not error', 'I expect success, not an error', f.kind === 'success' ? 'match' : 'mismatch');
    say('error instead of success', 'it should show an error instead of success', f.kind === 'error' ? 'match' : 'mismatch');
  }
  if (f.text) {
    const noun = f.kind === 'error' ? 'an error' : 'a message';
    for (const [text, want] of [[f.text, 'match'], [f.wrongText, 'mismatch']]) {
      say('saying', `I should see ${noun} saying ${text}`, want);
      say('that says', `there should be ${noun} that says ${text}`, want);
      say('it should say', `it should say ${text}`, want);
      say('I should see text', `I should see ${text}`, want);
      say('message should say', `the ${f.kind === 'error' ? 'error' : 'message'} should say ${text}`, want);
      say('quoted', `I should see "${text}"`, want);
      say('expect saying', `I expect ${noun} saying ${text}`, want);
      say('should appear', `${text} should appear`, want);
      say('with the text', `${noun} with the text ${text} should be shown`, want);
      say('should tell me', `it should tell me ${text}`, want);
      say('message should be', `the ${f.kind === 'error' ? 'error message' : 'message'} should be ${text}`, want);
      say('should be displayed', `${text} should be displayed`, want);
    }
    say('should not say', `it should not say ${f.wrongText}`, 'match');
    say('should not say', `it should not say ${f.text}`, 'mismatch');
  }
  return list;
}

// ---------------------------------------------------------------------------
// Pointing: "this should be disabled" with the mouse over something
// ---------------------------------------------------------------------------

/** @param {{ yes: string[], no: string[] }} f  predicates true / false of what is pointed at ("be disabled", "say Suspended") */
export function pointingCases(f) {
  const list = [];
  const forms = {
    'this should': (p) => `this should ${p}`,
    'this must': (p) => `this must ${p}`,
    'I expect this to': (p) => `I expect this to ${p}`,
    'this one should': (p) => `this one should ${p}`,
    'this should ... here': (p) => `this should ${p} here`,
    'sentence case with stop': (p) => `This should ${p}.`,
    'this has to': (p) => `this has to ${p}`,
    'this needs to': (p) => `this needs to ${p}`
  };
  for (const [id, make] of Object.entries(forms)) {
    for (const p of f.yes) out(list, 'pointing', id, make(p), 'match');
    for (const p of f.no) out(list, 'pointing', id, make(p), 'mismatch');
  }
  return list;
}

// ---------------------------------------------------------------------------
// Noise that surrounds real speech. Applied on top of any case; the verdict must not change.
// ---------------------------------------------------------------------------

const LEADS = ['okay so ', 'um ', 'so basically ', 'and ', 'also ', 'now ', 'alright, ', 'hmm ', 'so ', 'okay, ', 'right, ', 'and then ', 'yeah so ', 'well ', 'uh '];
const TAILS = [' right', ' I think', ' here', ' now', ' okay', ' as well', ' you know', ' at this point', ' I guess', ' for sure'];

export function noisy(cases) {
  return cases.map((c, i) => {
    const lead = LEADS[hash(c.say) % LEADS.length];
    const tail = hash(c.say + 'tail') % 3 === 0 ? TAILS[hash(c.say + i) % TAILS.length] : '';
    const body = c.say.replace(/[.]$/, '');
    return { ...c, say: `${lead}${body.charAt(0).toLowerCase() === body.charAt(0) || /^I\b/.test(body) ? body : body}${tail}`, template: `${c.template} +noise`, family: c.family };
  });
}

export function hash(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}
