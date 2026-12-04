// The ways a tester talks about a service: its status, what a response holds, what it sent to
// other services, how long it took, what it logged. Like templates.js, every phrasing is given
// in the form that should match and the form that should not.

import { hash } from './templates.js';

const out = (list, family, template, say, want) => { if (say) list.push({ family, template, say, want }); };
const an = (w) => (/^[aeiou]/i.test(w) ? 'an' : 'a');

// ---------------------------------------------------------------------------
// The HTTP status: "it should return 404", "I should get not found"
// ---------------------------------------------------------------------------

const STATUS_CODE = {
  'it should return': (c) => `it should return ${c}`,
  'the response should be': (c) => `the response should be ${c}`,
  'the status should be': (c) => `the status should be ${c}`,
  'the status code should be': (c) => `the status code should be ${c}`,
  'I should get a': (c) => `I should get a ${c}`,
  'I should get': (c) => `I should get ${c}`,
  'it should respond with': (c) => `it should respond with ${c}`,
  'respond with a': (c) => `it should respond with a ${c}`,
  'the response status should be': (c) => `the response status should be ${c}`,
  'the api should return': (c) => `the api should return ${c}`,
  'the request should return': (c) => `the request should return ${c}`,
  'it should be': (c) => `it should be ${c}`,
  'the endpoint should return': (c) => `the endpoint should return ${c}`,
  'the server should respond with': (c) => `the server should respond with ${c}`,
  'status N': (c) => `status ${c}`,
  'status code N': (c) => `status code ${c}`,
  'it returns': (c) => `it returns ${c}`,
  'the response is': (c) => `the response is ${c}`,
  'I expect a': (c) => `I expect a ${c}`,
  'I expect a N response': (c) => `I expect a ${c} response`,
  'we should get a N back': (c) => `we should get a ${c} back`,
  'the response code should be': (c) => `the response code should be ${c}`,
  'it should give a': (c) => `it should give a ${c}`,
  'it should come back with': (c) => `it should come back with ${c}`,
  'should return': (c) => `should return ${c}`,
  'I expect it to return': (c) => `I expect it to return ${c}`,
  'I expect the status to be': (c) => `I expect the status to be ${c}`,
  'the http status should be': (c) => `the http status should be ${c}`,
  'it must return': (c) => `it must return ${c}`,
  'it has to return': (c) => `it has to return ${c}`,
  'this should return': (c) => `this should return ${c}`,
  'the status should equal': (c) => `the status should equal ${c}`,
  'a N status': (c) => `it should return a ${c} status`,
  'a N response': (c) => `it should return a ${c} response`,
  'the status is': (c) => `the status is ${c}`,
  'make sure it returns': (c) => `make sure it returns ${c}`,
  'hinglish': (c) => `status ${c} hona chahiye`,
  'sentence case with stop': (c) => `It should return ${c}.`,
  'fillers': (c) => `okay so it should return ${c} right`
};
const STATUS_NOT = {
  'it should not return': (c) => `it should not return ${c}`,
  'the status should not be': (c) => `the status should not be ${c}`,
  "it shouldn't return": (c) => `it shouldn't return ${c}`,
  'I should not get a': (c) => `I should not get a ${c}`,
  'the response should not be': (c) => `the response should not be ${c}`,
  'the status code should not be': (c) => `the status code should not be ${c}`
};
const STATUS_NAME = {
  'it should return NAME': (n) => `it should return ${n}`,
  'the response should be NAME': (n) => `the response should be ${n}`,
  'I should get NAME': (n) => `I should get ${n}`,
  'it should respond with NAME': (n) => `it should respond with ${n}`,
  'it should come back as NAME': (n) => `it should come back as ${n}`,
  'it should be NAME': (n) => `it should be ${n}`,
  'it should return a NAME response': (n) => `it should return ${an(n)} ${n} response`,
  'the api should return NAME': (n) => `the api should return ${n}`,
  'I expect NAME': (n) => `I expect it to return ${n}`,
  'the request should return NAME': (n) => `the request should return ${n}`
};
const STATUS_NAME_ERR = {
  'it should return a NAME error': (n) => `it should return ${an(n)} ${n} error`,
  'I should get a NAME error': (n) => `I should get ${an(n)} ${n} error`
};
const STATUS_NAME_NOT = {
  'it should not return NAME': (n) => `it should not return ${n}`,
  'the response should not be NAME': (n) => `the response should not be ${n}`
};

