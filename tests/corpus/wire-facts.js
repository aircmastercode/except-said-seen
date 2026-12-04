// What is true at each checkpoint of the two service recordings (tests/fixtures/record-wire.mjs):
// "api", a REST backend on its own, and "bot", the same backend calling a chat service and a
// payment provider and answering chat events. Every fact here was checked against the fixture
// by hand (tests/fixtures/service/).

import { numberCases, textCases, stateCases, seeCases, countCases, changeCases } from './templates.js';
import {
  statusCases, outcomeCases, fieldCases, presenceCases, nullCases, formatCases, apiCountCases, calledCases, messageSentCases, timingCases,
  logCases, noPageCases
} from './wire-templates.js';

const at = (app, mark, ...lists) => lists.flat().map((c) => ({ app, at: mark, ...c }));
/** Sentences given one by one, where a family of templates would not fit. */
const say = (family, want, ...sentences) => sentences.map((s) => ({ family, template: s, say: s, want }));

const ACTIVE = { yes: ['active'], no: ['inactive'] };
const INACTIVE = { yes: ['inactive'], no: ['active'] };

// ---------------------------------------------------------------------------
// api: a REST backend
// ---------------------------------------------------------------------------

const api = [
  ...at('api', 'health',
    statusCases({ code: 200, wrong: 404, wrongNames: ['not found', 'unauthorized'] }),
    outcomeCases({ ok: true }),
    timingCases({ under: [500, 1000, 2000], over: [] }),
    logCases({ errors: false })),

  // { users: [Asha admin active, Bilal editor active, Chitra viewer inactive], total: 5, page: 1, pages: 2 }
  ...at('api', 'users',
    statusCases({ code: 200, wrong: 500, wrongNames: ['internal server error', 'forbidden'] }),
    outcomeCases({ ok: true }),
    countCases({ N: ['users'], c: 3, w: 4, C: ['response'], total: false }),
    apiCountCases({ N: ['users', 'results'], c: 3, w: 5 }),
    numberCases({ L: ['total'], n: 5, w: 6 }),
    numberCases({ L: ['pages'], n: 2, w: 3 }),
    numberCases({ L: ['page'], n: 1, w: 2 }),
    fieldCases({ L: ["first user's name", 'name of the first user'], t: ['Asha Rao'], u: ['Bilal Khan'] }),
    fieldCases({ L: ["second user's role", 'role of the second user'], t: ['editor'], u: ['admin'] }),
    fieldCases({ L: ["Bilal Khan's role", 'role of Bilal Khan'], t: ['editor'], u: ['viewer'] }),
    fieldCases({ L: ["Chitra Iyer's email", 'email of Chitra Iyer'], t: ['chitra@ledger.test'], u: ['asha@ledger.test'] }),
    fieldCases({ L: ["last user's name"], t: ['Chitra Iyer'], u: ['Asha Rao'] }),
    textCases({ L: ['first user'], t: ['Asha Rao'], u: ['Bilal Khan'], only: ['should be', 'is', 'I expect to be'] }),
    textCases({ L: ['last user'], t: ['Chitra Iyer'], u: ['Asha Rao'], only: ['should be', 'is'] }),
    stateCases({ L: ['first user'], ...ACTIVE }),
    stateCases({ L: ['third user', 'last user'], ...INACTIVE }),
    seeCases({ yes: ['Asha Rao', 'Bilal Khan', 'chitra@ledger.test'], no: ['Dev Patel', 'Esha Gupta', 'farhan@ledger.test'] }),
    presenceCases({ has: ['total'], lacks: ['password', 'token', 'cursor'] }),
    formatCases({ F: ['total'], is: ['number', 'integer', 'positive'], isnt: ['string', 'boolean', 'negative'] }),
    formatCases({ F: ['users'], is: ['array'], isnt: ['object', 'string'] }),
    formatCases({ F: ["first user's email"], is: ['email', 'string'], isnt: ['number', 'url'] }),
    logCases({ errors: false }),
    // Three users with three roles, and nothing said about which: no verdict either way.
    say('ambiguous', 'none', 'the role should be admin', 'the name should be Asha Rao', 'the email should be asha@ledger.test', 'the role should not be admin'),
    say('quantified', 'mismatch', 'every user should be active', 'all users should be active', 'all the users should be active', 'all the roles should be editor'),
    say('total', 'match', 'the total number of users should be 5', 'the number of users should be 3', 'the number of users should be 5'),
    say('total', 'mismatch', 'the total number of users should be 4', 'the number of users should be 4', 'the total number of users should be 2'),
    say('header', 'match', 'the total count header should be 5', 'the x total count header should be 5', 'the cache control header should be no-store', 'there should be a cache control header', 'the response should have a request id header'),
    say('header', 'mismatch', 'the total count header should be 6', 'the cache control header should be public', 'there should be a location header', 'the x total count header should be 3')),

  // role=editor: Bilal and Dev
  ...at('api', 'users-editors',
    countCases({ N: ['users'], c: 2, w: 3, total: false }),
    apiCountCases({ N: ['users', 'results'], c: 2, w: 3 }),
    numberCases({ L: ['total'], n: 2, w: 5 }),
    fieldCases({ L: ['role'], t: ['editor'], u: ['admin'] }),
    seeCases({ yes: ['Bilal Khan', 'Dev Patel'], no: ['Asha Rao', 'Chitra Iyer'] }),
    say('quantified', 'match', 'every user should be active', 'all users should be active', 'all the roles should be editor'),
    say('quantified', 'mismatch', 'all the roles should be admin')),

  // { id: 1, name, email, role: admin, active: true, address: { city, pin }, tags: [founder, billing], lastLogin, loginCount: 42 }
  ...at('api', 'user-1',
    statusCases({ code: 200, wrong: 404, wrongNames: ['not found', 'forbidden'] }),
    outcomeCases({ ok: true }),
    fieldCases({ L: ['name', 'user name', "user's name"], t: ['Asha Rao'], u: ['Bilal Khan'] }),
    fieldCases({ L: ['email', "user's email", 'email address'], t: ['asha@ledger.test'], u: ['bilal@ledger.test'] }),
    fieldCases({ L: ['role', 'user role'], t: ['admin'], u: ['editor'] }),
    fieldCases({ L: ['city', 'address city', "user's city"], t: ['Bengaluru'], u: ['Mumbai'] }),
    numberCases({ L: ['pin'], n: 560001, w: 400001 }),
    numberCases({ L: ['id', 'user id'], n: 1, w: 2 }),
    numberCases({ L: ['login count'], n: 42, w: 41 }),
    stateCases({ L: ['user'], ...ACTIVE }),
    countCases({ N: ['tags'], c: 2, w: 3 }),
    apiCountCases({ N: ['tags'], c: 2, w: 1 }),
    nullCases({ empty: [], set: ['last login', 'name', 'tags'] }),
    formatCases({ F: ['id'], is: ['number', 'integer', 'positive'], isnt: ['string', 'boolean'] }),
    formatCases({ F: ['email'], is: ['email', 'string'], isnt: ['number', 'url', 'date'] }),
    formatCases({ F: ['last login'], is: ['date', 'string'], isnt: ['number', 'email'] }),
    formatCases({ F: ['name'], is: ['string'], isnt: ['number', 'boolean', 'email'] }),
    formatCases({ F: ['active'], is: ['boolean'], isnt: ['string', 'number'] }),
    formatCases({ F: ['tags'], is: ['array'], isnt: ['object', 'string'] }),
    formatCases({ F: ['address'], is: ['object'], isnt: ['array', 'string'] }),
    formatCases({ F: ['login count'], is: ['number', 'integer', 'positive'], isnt: ['string', 'negative'] }),
    presenceCases({ has: ['email', 'role', 'address'], lacks: ['password', 'token', 'salary'] }),
    seeCases({ yes: ['Asha Rao', 'Bengaluru', 'founder'], no: ['Bilal Khan', 'Mumbai'] }),
    noPageCases(),
    say('flag', 'match', 'active should be true', 'the active flag should be true', 'the user should be an admin', 'the user is an admin', 'active should not be false'),
    say('flag', 'mismatch', 'active should be false', 'the user should be an editor', 'the user should be a viewer', 'active should not be true'),
    say('list', 'match', 'the tags should contain founder', 'the tags should include billing', 'the first tag should be founder', 'the last tag should be billing', 'the tags should not contain admin'),
    say('list', 'mismatch', 'the tags should contain admin', 'the first tag should be billing', 'the tags should include support', 'the tags should not contain founder')),

  ...at('api', 'user-2',
    nullCases({ empty: ['last login'], set: ['name', 'email'] }),
    numberCases({ L: ['login count'], n: 0, w: 1 }),
    fieldCases({ L: ['role'], t: ['editor'], u: ['admin'] }),
    stateCases({ L: ['user'], ...ACTIVE }),
    countCases({ N: ['tags'], c: 1, w: 2 })),

  ...at('api', 'user-3',
    stateCases({ L: ['user'], ...INACTIVE }),
    nullCases({ empty: ['tags'], set: ['name'] }),
    countCases({ N: ['tags'], c: 0, w: 1 }),
    say('flag', 'match', 'active should be false'),
    say('flag', 'mismatch', 'active should be true')),

  ...at('api', 'user-missing',
    statusCases({ code: 404, names: ['not found'], wrong: 200, wrongNames: ['unauthorized', 'forbidden', 'bad request'] }),
    outcomeCases({ ok: false, text: 'user not found', wrongText: 'order not found' }),
    presenceCases({ has: [], lacks: ['name', 'email'] })),

  // { error: 'Validation failed', errors: [{ field: name, message: Name is required }, { field: email, message: Email is invalid }] }
  ...at('api', 'create-invalid',
    statusCases({ code: 422, names: ['unprocessable entity', 'unprocessable'], wrong: 201, wrongNames: ['created', 'bad request'] }),
    outcomeCases({ ok: false, text: 'validation failed', wrongText: 'user created' }),
    say('errors', 'match', 'I should see name is required', 'the response should contain email is invalid', 'it should say name is required', 'I should see email is invalid'),
    say('errors', 'mismatch', 'I should see password is required', 'the response should contain email is required')),

  ...at('api', 'create-duplicate',
    statusCases({ code: 409, names: ['conflict'], wrong: 201, wrongNames: ['created'] }),
    outcomeCases({ ok: false, text: 'a user with that email already exists', wrongText: 'email is invalid' })),

  // 201 { id: 6, name: Farhan Ali, email, role: editor, active: true, address: null, tags: [], lastLogin: null, loginCount: 0 }
  ...at('api', 'created',
    statusCases({ code: 201, names: ['created'], wrong: 200, wrongNames: ['conflict', 'bad request'] }),
    outcomeCases({ ok: true }),
    fieldCases({ L: ['name'], t: ['Farhan Ali'], u: ['Asha Rao'] }),
    fieldCases({ L: ['role'], t: ['editor'], u: ['viewer'] }),
    numberCases({ L: ['id'], n: 6, w: 5 }),
    nullCases({ empty: ['address', 'last login', 'tags'], set: ['name', 'email'] }),
    logCases({ errors: false, says: ['user created'], lacks: ['user deleted'] }),
    say('header', 'match', 'the location header should be /api/users/6', 'there should be a location header', 'the response should have a location header'),
    say('header', 'mismatch', 'the location header should be /api/users/7', 'there should be a retry after header')),

  ...at('api', 'users-after',
    changeCases({ L: ['total'], from: 5, to: 6 }),
    numberCases({ L: ['total'], n: 6, w: 5 }),
    countCases({ N: ['users'], c: 3, w: 4, total: false })),

  ...at('api', 'users-all',
    countCases({ N: ['users'], c: 6, w: 5, total: false }),
    apiCountCases({ N: ['users'], c: 6, w: 3 }),
    fieldCases({ L: ["last user's name"], t: ['Farhan Ali'], u: ['Esha Gupta'] })),

  // PATCH /api/users/2 { role: admin }: the same user as "user-2", where the role was editor
  ...at('api', 'patched',
    fieldCases({ L: ['role'], t: ['admin'], u: ['editor'] }),
    say('change', 'match', 'the role should change from editor to admin', 'the role should go from editor to admin', 'the role should change', 'the role should be updated', 'the name should stay the same', 'the name should not change'),
    say('change', 'mismatch', 'the role should change from viewer to admin', 'the role should stay the same', 'the name should change', 'the role should not change')),

  ...at('api', 'deleted',
    statusCases({ code: 204, names: ['no content'], wrong: 200, wrongNames: ['not found'] }),
    outcomeCases({ ok: true }),
    say('empty', 'match', 'the response should be empty', 'it should return nothing', 'the body should be empty', 'it should return an empty response', 'the response body should be empty'),
    say('empty', 'mismatch', 'the response should not be empty', 'the body should not be empty')),

  ...at('api', 'login-bad',
    statusCases({ code: 401, names: ['unauthorized'], wrong: 200, wrongNames: ['forbidden', 'not found'] }),
    outcomeCases({ ok: false, text: 'invalid email or password', wrongText: 'account locked' }),
    presenceCases({ has: [], lacks: ['token'] })),

  // 200 { token: (hidden), expiresIn: 3600, user: { id: 1, name: Asha Rao, role: admin } }
  ...at('api', 'login-ok',
    outcomeCases({ ok: true }),
    presenceCases({ has: ['token'], lacks: ['password'] }),
    nullCases({ empty: [], set: ['token'] }),
    numberCases({ L: ['expires in'], n: 3600, w: 60 }),
    fieldCases({ L: ['user name', "user's name"], t: ['Asha Rao'], u: ['Bilal Khan'] }),
    fieldCases({ L: ['user role'], t: ['admin'], u: ['editor'] }),
    // What a secret is was never recorded, so it cannot be compared: no verdict.
    say('secret', 'none', 'the token should be abc123', 'the token should say secret', 'the token should be tok_live_9f8e7d6c5b4a'),
    say('header', 'match', 'there should be a set cookie header', 'the response should have a set cookie header')),

  ...at('api', 'me-anon',
    statusCases({ code: 401, names: ['unauthorized'], wrong: 200, wrongNames: ['forbidden'] }),
    outcomeCases({ ok: false, text: 'authentication required', wrongText: 'invalid email or password' }),
    say('header', 'match', 'the www authenticate header should be Bearer', 'there should be a www authenticate header'),
    say('header', 'mismatch', 'the www authenticate header should be Basic')),

  ...at('api', 'me',
    outcomeCases({ ok: true }),
    fieldCases({ L: ['name'], t: ['Asha Rao'], u: ['Bilal Khan'] }),
    fieldCases({ L: ['role'], t: ['admin'], u: ['viewer'] })),

  // [ { id: 1040, customer: Asha Rao, status: delivered, total: 300, items: [chai x2] }, { id: 1041, Dev Patel, preparing, 210, [coffee, samosa] } ]
  ...at('api', 'orders',
    countCases({ N: ['orders'], c: 2, w: 3 }),
    apiCountCases({ N: ['orders', 'results', 'entries', 'records'], c: 2, w: 1 }),
    fieldCases({ L: ["first order's status", 'status of the first order'], t: ['delivered'], u: ['preparing'] }),
    numberCases({ L: ["first order's total"], n: 300, w: 210 }),
    numberCases({ L: ["second order's total", 'total of the second order'], n: 210, w: 300 }),
    fieldCases({ L: ["last order's customer"], t: ['Dev Patel'], u: ['Asha Rao'] }),
    formatCases({ F: ['response'], is: ['array'], isnt: ['object'] }),
    say('nested', 'match', 'the first order should be delivered', 'the second order should be preparing', 'the price of filter coffee should be 120', 'the masala chai quantity should be 2',
      'the first order should have 1 item', 'the second order should have 2 items'),
    say('nested', 'mismatch', 'the first order should be preparing', 'the price of filter coffee should be 150', 'the second order should have 3 items', 'the first order should have 2 items'),
    say('ambiguous', 'none', 'the total should be 300', 'the status should be delivered', 'the customer should be Asha Rao')),

  // { order: { id: 1041, customer: Dev Patel, status: preparing, total: 210, items: [Filter Coffee, Samosa] } }
  ...at('api', 'order-1041',
    numberCases({ L: ['total', 'order total'], n: 210, w: 300 }),
    numberCases({ L: ['order id', 'id'], n: 1041, w: 1040 }),
    fieldCases({ L: ['status', 'order status'], t: ['preparing'], u: ['delivered'] }),
    fieldCases({ L: ['customer'], t: ['Dev Patel'], u: ['Asha Rao'] }),
    countCases({ N: ['items'], c: 2, w: 1, C: ['order'] }),
    apiCountCases({ N: ['items'], c: 2, w: 3 }),
    say('nested', 'match', 'the order should be preparing', 'the first item should be Filter Coffee', 'the last item should be Samosa', 'the price of samosa should be 90'),
    say('nested', 'mismatch', 'the order should be delivered', 'the first item should be Samosa', 'the price of samosa should be 120')),

  // { counters: { users: 5, orders: 2, hits: 1 }, uptime: 3600, version: 2.4.1, healthy: true }
  ...at('api', 'stats',
    numberCases({ L: ['uptime'], n: 3600, w: 60 }),
    numberCases({ L: ['hits'], n: 1, w: 2 }),
    numberCases({ L: ['orders counter'], n: 2, w: 3 }),
    fieldCases({ L: ['version'], t: ['2.4.1'], u: ['2.4.0'] }),
    formatCases({ F: ['version'], is: ['string'], isnt: ['number'] }),
    say('flag', 'match', 'healthy should be true', 'the healthy flag should be true'),
    say('flag', 'mismatch', 'healthy should be false')),

  ...at('api', 'stats-again',
    changeCases({ L: ['hits'], from: 1, to: 2 }),
    changeCases({ L: ['uptime'], from: 3600, to: 3600 })),

  ...at('api', 'slow',
    timingCases({ under: [1000, 2000, 5000], over: [100, 200] }),
    outcomeCases({ ok: true })),

  ...at('api', 'crash',
    statusCases({ code: 500, names: ['internal server error', 'server error'], wrong: 200, wrongNames: ['not found', 'bad request'] }),
    outcomeCases({ ok: false, text: 'internal server error', wrongText: 'not found' }),
    logCases({ errors: true, says: ['unhandled exception'], lacks: ['user deleted'] })),

  ...at('api', 'graphql-ok',
    fieldCases({ L: ['viewer name', "viewer's name"], t: ['Asha Rao'], u: ['Bilal Khan'] }),
    fieldCases({ L: ['plan', 'viewer plan'], t: ['Pro'], u: ['Free'] }),
    outcomeCases({ ok: true })),

  // 200, but { data: null, errors: [...] }: the status says yes and the body says no
  ...at('api', 'graphql-bad',
    statusCases({ code: 200, wrong: 400, wrongNames: ['bad request'] }),
    outcomeCases({ ok: false, text: 'cannot query field foo on type query', wrongText: 'syntax error' })),

  ...at('api', 'not-found',
    statusCases({ code: 404, names: ['not found'], wrong: 200, wrongNames: ['forbidden'] }),
    outcomeCases({ ok: false, text: 'not found', wrongText: 'forbidden' }))
];