/** @param {{ code: number, names?: string[], wrong: number, wrongNames?: string[] }} f */
export function statusCases(f) {
  const list = [];
  for (const [id, make] of Object.entries(STATUS_CODE)) {
    out(list, 'status', id, make(f.code), 'match');
    out(list, 'status', id, make(f.wrong), 'mismatch');
  }
  for (const [id, make] of Object.entries(STATUS_NOT)) {
    out(list, 'status', id, make(f.wrong), 'match');
    out(list, 'status', id, make(f.code), 'mismatch');
  }
  const sets = [STATUS_NAME, ...(f.code >= 400 ? [STATUS_NAME_ERR] : [])];
  for (const set of sets) {
    for (const [id, make] of Object.entries(set)) {
      // "It should be created" says that it worked (see outcomeCases), not which status came back.
      for (const n of f.names || []) if (!(id === 'it should be NAME' && /^(?:created|accepted)$/.test(n))) out(list, 'status', id, make(n), 'match');
      for (const n of f.wrongNames || []) out(list, 'status', id, make(n), 'mismatch');
    }
  }
  for (const [id, make] of Object.entries(STATUS_NAME_NOT)) {
    for (const n of f.wrongNames || []) out(list, 'status', id, make(n), 'match');
    for (const n of f.names || []) out(list, 'status', id, make(n), 'mismatch');
  }
  const cls = `${Math.floor(f.code / 100)}xx`;
  const other = `${Math.floor(f.wrong / 100)}xx`;
  out(list, 'status', 'a Nxx', `it should return a ${cls}`, 'match');
  out(list, 'status', 'a Nxx', `the status should be ${cls}`, 'match');
  if (other !== cls) {
    out(list, 'status', 'a Nxx', `it should return a ${other}`, 'mismatch');
    out(list, 'status', 'a Nxx', `it should not return a ${other}`, 'match');
  }
  out(list, 'status', 'a Nxx', `it should not return a ${cls}`, 'mismatch');
  return list;
}

// ---------------------------------------------------------------------------
// Did it work: "it should succeed", "it should return an error"
// ---------------------------------------------------------------------------

const WORKS = ['it should succeed', 'it should work', 'the request should succeed', 'the request should be successful', 'it should go through', 'the call should succeed',
  'it should be successful', 'this should succeed', 'the api call should succeed', 'the response should be ok', 'it should return ok', 'it should return success',
  'the request should work', 'it should not fail', 'the request should not fail', 'I expect it to succeed', 'I expect success', 'it must succeed', 'it should pass',
  'the request should go through', 'it should be accepted', 'success hona chahiye', 'it should return a success response'];
const FAILS = ['it should fail', 'the request should fail', 'it should be rejected', 'it should not succeed', 'it should not work', 'it should not go through',
  'the request should be rejected', 'the request should not succeed', 'the call should fail', 'this should fail', 'I expect it to fail', 'it must fail',
  'the api call should fail', 'it should not be accepted', 'the request should not go through', 'fail hona chahiye'];
const ERROR_BACK = ['it should return an error', 'I should get an error', 'there should be an error', 'it should respond with an error', 'the api should return an error',
  'an error should be returned', 'I expect an error', 'it should give an error', 'I should get an error back', 'the response should be an error',
  'it should return an error message', 'there should be an error message', 'it should send back an error', 'error aana chahiye', 'we should get an error',
  'I should see an error', 'it should come back with an error'];
const NO_ERROR_BACK = ['there should be no error', 'it should not return an error', 'I should not get an error', 'no error should be returned', 'there should not be an error',
  'I expect no error', 'it should not give an error', 'there should be no error message', 'it should not respond with an error', 'koi error nahi aana chahiye',
  'I should not see an error', 'no errors should be returned'];

/**
 * @param {{ ok: boolean, error?: boolean, text?: string, wrongText?: string, noun?: string }} f
 *   ok     whether the request, and what it set off, succeeded
 *   error  whether an error came back (defaults to !ok)
 *   text   words the error (or the message) carries
 */
export function outcomeCases(f) {
  const list = [];
  const error = f.error === undefined ? !f.ok : f.error;
  for (const s of WORKS) out(list, 'outcome', s, s, f.ok ? 'match' : 'mismatch');
  for (const s of FAILS) out(list, 'outcome', s, s, f.ok ? 'mismatch' : 'match');
  for (const s of ERROR_BACK) out(list, 'outcome', s, s, error ? 'match' : 'mismatch');
  for (const s of NO_ERROR_BACK) out(list, 'outcome', s, s, error ? 'mismatch' : 'match');
  if (f.text) {
    const noun = f.noun || 'error';
    for (const [text, want] of [[f.text, 'match'], [f.wrongText, 'mismatch']]) {
      if (!text) continue;
      out(list, 'outcome', 'the error should say', `the ${noun} should say ${text}`, want);
      out(list, 'outcome', 'the error message should be', `the ${noun} message should be ${text}`, want);
      out(list, 'outcome', 'an error saying', `it should return ${an(noun)} ${noun} saying ${text}`, want);
      out(list, 'outcome', 'I should get an error saying', `I should get ${an(noun)} ${noun} saying ${text}`, want);
      out(list, 'outcome', 'an error that says', `there should be ${an(noun)} ${noun} that says ${text}`, want);
      out(list, 'outcome', 'it should say', `it should say ${text}`, want);
      out(list, 'outcome', 'the response should say', `the response should say ${text}`, want);
      out(list, 'outcome', 'the response should contain', `the response should contain ${text}`, want);
      out(list, 'outcome', 'I should see', `I should see ${text}`, want);
      out(list, 'outcome', 'quoted', `the ${noun} should say "${text}"`, want);
      out(list, 'outcome', 'the error should be', `the ${noun} should be ${text}`, want);
      out(list, 'outcome', 'the error should read', `the ${noun} should read ${text}`, want);
      out(list, 'outcome', 'with the message', `it should fail with the message ${text}`, f.ok ? 'mismatch' : want);
      out(list, 'outcome', 'the body should say', `the body should say ${text}`, want);
      out(list, 'outcome', 'it should tell me', `it should tell me ${text}`, want);
    }
    out(list, 'outcome', 'should not say', `the ${noun} should not say ${f.wrongText}`, 'match');
    out(list, 'outcome', 'should not say', `the ${noun} should not say ${f.text}`, 'mismatch');
    out(list, 'outcome', 'the response should not say', `the response should not say ${f.text}`, 'mismatch');
  }
  return list;
}

// ---------------------------------------------------------------------------
// A field of the response, said the way API people say it
// ---------------------------------------------------------------------------

const FIELD_EQ = {
  'the F field should be': (L, x) => `the ${L} field should be ${x}`,
  'F in the response should be': (L, x) => `${L} in the response should be ${x}`,
  'the F in the response should be': (L, x) => `the ${L} in the response should be ${x}`,
  'the returned F should be': (L, x) => `the returned ${L} should be ${x}`,
  'the F should come back as': (L, x) => `the ${L} should come back as ${x}`,
  'the value of F should be': (L, x) => `the value of ${L} should be ${x}`,
  'F should equal': (L, x) => `${L} should equal ${x}`,
  'F should be equal to': (L, x) => `${L} should be equal to ${x}`,
  'the F property should be': (L, x) => `the ${L} property should be ${x}`,
  'the response F should be': (L, x) => `the response ${L} should be ${x}`,
  'the F should be': (L, x) => `the ${L} should be ${x}`,
  'F should be': (L, x) => `${L} should be ${x}`,
  'I expect the F to be': (L, x) => `I expect the ${L} to be ${x}`,
  'the F is': (L, x) => `the ${L} is ${x}`,
  'the F must be': (L, x) => `the ${L} must be ${x}`,
  'the F of the response should be': (L, x) => `the ${L} of the response should be ${x}`,
  'make sure the F is': (L, x) => `make sure the ${L} is ${x}`,
  'the F should match': (L, x) => `the ${L} should match ${x}`,
  'hinglish': (L, x) => `${L} ${x} hona chahiye`,
  'sentence case with stop': (L, x) => `The ${L} should be ${x}.`,
  'fillers': (L, x) => `um so the ${L} should be ${x} I think`
};
const FIELD_NEQ = {
  'the F should not be': (L, x) => `the ${L} should not be ${x}`,
  "the F shouldn't be": (L, x) => `the ${L} shouldn't be ${x}`,
  'the F field should not be': (L, x) => `the ${L} field should not be ${x}`,
  'F in the response should not be': (L, x) => `${L} in the response should not be ${x}`
};
const FIELD_SAYS = {
  'the F should say': (L, x) => `the ${L} should say ${x}`,
  'the F should contain': (L, x) => `the ${L} should contain ${x}`,
  'the F should read': (L, x) => `the ${L} should read ${x}`,
  'the F says': (L, x) => `the ${L} says ${x}`
};

/**
 * @param {{ L: string[], t: (string|number)[], u: (string|number)[], says?: boolean }} f
 *   L labels the field goes by; t true values (ways of writing it); u wrong values
 *   says: false to leave out "should say / contain" (for numbers and flags)
 */
const PLAIN = new Set(['the F should be', 'F should be', 'I expect the F to be', 'the F is', 'the F must be', 'make sure the F is', 'sentence case with stop', 'fillers']);