// ---------------------------------------------------------------------------
// bot: the same backend with a chat service and a payment provider behind it
// ---------------------------------------------------------------------------

const bot = [
  // 201; charged 30000 (₹300.00) at Stripe; posted "New order #1042 from Asha Rao: ₹300" to #orders
  ...at('bot', 'order-placed',
    statusCases({ code: 201, names: ['created'], wrong: 500, wrongNames: ['bad request'] }),
    outcomeCases({ ok: true }),
    numberCases({ L: ['order total', 'total'], n: 300, v: ['300', '300 rupees', '₹300'], w: 150 }),
    numberCases({ L: ['order id'], n: 1042, w: 1041 }),
    fieldCases({ L: ['order status', 'status'], t: ['placed'], u: ['delivered'] }),
    fieldCases({ L: ['payment status'], t: ['succeeded'], u: ['failed'] }),
    countCases({ N: ['items'], c: 1, w: 2 }),
    calledCases({ P: ['Slack'], times: 1, ok: true }),
    calledCases({ P: ['Stripe'], times: 1, ok: true }),
    calledCases({ P: ['Twilio', 'Discord'], times: 0 }),
    messageSentCases({ P: ['Slack'], sent: true, text: 'New order #1042 from Asha Rao', wrongText: 'New order #1043 from Dev Patel', to: ['orders'], wrongTo: ['kitchen', 'general'] }),
    numberCases({ L: ['charge amount'], n: 30000, w: 15000 }),
    logCases({ errors: false, says: ['order 1042 placed'], lacks: ['order 1043 placed'] }),
    say('charge', 'match', 'it should charge 300 rupees', 'it should charge 30000', 'the charge amount should be 300 rupees', 'the currency should be inr', 'the charge description should be Order 1042', 'the channel should be #orders'),
    say('charge', 'mismatch', 'it should charge 150 rupees', 'the currency should be usd', 'it should charge 250 rupees', 'the channel should be #kitchen'),
    say('header', 'match', 'the location header should be /api/orders/1042')),

  // 201, but the chat service answered { ok: false, error: channel_not_found }: nobody was told
  ...at('bot', 'order-bad-channel',
    statusCases({ code: 201, names: ['created'], wrong: 500, wrongNames: ['bad request'] }),
    numberCases({ L: ['order total'], n: 300, w: 210 }),
    calledCases({ P: ['Slack'], times: 1, ok: false }),
    calledCases({ P: ['Stripe'], times: 1, ok: true }),
    messageSentCases({ P: ['Slack'], sent: false }),
    logCases({ errors: true, says: ['order 1043 placed', 'chat notification failed'], lacks: ['order 1044 placed'] }),
    // The answer was a success; what it set off was not. "It should succeed" is about the whole thing.
    say('partial', 'mismatch', 'it should succeed', 'it should work', 'it should go through', 'it should be successful', 'this should succeed', 'I expect it to succeed', 'it must succeed',
      'there should be no error', 'I should not see an error'),
    // What the message says is one question; whether it arrived is another, and is said in a note.
    say('partial', 'match', 'the response should be ok', 'there should be an error', 'I should see an error', 'it should not return an error',
      'the channel should be #kitchen', 'it should charge 300 rupees', 'the message should say New order #1043 from Dev Patel', 'the Slack message should say New order'),
    say('partial', 'mismatch', 'it should return an error', 'the api should return an error', 'the channel should be #orders')),

  ...at('bot', 'order-empty',
    statusCases({ code: 400, names: ['bad request'], wrong: 201, wrongNames: ['created', 'unprocessable entity'] }),
    outcomeCases({ ok: false, text: 'an order needs at least one item', wrongText: 'unknown item' }),
    calledCases({ P: ['Slack'], times: 0 }),
    calledCases({ P: ['Stripe'], times: 0 }),
    messageSentCases({ P: ['Slack'], sent: false }),
    say('nothing', 'match', 'no request should be sent', 'it should not call anything', 'nothing should be sent', 'it should not make any requests'),
    say('nothing', 'mismatch', 'a request should be sent')),

  ...at('bot', 'order-unknown',
    statusCases({ code: 422, names: ['unprocessable entity'], wrong: 400, wrongNames: ['bad request'] }),
    outcomeCases({ ok: false, text: 'unknown item pizza', wrongText: 'out of stock' }),
    calledCases({ P: ['Stripe'], times: 0 })),

  // An event from the chat service: acknowledged at once, answered afterwards with a reaction and a reply in the thread
  ...at('bot', 'mention',
    statusCases({ code: 200, wrong: 500, wrongNames: ['bad request'] }),
    outcomeCases({ ok: true }),
    calledCases({ P: ['Slack'], times: 2, ok: true }),
    calledCases({ P: ['Stripe'], times: 0 }),
    messageSentCases({ P: ['Slack'], sent: true, text: 'Order 1041 is preparing', wrongText: 'Order 1040 is delivered' }),
    say('thread', 'match', 'the thread ts should be 1733300100.000200', 'it should add a reaction', 'the reaction should be eyes', 'a reaction should be added', 'the message should say Total ₹210'),
    say('thread', 'mismatch', 'the reaction should be thumbsup', 'the message should say Total ₹300'),
    // The channel is an id; whether that is "orders" cannot be told from it.
    say('opaque', 'none', 'the message should be sent to the orders channel', 'a message should be posted to the general channel')),

  ...at('bot', 'mention-unknown',
    messageSentCases({ P: ['Slack'], sent: true, text: 'I could not find that order', wrongText: 'Order 9999 is preparing' })),

  ...at('bot', 'mention-bad-channel',
    statusCases({ code: 200, wrong: 500, wrongNames: ['bad request'] }),
    calledCases({ P: ['Slack'], times: 2 }),
    messageSentCases({ P: ['Slack'], sent: false }),
    say('partial', 'mismatch', 'it should succeed', 'there should be no error', 'the bot should reply', 'it should reply'),
    say('partial', 'match', 'there should be an error', 'the log should say could not reply in C404')),

  // A slash command: the answer is the message
  ...at('bot', 'command',
    statusCases({ code: 200, wrong: 404, wrongNames: ['not found'] }),
    outcomeCases({ ok: true }),
    fieldCases({ L: ['text'], t: ['Order 1040 is delivered.', 'order 1040 is delivered'], u: ['Order 1040 is preparing'] }),
    fieldCases({ L: ['response type'], t: ['ephemeral'], u: ['in channel'] }),
    calledCases({ P: ['Slack'], times: 0 }),
    say('reply', 'match', 'it should say order 1040 is delivered', 'I should see order 1040 is delivered', 'the attachment title should be Total', 'the response should contain delivered'),
    say('reply', 'mismatch', 'it should say order 1040 is preparing', 'the attachment title should be Subtotal')),

  ...at('bot', 'command-unknown',
    fieldCases({ L: ['text'], t: ['No order 7777 was found.'], u: ['Order 7777 is delivered.'] })),

  ...at('bot', 'verification',
    statusCases({ code: 200, wrong: 403, wrongNames: ['forbidden'] }),
    fieldCases({ L: ['challenge'], t: ['abc123'], u: ['xyz789'] }))
];

export const WIRE_CASES = [...api, ...bot];
export const WIRE_APPS = ['api', 'bot'];