export function fieldCases(f) {
  const list = [];
  f.L.forEach((L, li) => {
    for (const [id, make] of Object.entries(FIELD_EQ)) {
      // A label that is itself a phrase ("name of the first user") is only said plainly.
      if (li > 0 && (/ of | in /.test(L) ? !PLAIN.has(id) : hash(id + L) % 2 !== 0)) continue;
      if (/ of | in /.test(L) && !PLAIN.has(id)) continue;
      out(list, 'field', id, make(L, f.t[0]), 'match');
      out(list, 'field', id, make(L, f.u[0]), 'mismatch');
    }
    for (const [id, make] of Object.entries(FIELD_NEQ)) {
      out(list, 'field', id, make(L, f.u[0]), 'match');
      out(list, 'field', id, make(L, f.t[0]), 'mismatch');
    }
    if (f.says !== false) {
      for (const [id, make] of Object.entries(FIELD_SAYS)) {
        out(list, 'field', id, make(L, f.t[0]), 'match');
        out(list, 'field', id, make(L, f.u[0]), 'mismatch');
      }
    }
    if (li === 0) {
      for (const t of f.t.slice(1)) out(list, 'field', 'written another way', FIELD_EQ['the F should be'](L, t), 'match');
      for (const u of f.u.slice(1)) out(list, 'field', 'written another way', FIELD_EQ['the F should be'](L, u), 'mismatch');
    }
  });
  return list;
}

// ---------------------------------------------------------------------------
// Is it there: "the response should have an id", "it should not return the password"
// ---------------------------------------------------------------------------

const PRESENT = {
  'the response should have a F': (F) => `the response should have ${an(F)} ${F}`,
  'the response should include a F': (F) => `the response should include ${an(F)} ${F}`,
  'the response should contain a F': (F) => `the response should contain ${an(F)} ${F}`,
  'there should be a F': (F) => `there should be ${an(F)} ${F}`,
  'there should be a F in the response': (F) => `there should be ${an(F)} ${F} in the response`,
  'the F should be present': (F) => `the ${F} should be present`,
  'the F should exist': (F) => `the ${F} should exist`,
  'the F should be there': (F) => `the ${F} should be there`,
  'the F should be included': (F) => `the ${F} should be included`,
  'the F should be returned': (F) => `the ${F} should be returned`,
  'it should return a F': (F) => `it should return ${an(F)} ${F}`,
  'I should get a F back': (F) => `I should get ${an(F)} ${F} back`,
  'the F should not be missing': (F) => `the ${F} should not be missing`,
  'the F field should be present': (F) => `the ${F} field should be present`,
  'the response should have a F field': (F) => `the response should have ${an(F)} ${F} field`,
  'the body should have a F': (F) => `the body should have ${an(F)} ${F}`,
  'the F should be in the response': (F) => `the ${F} should be in the response`,
  'I should get a F': (F) => `I should get ${an(F)} ${F}`,
  'it should include the F': (F) => `it should include the ${F}`,
  'the response has a F': (F) => `the response has ${an(F)} ${F}`,
  'I expect a F in the response': (F) => `I expect ${an(F)} ${F} in the response`,
  'the response must include a F': (F) => `the response must include ${an(F)} ${F}`
};
const ABSENT = {
  'the response should not have a F': (F) => `the response should not have ${an(F)} ${F}`,
  'the response should not include a F': (F) => `the response should not include ${an(F)} ${F}`,
  'the response should not contain a F': (F) => `the response should not contain ${an(F)} ${F}`,
  'there should be no F': (F) => `there should be no ${F}`,
  'there should not be a F': (F) => `there should not be ${an(F)} ${F}`,
  'the F should not be present': (F) => `the ${F} should not be present`,
  'the F should not be returned': (F) => `the ${F} should not be returned`,
  'it should not return a F': (F) => `it should not return ${an(F)} ${F}`,
  'the F should be missing': (F) => `the ${F} should be missing`,
  'the F should not be included': (F) => `the ${F} should not be included`,
  'the F should not be in the response': (F) => `the ${F} should not be in the response`,
  'the response should have no F': (F) => `the response should have no ${F}`,
  'it should not expose the F': (F) => `it should not include the ${F}`,
  'the F should not be there': (F) => `the ${F} should not be there`,
  'the response should not have a F field': (F) => `the response should not have ${an(F)} ${F} field`,
  "the response shouldn't have a F": (F) => `the response shouldn't have ${an(F)} ${F}`,
  'I should not get a F': (F) => `I should not get ${an(F)} ${F}`
};

/** @param {{ has: string[], lacks: string[] }} f  field names that are / are not in the response */
export function presenceCases(f) {
  const list = [];
  f.has.forEach((F, i) => {
    for (const [id, make] of Object.entries(PRESENT)) if (i === 0 || hash(id + F) % 3 === 0) out(list, 'presence', id, make(F), 'match');
    for (const [id, make] of Object.entries(ABSENT)) if (i === 0 || hash(id + F) % 3 === 0) out(list, 'presence', id, make(F), 'mismatch');
  });
  f.lacks.forEach((F, i) => {
    for (const [id, make] of Object.entries(PRESENT)) if (i === 0 || hash(id + F) % 3 === 0) out(list, 'presence', id, make(F), 'mismatch');
    for (const [id, make] of Object.entries(ABSENT)) if (i === 0 || hash(id + F) % 3 === 0) out(list, 'presence', id, make(F), 'match');
  });
  return list;
}

// ---------------------------------------------------------------------------
// Null, empty, set
// ---------------------------------------------------------------------------

const IS_EMPTY = ['should be null', 'should be empty', 'should not be set', 'should be blank', 'is null', 'must be null', 'should be nil', 'should not be populated', 'should not be defined'];
const IS_SET = ['should not be null', 'should not be empty', 'should be set', 'should be populated', 'should be defined', 'is not null', 'must not be empty', "shouldn't be null", 'should not be blank'];

/** @param {{ empty: string[], set: string[] }} f  field labels that are null or empty / that hold something */
export function nullCases(f) {
  const list = [];
  for (const F of f.empty) {
    for (const p of IS_EMPTY) out(list, 'null', p, `the ${F} ${p}`, 'match');
    for (const p of IS_SET) out(list, 'null', p, `the ${F} ${p}`, 'mismatch');
  }
  for (const F of f.set) {
    for (const p of IS_EMPTY) out(list, 'null', p, `the ${F} ${p}`, 'mismatch');
    for (const p of IS_SET) out(list, 'null', p, `the ${F} ${p}`, 'match');
  }
  return list;
}

// ---------------------------------------------------------------------------
// What kind of value: "the id should be a number"
// ---------------------------------------------------------------------------

const FORMAT_WORDS = {
  number: ['a number', 'numeric'], integer: ['an integer', 'a whole number'], string: ['a string'], boolean: ['a boolean'],
  array: ['an array', 'a list'], object: ['an object'], date: ['a date', 'a timestamp'], email: ['a valid email', 'an email address'],
  url: ['a url'], uuid: ['a uuid'], positive: ['positive'], negative: ['negative']
};

/** @param {{ F: string[], is: string[], isnt: string[] }} f  formats that hold / do not hold for the field */
export function formatCases(f) {
  const list = [];
  for (const F of f.F) {
    for (const [formats, yes] of [[f.is, true], [f.isnt, false]]) {
      for (const fmt of formats) {
        for (const w of FORMAT_WORDS[fmt]) {
          out(list, 'format', `should be ${fmt}`, `the ${F} should be ${w}`, yes ? 'match' : 'mismatch');
          out(list, 'format', `F should be ${fmt}`, `${F} should be ${w}`, yes ? 'match' : 'mismatch');
          out(list, 'format', `must be ${fmt}`, `the ${F} must be ${w}`, yes ? 'match' : 'mismatch');
          out(list, 'format', `should not be ${fmt}`, `the ${F} should not be ${w}`, yes ? 'mismatch' : 'match');
          out(list, 'format', `is ${fmt}`, `the ${F} is ${w}`, yes ? 'match' : 'mismatch');
          out(list, 'format', `I expect ${fmt}`, `I expect the ${F} to be ${w}`, yes ? 'match' : 'mismatch');
        }
      }
    }
  }
  return list;
}

// ---------------------------------------------------------------------------
// How many came back: "it should return 3 users"
// ---------------------------------------------------------------------------

const API_COUNT = {
  'it should return': (N, c) => `it should return ${c} ${N}`,
  'I should get': (N, c) => `I should get ${c} ${N}`,
  'I should get back': (N, c) => `I should get ${c} ${N} back`,
  'the response should have': (N, c) => `the response should have ${c} ${N}`,
  'the response should contain': (N, c) => `the response should contain ${c} ${N}`,
  'the response should include': (N, c) => `the response should include ${c} ${N}`,
  'should be returned': (N, c) => `${c} ${N} should be returned`,
  'it should give me': (N, c) => `it should give me ${c} ${N}`,
  'there should be in the response': (N, c) => `there should be ${c} ${N} in the response`,
  'the api should return': (N, c) => `the api should return ${c} ${N}`,
  'it returns': (N, c) => `it returns ${c} ${N}`,
  'we should get': (N, c) => `we should get ${c} ${N}`,
  'it should come back with': (N, c) => `it should come back with ${c} ${N}`,
  'the list should have': (N, c) => `the ${N} list should have ${c} entries`,
  'the array should have': (N, c) => `the ${N} array should have ${c} items`,
  'the response should list': (N, c) => `the response should list ${c} ${N}`,
  'I expect back': (N, c) => `I expect ${c} ${N} back`,
  'there should be exactly': (N, c) => `there should be exactly ${c} ${N} in the response`
};
const API_COUNT_CMP = {
  'at least': [(N, c) => `it should return at least ${c} ${N}`, (a, x) => a >= x],
  'at most': [(N, c) => `it should return at most ${c} ${N}`, (a, x) => a <= x],
  'more than': [(N, c) => `it should return more than ${c} ${N}`, (a, x) => a > x],
  'fewer than': [(N, c) => `it should return fewer than ${c} ${N}`, (a, x) => a < x],
  'no more than': [(N, c) => `it should return no more than ${c} ${N}`, (a, x) => a <= x],
  'N or more': [(N, c) => `it should return ${c} or more ${N}`, (a, x) => a >= x]
};
const API_NONE = ['it should return no {N}', 'it should not return any {N}', 'I should get no {N}', 'the response should have no {N}', 'no {N} should be returned', 'I should not get any {N}'];

/** @param {{ N: string[], c: number, w: number, lists?: boolean }} f  nouns, how many came back, a wrong number */
export function apiCountCases(f) {
  const list = [];
  f.N.forEach((N, ni) => {
    for (const [id, make] of Object.entries(API_COUNT)) {
      if (ni > 0 && hash(id + N) % 2 !== 0) continue;
      if (/list|array/.test(id) && f.lists === false) continue;
      out(list, 'apicount', id, make(N, f.c), 'match');
      out(list, 'apicount', id, make(N, f.w), 'mismatch');
    }
    if (ni === 0) {
      for (const [id, [make, holds]] of Object.entries(API_COUNT_CMP)) {
        for (const x of [f.c - 1, f.c, f.c + 1]) if (x >= 0) out(list, 'apicount', id, make(N, x), holds(f.c, x) ? 'match' : 'mismatch');
      }
      for (const s of API_NONE) out(list, 'apicount', s, s.replace('{N}', N), f.c === 0 ? 'match' : 'mismatch');
    }
  });
  return list;
}

// ---------------------------------------------------------------------------
// What it did to other services
// ---------------------------------------------------------------------------

const CALLED = {
  'it should call P': (P) => `it should call ${P}`,
  'P should be called': (P) => `${P} should be called`,
  'it should notify P': (P) => `it should notify ${P}`,
  'a request should be sent to P': (P) => `a request should be sent to ${P}`,
  'it should send a request to P': (P) => `it should send a request to ${P}`,
  'it should hit P': (P) => `it should hit ${P}`,
  'the P api should be called': (P) => `the ${P} api should be called`,
  'it should call the P api': (P) => `it should call the ${P} api`,
  'P should be notified': (P) => `${P} should be notified`,
  'it should talk to P': (P) => `it should talk to ${P}`,
  'it should reach out to P': (P) => `it should reach out to ${P}`,
  'there should be a call to P': (P) => `there should be a call to ${P}`,
  'it should make a request to P': (P) => `it should make a request to ${P}`,
  'I expect a call to P': (P) => `I expect a call to ${P}`,
  'the service should call P': (P) => `the service should call ${P}`,
  'the backend should call P': (P) => `the backend should call ${P}`,
  'it calls P': (P) => `it calls ${P}`,
  'hinglish': (P) => `${P} call hona chahiye`
};
const NOT_CALLED = {
  'it should not call P': (P) => `it should not call ${P}`,
  'P should not be called': (P) => `${P} should not be called`,
  'no request should be sent to P': (P) => `no request should be sent to ${P}`,
  'it should not notify P': (P) => `it should not notify ${P}`,
  'it should not hit P': (P) => `it should not hit ${P}`,
  "it shouldn't call P": (P) => `it shouldn't call ${P}`,
  'there should be no call to P': (P) => `there should be no call to ${P}`,
  'the P api should not be called': (P) => `the ${P} api should not be called`,
  'it should never call P': (P) => `it should never call ${P}`
};
const CALL_OK = ['the {P} call should succeed', 'the {P} request should succeed', '{P} should return ok', 'the call to {P} should succeed', 'the {P} call should be successful', 'the {P} api call should succeed', 'the {P} call should not fail'];
const CALL_FAILS = ['the {P} call should fail', 'the {P} request should fail', 'the call to {P} should fail', 'the {P} call should not succeed', 'the {P} api call should fail'];

/**
 * @param {{ P: string[], times: number, ok?: boolean }} f
 *   P      names the service goes by ("Slack", "slack")
 *   times  how many calls it got because of the request
 *   ok     whether the call succeeded (when times > 0)
 */
export function calledCases(f) {
  const list = [];
  const called = f.times > 0;
  for (const P of f.P) {
    for (const [id, make] of Object.entries(CALLED)) out(list, 'called', id, make(P), called ? 'match' : 'mismatch');
    for (const [id, make] of Object.entries(NOT_CALLED)) out(list, 'called', id, make(P), called ? 'mismatch' : 'match');
    const said = (n) => (n === 1 ? 'once' : n === 2 ? 'twice' : `${n} times`);
    out(list, 'called', 'it should call P once', `it should call ${P} ${said(f.times || 1)}`, called ? 'match' : 'mismatch');
    out(list, 'called', 'P should be called once', `${P} should be called ${said(f.times || 1)}`, called ? 'match' : 'mismatch');
    out(list, 'called', 'it should call P N times (wrong)', `it should call ${P} ${said((f.times || 1) + 1)}`, 'mismatch');
    if (called && f.ok !== undefined) {
      for (const s of CALL_OK) out(list, 'called', s, s.replace('{P}', P), f.ok ? 'match' : 'mismatch');
      for (const s of CALL_FAILS) out(list, 'called', s, s.replace('{P}', P), f.ok ? 'mismatch' : 'match');
    }
  }
  return list;
}

const SENT = {
  'a P message should be sent': (P) => `a ${P} message should be sent`,
  'a message should be sent to P': (P) => `a message should be sent to ${P}`,
  'it should send a message to P': (P) => `it should send a message to ${P}`,
  'it should post a message to P': (P) => `it should post a message to ${P}`,
  'a message should be posted to P': (P) => `a message should be posted to ${P}`,
  'there should be a P message': (P) => `there should be a ${P} message`,
  'it should send a P message': (P) => `it should send a ${P} message`,
  'a message should be sent': () => 'a message should be sent',
  'it should send a message': () => 'it should send a message',
  'it should post a message': () => 'it should post a message',
  'I should see a message': () => 'I should see a message',
  'a notification should be sent': () => 'a notification should be sent',
  'there should be a message': () => 'there should be a message',
  'I expect a message': () => 'I expect a message',
  'a P notification should be sent': (P) => `a ${P} notification should be sent`,
  'a message should go out': () => 'a message should go out',
  'hinglish': () => 'message aana chahiye'
};
const NOT_SENT = {
  'no message should be sent': () => 'no message should be sent',
  'it should not send a message': () => 'it should not send a message',
  'it should not post a message to P': (P) => `it should not post a message to ${P}`,
  'no P message should be sent': (P) => `no ${P} message should be sent`,
  'there should be no message': () => 'there should be no message',
  'a message should not be sent': () => 'a message should not be sent',
  'I should not see a message': () => 'I should not see a message',
  'it should not send a P message': (P) => `it should not send a ${P} message`,
  'no notification should be sent': () => 'no notification should be sent'
};

/**
 * @param {{ P: string[], sent: boolean, text?: string, wrongText?: string, to?: string[], wrongTo?: string[] }} f
 *   text   words the message carries; to: names of where it went (as spoken: "orders")
 */
export function messageSentCases(f) {
  const list = [];
  for (const P of f.P) {
    for (const [id, make] of Object.entries(SENT)) out(list, 'sent', id, make(P), f.sent ? 'match' : 'mismatch');
    for (const [id, make] of Object.entries(NOT_SENT)) out(list, 'sent', id, make(P), f.sent ? 'mismatch' : 'match');
    if (!f.sent || !f.text) continue;
    for (const [text, want] of [[f.text, 'match'], [f.wrongText, 'mismatch']]) {
      out(list, 'sent', 'the P message should say', `the ${P} message should say ${text}`, want);
      out(list, 'sent', 'the message should say', `the message should say ${text}`, want);
      out(list, 'sent', 'it should post a message saying', `it should post a message saying ${text}`, want);
      out(list, 'sent', 'a message saying X should be sent', `a message saying ${text} should be sent`, want);
      out(list, 'sent', 'a P message saying X should be sent', `a ${P} message saying ${text} should be sent`, want);
      out(list, 'sent', 'the P message should contain', `the ${P} message should contain ${text}`, want);
      out(list, 'sent', 'the message should include', `the message should include ${text}`, want);
      out(list, 'sent', 'I should see a message saying', `I should see a message saying ${text}`, want);
      out(list, 'sent', 'it should send a message that says', `it should send a message that says ${text}`, want);
      out(list, 'sent', 'the message should read', `the message should read ${text}`, want);
      out(list, 'sent', 'there should be a message saying', `there should be a message saying ${text}`, want);
      out(list, 'sent', 'the notification should say', `the notification should say ${text}`, want);
    }
    out(list, 'sent', 'the message should not say', `the message should not say ${f.wrongText}`, 'match');
    out(list, 'sent', 'the message should not say', `the message should not say ${f.text}`, 'mismatch');
    for (const [names, want] of [[f.to || [], 'match'], [f.wrongTo || [], 'mismatch']]) {
      for (const to of names) {
        out(list, 'sent', 'the message should be sent to the X channel', `the message should be sent to the ${to} channel`, want);
        out(list, 'sent', 'a message should be posted to the X channel', `a message should be posted to the ${to} channel`, want);
        out(list, 'sent', 'it should post a message to the X channel', `it should post a message to the ${to} channel`, want);
        out(list, 'sent', 'it should send a message to the X channel', `it should send a message to the ${to} channel`, want);
        out(list, 'sent', 'a message should be sent to X', `a message should be sent to ${to}`, want);
        out(list, 'sent', 'there should be a message in the X channel', `there should be a message in the ${to} channel`, want);
        out(list, 'sent', 'I should see a message in the X channel', `I should see a message in the ${to} channel`, want);
        out(list, 'sent', 'a P message should be sent to the X channel', `a ${P} message should be sent to the ${to} channel`, want);
      }
    }
  }
  return list;
}

// ---------------------------------------------------------------------------
// How long it took
// ---------------------------------------------------------------------------

/** @param {{ under: number[], over: number[] }} f  limits in ms that the request was under / over */
export function timingCases(f) {
  const list = [];
  const forms = {
    'it should respond in under N ms': (n) => `it should respond in under ${n} ms`,
    'it should take less than N ms': (n) => `it should take less than ${n} ms`,
    'the response time should be under N ms': (n) => `the response time should be under ${n} ms`,
    'it should return within N milliseconds': (n) => `it should return within ${n} milliseconds`,
    'the request should take less than N ms': (n) => `the request should take less than ${n} ms`,
    'it should respond within N ms': (n) => `it should respond within ${n} ms`,
    'it should come back in under N ms': (n) => `it should come back in under ${n} ms`,
    'the response should take less than N ms': (n) => `the response should take less than ${n} ms`,
    'it should finish in under N ms': (n) => `it should finish in under ${n} ms`,
    'the api should respond in under N ms': (n) => `the api should respond in under ${n} ms`
  };
  for (const [id, make] of Object.entries(forms)) {
    for (const n of f.under) out(list, 'timing', id, make(n), 'match');
    for (const n of f.over) out(list, 'timing', id, make(n), 'mismatch');
  }
  const seconds = (ms) => ms / 1000;
  for (const n of f.under.filter((x) => x % 1000 === 0)) {
    out(list, 'timing', 'in seconds', `it should respond in under ${seconds(n)} ${seconds(n) === 1 ? 'second' : 'seconds'}`, 'match');
    out(list, 'timing', 'in seconds', `it should take less than ${seconds(n)} ${seconds(n) === 1 ? 'second' : 'seconds'}`, 'match');
    if (n === 1000) out(list, 'timing', 'within a second', 'it should respond within a second', 'match');
  }
  return list;
}

// ---------------------------------------------------------------------------
// What it logged
// ---------------------------------------------------------------------------

const NO_LOG_ERRORS = ['there should be no errors in the logs', 'no errors in the logs', 'the logs should be clean', 'it should not log an error', 'no error should be logged',
  'there should be no error in the log', 'the logs should have no errors', 'there should not be any errors in the logs', 'the server logs should be clean', 'no errors should be logged'];
const LOG_ERRORS = ['an error should be logged', 'it should log an error', 'there should be an error in the logs', 'the logs should have an error', 'there should be errors in the logs'];

/** @param {{ errors: boolean, says?: string[], lacks?: string[] }} f */
export function logCases(f) {
  const list = [];
  for (const s of NO_LOG_ERRORS) out(list, 'logs', s, s, f.errors ? 'mismatch' : 'match');
  for (const s of LOG_ERRORS) out(list, 'logs', s, s, f.errors ? 'match' : 'mismatch');
  for (const [texts, want] of [[f.says || [], 'match'], [f.lacks || [], 'mismatch']]) {
    for (const t of texts) {
      out(list, 'logs', 'the log should say', `the log should say ${t}`, want);
      out(list, 'logs', 'the logs should contain', `the logs should contain ${t}`, want);
      out(list, 'logs', 'it should log', `it should log ${t}`, want);
      out(list, 'logs', 'should be logged', `${t} should be logged`, want);
      out(list, 'logs', 'the server log should mention', `the server log should mention ${t}`, want);
      out(list, 'logs', 'the logs should include', `the logs should include ${t}`, want);
      out(list, 'logs', 'the output should say', `the output should say ${t}`, want);
      out(list, 'logs', 'quoted', `the log should say "${t}"`, want);
      out(list, 'logs', 'the log should not say', `the log should not say ${t}`, want === 'match' ? 'mismatch' : 'match');
      out(list, 'logs', 'the logs should not contain', `the logs should not contain ${t}`, want === 'match' ? 'mismatch' : 'match');
    }
  }
  return list;
}

// ---------------------------------------------------------------------------
// Things that cannot be said of a service: no verdict either way
// ---------------------------------------------------------------------------

export function noPageCases() {
  const list = [];
  for (const s of ['I should be on the dashboard page', 'the url should contain users', 'the page title should be Users', 'it should take me to the login page',
    'I should stay on the same page', 'the submit button should be disabled', 'the save button should be visible', 'the modal should be open',
    'the checkbox should be checked', 'the dropdown should say English', 'the heading should say Welcome']) out(list, 'nopage', s, s, 'none');
  return list;
}
