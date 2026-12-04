// Recording a service instead of a page: how bodies are read and described, what is hidden
// before anything is stored, and the gateway, the relay, the log and observe endpoints over
// real HTTP against a backend that knows nothing about EXPECT.

import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseBody, maskSecrets, maskHeaders, isSecretKey, softFailure, errorMessage, projectResponse, projectCall, projectObservation, resourceOf, MASK
} from '../../engine/wire.js';
import { describeCall, serviceOf } from '../../engine/services.js';
import { analyze, toApiTest, toMarkdown, toTest, toCurl, parseUtterance } from '../../engine/index.js';
import { startExpectServer } from '../fixtures/record-wire.mjs';
import { startLedgerApi } from '../fixtures/service/ledger-api.js';
import { startThirdParties } from '../fixtures/service/third-parties.js';
import { Recording, el } from './helpers.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const byEid = (els) => Object.fromEntries(els.map((d) => [d.eid, d]));

// ---------------------------------------------------------------------------
// Reading bodies
// ---------------------------------------------------------------------------

test('a body is read as JSON, as a form, or as text, whatever its content type claims', () => {
  assert.deepEqual(parseBody('{"a":1}', 'application/json'), { kind: 'json', value: { a: 1 } });
  assert.deepEqual(parseBody('[1,2]', ''), { kind: 'json', value: [1, 2] }, 'JSON without a content type is still JSON');
  assert.deepEqual(parseBody('{"a":1}', 'text/plain').kind, 'json');
  assert.deepEqual(parseBody('{not json', 'application/json'), { kind: 'text', value: '{not json' });
  assert.deepEqual(parseBody('a=1&b=two+words', 'application/x-www-form-urlencoded'), { kind: 'form', value: { a: '1', b: 'two words' } });
  assert.deepEqual(parseBody('plain words', 'text/plain'), { kind: 'text', value: 'plain words' });
  for (const empty of [null, undefined, '', '   ']) assert.equal(parseBody(empty, 'application/json').kind, 'empty');
  // Slack puts JSON inside a form field.
  const slack = parseBody('payload=%7B%22type%22%3A%22block_actions%22%2C%22user%22%3A%7B%22id%22%3A%22U1%22%7D%7D', 'application/x-www-form-urlencoded');
  assert.deepEqual(slack.value, { payload: { type: 'block_actions', user: { id: 'U1' } } });
  // A key that would reach the prototype is dropped, not followed.
  assert.deepEqual(Object.keys(parseBody('__proto__=x&constructor=y&ok=1', 'application/x-www-form-urlencoded').value), ['ok']);
});

test('passwords, tokens and keys are hidden; what merely mentions them is not', () => {
  for (const k of ['password', 'Password', 'new_password', 'passwd', 'token', 'access_token', 'refreshToken', 'api_key', 'apiKey', 'secret', 'client_secret', 'authorization', 'cardNumber', 'cvv', 'privateKey', 'otp']) {
    assert.equal(isSecretKey(k), true, k);
  }
  for (const k of ['token_type', 'tokenExpiresIn', 'password_hint', 'passwordPolicy', 'has_password_error', 'secret_santa_name', 'keyboard', 'monkey', 'author', 'tokens_count', 'name', 'email', 'api_key_id']) {
    assert.equal(isSecretKey(k), false, k);
  }
  const masked = maskSecrets({ user: 'asha', password: 'chai1234', nested: { api_key: 'sk_live_1', list: [{ token: 't', keep: 1 }] }, token_type: 'bearer', password_required: true, secret: '' });
  assert.deepEqual(masked, { user: 'asha', password: MASK, nested: { api_key: MASK, list: [{ token: MASK, keep: 1 }] }, token_type: 'bearer', password_required: true, secret: '' });
  const headers = maskHeaders({ Authorization: 'Bearer abc.def', cookie: 'sid=1; theme=dark', 'x-api-key': 'k', 'set-cookie': ['sid=abc; HttpOnly', 'theme=dark; Path=/'], 'content-type': 'application/json', 'x-slack-signature': 'v0=abc' });
  assert.equal(headers.authorization, `Bearer ${MASK}`, 'the scheme is kept, the credential is not');
  assert.equal(headers.cookie, MASK);
  assert.equal(headers['x-api-key'], MASK);
  assert.equal(headers['x-slack-signature'], MASK);
  assert.equal(headers['set-cookie'], `sid=${MASK}; HttpOnly, theme=${MASK}; Path=/`, 'cookie names and attributes are kept');
  assert.equal(headers['content-type'], 'application/json');
});

test('a response that arrives as a success but says it failed is recognised', () => {
  assert.match(softFailure({ ok: false, error: 'channel_not_found' }), /ok is false: channel_not_found/);
  assert.match(softFailure({ success: false, message: 'Card declined' }), /success is false: Card declined/);
  assert.match(softFailure({ data: null, errors: [{ message: 'Cannot query field' }] }), /lists an error: Cannot query field/);
  assert.match(softFailure({ status: 'error', message: 'nope' }), /status is "error"/);
  assert.match(softFailure({ error: { code: 'rate_limited', message: 'Slow down' } }), /carries an error: Slow down/);
  for (const fine of [{ ok: true }, { data: { user: 1 } }, { errors: [] }, { status: 'active' }, { error: null }, { data: { id: 1 }, error: 'partial' }, [], 'text', null]) {
    assert.equal(softFailure(fine), null, JSON.stringify(fine));
  }
  assert.deepEqual(errorMessage({ error: 'User not found' }), { text: 'User not found', path: 'error' });
  assert.deepEqual(errorMessage({ error: { message: 'Bad amount', type: 'invalid' } }), { text: 'Bad amount', path: 'error.message' });
  assert.deepEqual(errorMessage({ errors: [{ message: 'Name is required' }] }), { text: 'Name is required', path: 'errors[0].message' });
  assert.deepEqual(errorMessage({ detail: [{ msg: 'field required', loc: ['body', 'name'] }] }), { text: 'field required', path: 'detail[0].msg' });
  assert.deepEqual(errorMessage({ title: 'Forbidden', status: 403 }), { text: 'Forbidden', path: 'title' });
  assert.equal(errorMessage({ id: 1 }), null);
});

// ---------------------------------------------------------------------------
// Describing them
// ---------------------------------------------------------------------------

test('a response is described as a tree of named fields, lists and items', () => {
  const els = projectResponse({
    id: 'x1', method: 'GET', url: '/api/v2/users?page=1', status: 200,
    resBody: JSON.stringify({ users: [{ id: 1, name: 'Asha Rao', tags: ['a', 'b'] }, { id: 2, name: 'Bilal Khan', tags: [] }], total: 5 }),
    resType: 'application/json', resHeaders: { 'content-type': 'application/json', 'x-total-count': '5', 'x-powered-by': 'Express' }
  });
  const m = byEid(els);
  assert.equal(els[0].eid, '~in:$');
  assert.equal(m['~in:$'].tag, 'response');
  assert.match(m['~in:$'].aka, /\busers\b.*\buser\b/, 'the response answers to what the endpoint returns');
  assert.equal(m['~in:users'].jt, 'array');
  assert.equal(m['~in:users'].count, 2);
  assert.equal(m['~in:users[0]'].role, 'listitem');
  assert.equal(m['~in:users[0]'].ilabel, 'Asha Rao', 'an item is known by its name');
  assert.equal(m['~in:users[0]'].key, 'user', 'every item of "users" is a user');
  assert.equal(m['~in:users[0].name'].text, 'Asha Rao');
  assert.equal(m['~in:users[0].name'].p, '~in:users[0]');
  assert.match(m['~in:users[0].name'].ctx, /user Asha Rao/, 'a field knows which item it is in');
  assert.equal(m['~in:users[0].tags[1]'].text, 'b');
  assert.equal(m['~in:users[1].tags'].count, 0);
  assert.equal(m['~in:total'].jt, 'number');
  assert.equal(m['~in:total'].as, '"total"', 'a field is referred to by its path');
  assert.equal(m['~in:#h:x-total-count'].text, '5');
  assert.equal(m['~in:#h:x-powered-by'], undefined, 'headers that say nothing about the answer are left out');
  assert.ok(els.every((d) => d.vis === 1 && d.wire && d.wire.x === 'x1'));
  assert.equal(resourceOf('/api/v2/users/42/orders?x=1'), 'orders');
  assert.equal(resourceOf('/api/v2/users/42'), 'users');
});

test('a failed response carries its reason as an error; a body that cannot be read is still a response', () => {
  const failed = byEid(projectResponse({ id: 'x1', method: 'GET', url: '/users/9', status: 404, resBody: '{"error":"User not found"}', resType: 'application/json' }));
  assert.deepEqual(failed['~in:error'].kinds, ['error']);
  const bare = byEid(projectResponse({ id: 'x2', method: 'GET', url: '/x', status: 500, resBody: '', resType: '' }));
  assert.equal(bare['~in:#error'].text, '500 Internal Server Error', 'with no body, the status is the reason');
  assert.equal(bare['~in:$'].jt, 'empty');
  const down = byEid(projectResponse({ id: 'x3', method: 'GET', url: '/x', status: 0, error: 'ECONNREFUSED' }));
  assert.match(down['~in:#error'].text, /no response \(ECONNREFUSED\)/);
  const html = byEid(projectResponse({ id: 'x4', method: 'GET', url: '/', status: 200, resBody: '<h1>Hello</h1>', resType: 'text/html' }));
  assert.equal(html['~in:$'].text, '<h1>Hello</h1>');
  const soft = byEid(projectResponse({ id: 'x5', method: 'POST', url: '/graphql', status: 200, soft: 'the body lists an error', resBody: '{"data":null,"errors":[{"message":"Nope"}]}', resType: 'application/json' }));
  assert.deepEqual(soft['~in:errors[0].message'].kinds, ['error'], 'a 200 that says it failed still carries an error');
  // Deep and wide bodies are bounded.
  let deep = { v: 1 };
  for (let i = 0; i < 40; i++) deep = { next: deep };
  const big = projectResponse({ id: 'x6', method: 'GET', url: '/big', status: 200, resBody: JSON.stringify({ rows: Array.from({ length: 5000 }, (_, i) => ({ i })), deep }), resType: 'application/json' });
  assert.ok(big.length <= 700, `bounded (${big.length})`);
  assert.equal(byEid(big)['~in:rows'].count, 5000, 'a list knows its real length even when its items are not all described');
});

test('well-known services are named, and what they are sent is read for the words a person will see', () => {
  assert.equal(serviceOf('slack.com').name, 'Slack');
  assert.equal(serviceOf('hooks.slack.com').name, 'Slack');
  assert.equal(serviceOf('api.stripe.com').name, 'Stripe');
  assert.equal(serviceOf('example.com'), null);
  const post = describeCall({ host: 'slack.com', path: '/api/chat.postMessage' });
  assert.equal(post.peer, 'Slack');
  assert.equal(post.noun, 'message');
  assert.equal(post.message, true);
  assert.ok(['slack', 'message', 'notification', 'chat'].every((w) => post.words.includes(w)));
  assert.equal(describeCall({ host: 'api.stripe.com', path: '/v1/charges' }).noun, 'charge');
  // An incoming webhook is a message too, on a host of its own.
  const hook = describeCall({ host: 'hooks.slack.com', path: '/services/T000/B000/XXXX' });
  assert.deepEqual([hook.peer, hook.noun, hook.message], ['Slack', 'message', true]);
  assert.equal(describeCall({ host: 'api.sendgrid.com', path: '/v3/mail/send' }).noun, 'email');
  // A stand-in on localhost is what its label says it is.
  assert.equal(describeCall({ host: '127.0.0.1:9100', path: '/api/chat.postMessage', label: 'slack' }).peer, 'Slack');
  // An unknown service is still named, from its host; and a familiar path is still recognised.
  const own = describeCall({ host: 'payments.internal:8443', path: '/v2/refunds/12' });
  assert.equal(own.peer, 'payments');
  assert.ok(own.words.includes('refunds'));
  assert.equal(describeCall({ host: 'chat.acme.dev', path: '/hooks/abc' }).noun, 'webhook');
  assert.equal(describeCall({ host: 'mail.acme.dev', path: '/send-email' }).noun, 'email');

  const call = byEid(projectCall({
    id: 'o1', seq: 1, host: 'slack.com', method: 'POST', url: 'https://slack.com/api/chat.postMessage', status: 200,
    reqBody: JSON.stringify({ channel: '#orders', text: 'New order #7' }), reqType: 'application/json',
    resBody: JSON.stringify({ ok: true, ts: '1.2' }), resType: 'application/json'
  }));
  assert.equal(call['~o1:#message'].text, 'New order #7');
  assert.equal(call['~o1:#message'].to, '#orders');
  assert.equal(call['~o1:#message'].failed, undefined);
  assert.equal(call['~o1:channel'].as, '"channel" sent to Slack');
  assert.equal(call['~o1:reply.ok'].as, '"ok" in Slack\'s reply');
  const refused = byEid(projectCall({
    id: 'o2', seq: 2, host: 'slack.com', method: 'POST', url: 'https://slack.com/api/chat.postMessage', status: 200, soft: 'the body says ok is false: channel_not_found',
    reqBody: JSON.stringify({ channel: '#nope', text: 'Hi' }), reqType: 'application/json', resBody: '{"ok":false,"error":"channel_not_found"}', resType: 'application/json'
  }));
  assert.equal(refused['~o2:#message'].failed, 'ok is false: channel_not_found', 'a message the other side refused is marked as not delivered');
  assert.deepEqual(refused['~o2:reply.error'].kinds, ['error']);
  const stripe = byEid(projectCall({ id: 'o3', seq: 3, host: 'api.stripe.com', method: 'POST', url: 'https://api.stripe.com/v1/charges', status: 200, reqBody: '{"amount":"30000","currency":"inr"}', reqType: 'application/json' }));
  assert.equal(stripe['~o3:amount'].minor, true, 'a payment amount is known to be in the smallest unit');
  const event = byEid(projectObservation({ id: 'e1', seq: 1, name: 'email.queued', data: { to: 'asha@x.test', subject: 'Welcome' } }));
  assert.equal(event['~e1:subject'].text, 'Welcome');
  assert.equal(event['~e1:$'].name, 'email.queued');
});

// ---------------------------------------------------------------------------
// The parser, told that a service is being recorded
// ---------------------------------------------------------------------------

test('the same words are read as a page or as a service, depending on what is being recorded', () => {
  const page = (s) => parseUtterance(s).expectations.map((e) => `${e.kind}:${e.op}`);
  const wire = (s) => parseUtterance(s, { wire: true, wireOnly: true, peers: ['slack', 'stripe'] }).expectations.map((e) => `${e.kind}:${e.op}`);
  // Understood only once a service is in the recording.
  assert.deepEqual(wire('it should call Slack'), ['network:called']);
  assert.deepEqual(wire('Slack should not be called'), ['network:notCalled']);
  assert.deepEqual(wire('it should return not found'), ['network:status']);
  assert.deepEqual(wire('the status should be 404'), ['text:eq'], 'decided against the response: the HTTP status unless the body has a status');
  assert.deepEqual(wire('the id should be a number'), ['format:undefined']);
  assert.deepEqual(wire('the token should be in the response'), ['exists:present']);
  assert.deepEqual(wire('an email should be sent'), ['exists:present']);
  assert.deepEqual(wire('the log should say order placed'), ['console:says']);
  // Unchanged on a page.
  assert.deepEqual(page('the page should be 1'), wire('the page should be 1'));
  assert.notDeepEqual(page('an email should be sent'), ['exists:present'], 'on a page that is something a label says, not something that goes out');
  assert.equal(page('the call plumber task should be done').some((k) => k.startsWith('network')), false, '"call" in a task name is not a request');
  assert.equal(wire('the call plumber task should be done').some((k) => k.startsWith('network')), false, 'nor when a service is being recorded');
  // Statuses by name, with the negation that belongs to the sentence and not to the name.
  const status = (s) => parseUtterance(s, { wire: true, wireOnly: true }).expectations.map((e) => [e.value, Boolean(e.negated)]);
  assert.deepEqual(status('it should return not found'), [[404, false]]);
  assert.deepEqual(status('it should not return not found'), [[404, true]]);
  assert.deepEqual(status('I should get unauthorized'), [[401, false]]);
  assert.deepEqual(status('the response should be no content'), [[204, false]]);
  assert.deepEqual(status('it should come back as unprocessable entity'), [[422, false]]);
  assert.deepEqual(status('I expect a 201'), [[201, false]]);
});

// ---------------------------------------------------------------------------
// Over real HTTP
// ---------------------------------------------------------------------------

let X;        // EXPECT
let third;    // stand-ins for Slack and Stripe
let service;  // the backend under test

before(async () => {
  X = await startExpectServer();
  third = await startThirdParties();
  const relay = `${X.url}/__expect__/relay`;
  service = await startLedgerApi({
    chatUrl: `${relay}/~slack/http/${third.host}/api`,
    paymentsUrl: `${relay}/~stripe/http/${third.host}`,
    log: (line) => { fetch(`${X.url}/__expect__/log`, { method: 'POST', body: `${line}\n` }).catch(() => {}); }
  });
});
after(async () => { await service.close(); await third.close(); await X.stop(); });

const start = async (body = {}) => X.api('/api/sessions', { method: 'POST', body: { mode: 'service', url: service.url, ...body } });
const stop = async (id) => X.api(`/api/sessions/${id}/stop`, { method: 'POST', body: {} });
/**
 * Say something about the request just sent. A live verdict waits a moment for the service to
 * finish what it is doing, so these tests read the verdicts after the recording is stopped.
 * @returns {Promise<string>} the utterance id
 */
const sayTo = async (id, text) => { await sleep(260); const r = await X.api(`/api/sessions/${id}/utterances`, { method: 'POST', body: { text } }); await sleep(30); return r.id; };
/** Verdicts by utterance id, from a stopped recording. */
const verdictsOf = (view) => (uid) => { const it = view.analysis.items.find((x) => x.utterance.id === uid); return it ? it.checks : []; };
const st = (checks) => checks.map((c) => c.status);
const send = (p, init) => fetch(`${X.url}/__expect__/in${p}`, init);
const post = (p, body, headers = {}) => send(p, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });

test('before any service has been recorded, the gateway says so; the relay simply forwards', async () => {
  assert.equal((await X.api('/api/status')).active, null);
  const res = await fetch(`${X.url}/__expect__/in/api/health`);
  assert.equal(res.status, 503);
  assert.match((await res.json()).error, /No service is being recorded/);
  // The relay is plain plumbing when nothing is recording.
  const out = await fetch(`${X.url}/__expect__/relay/~slack/http/${third.host}/api/auth.test`, { method: 'POST' });
  assert.deepEqual(await out.json(), { ok: true, team: 'Tapri', user: 'ledger-bot' });
});

test('a request through the gateway reaches the service unchanged, and is judged as it is spoken about', async () => {
  const s = await start();
  assert.equal(s.target.mode, 'service');
  assert.equal(s.target.gateway.path, '/__expect__/in');

  const res = await send('/api/users/1');
  assert.equal(res.status, 200);
  assert.match(res.headers.get('x-request-id'), /^req-\d+$/, 'response headers pass through');
  const user = await res.json();
  assert.equal(user.name, 'Asha Rao');
  assert.deepEqual(user.tags, ['founder', 'billing'], 'the body is passed on as it was');

  const u1 = await sayTo(s.id, 'the name should be Asha Rao and the role should be admin');
  const u2 = await sayTo(s.id, 'the city should be Mumbai');
  const u3 = await sayTo(s.id, 'it should return 200 and the id should be a number');

  const missing = await send('/api/users/99');
  assert.equal(missing.status, 404);
  await missing.text();
  const u4 = await sayTo(s.id, 'it should return not found');
  const u5 = await sayTo(s.id, 'it should succeed');

  // While the recording runs, a verdict waits a moment for the service to finish; then it is final.
  let live = await X.api(`/__expect__/verdict?session=${s.id}&u=${u5}`);
  for (let i = 0; i < 40 && live.pending; i++) { await sleep(100); live = await X.api(`/__expect__/verdict?session=${s.id}&u=${u5}`); }
  assert.equal(live.pending, false);
  assert.deepEqual(live.checks.map((c) => c.status), ['mismatch']);

  const view = await stop(s.id);
  const v = verdictsOf(view);
  assert.deepEqual(st(v(u1)), ['match', 'match']);
  assert.deepEqual(st(v(u2)), ['mismatch']);
  assert.equal(v(u2)[0].verdict.seen, '"address.city" says "Bengaluru"');
  assert.deepEqual(st(v(u3)), ['match', 'match']);
  assert.deepEqual(st(v(u4)), ['match']);
  assert.deepEqual(st(v(u5)), ['mismatch']);
  assert.match(v(u5)[0].verdict.seen, /GET \/api\/users\/99 returned 404 Not Found/);
  assert.equal(view.analysis.surface, 'wire');
  assert.deepEqual(view.analysis.steps.map((x) => x.text), [`Start with the service at ${service.url}`, 'Send GET /api/users/1', 'Send GET /api/users/99']);
  assert.equal(view.analysis.wire.exchanges.length, 2);
  assert.equal(view.analysis.wire.exchanges[0].step, 2, 'each exchange knows the step it belongs to');

  // Not recording any more: the gateway still passes requests on, so a client pointed at it keeps working.
  const later = await send('/api/health');
  assert.equal(later.status, 200);
  assert.equal(await later.text(), 'ok');
  assert.equal((await X.api(`/api/sessions/${s.id}`)).analysis.wire.exchanges.length, 2, 'and nothing more is recorded');
});

test('what a service does behind its response is seen through the relay', async () => {
  const s = await start();
  const placed = await post('/api/orders', { customer: 'Asha Rao', items: [{ sku: 'chai', qty: 2 }] });
  assert.equal(placed.status, 201);
  const order = (await placed.json()).order;
  assert.equal(order.payment.status, 'succeeded', 'the backend got its answers through the relay');
  // The third parties were really called, with the credentials the backend sent.
  const chat = third.seen.filter((c) => c.path === '/api/chat.postMessage').pop();
  assert.equal(chat.authorization, 'Bearer xoxb-test-token', 'credentials are forwarded, untouched');
  assert.equal(chat.body.channel, '#orders');

  const a1 = await sayTo(s.id, 'it should call Slack and it should call Stripe once');
  const a2 = await sayTo(s.id, 'a message should be posted to the orders channel saying new order');
  const a3 = await sayTo(s.id, 'it should charge 300 rupees');
  const a4 = await sayTo(s.id, 'it should not call Twilio');
  const a5 = await sayTo(s.id, 'a message should be posted to the kitchen channel');

  // The channel does not exist: the chat service answers 200 with ok: false, and the backend
  // still answers 201. Only the relay can see that nobody was told.
  const quiet = await post('/api/orders', { customer: 'Dev Patel', items: [{ sku: 'coffee', qty: 1 }], notify: '#kitchen' });
  assert.equal(quiet.status, 201);
  await quiet.text();
  const b1 = await sayTo(s.id, 'it should succeed');
  const b2 = await sayTo(s.id, 'it should return created');
  const b3 = await sayTo(s.id, 'a message should be sent');
  const b4 = await sayTo(s.id, 'there should be no errors in the logs');

  const view = await stop(s.id);
  const v = verdictsOf(view);
  assert.deepEqual(st(v(a1)), ['match', 'match']);
  assert.deepEqual(st(v(a2)), ['match']);
  assert.deepEqual(st(v(a3)), ['match']);
  assert.deepEqual(st(v(a4)), ['match']);
  assert.deepEqual(st(v(a5)), ['mismatch']);
  assert.match(v(a5)[0].verdict.seen, /went to "#orders", not to kitchen/);
  assert.deepEqual(st(v(b1)), ['mismatch']);
  assert.match(v(b1)[0].verdict.seen, /POST \/api\/orders returned 201, but POST Slack chat\.postMessage came back 200 saying ok is false: channel_not_found/);
  assert.deepEqual(st(v(b2)), ['match'], 'the response itself was fine');
  assert.deepEqual(st(v(b3)), ['mismatch'], 'a message the other side refused reached nobody');
  assert.match(v(b3)[0].verdict.seen, /was not delivered: Slack answered ok is false: channel_not_found/);
  assert.deepEqual(st(v(b4)), ['mismatch']);
  assert.match(v(b4)[0].verdict.seen, /chat notification failed: channel_not_found/);

  const out = view.analysis.wire.exchanges.filter((x) => x.dir === 'out');
  assert.deepEqual(out.map((x) => `${x.peer} ${x.noun}`), ['Stripe charge', 'Slack message', 'Stripe charge', 'Slack message']);
  assert.match(out[3].soft, /ok is false/);
  assert.ok(view.analysis.wire.logs.some((l) => l.level === 'error' && /chat notification failed/.test(l.text)));

  const md = await X.api(`/api/sessions/${s.id}/report.md`);
  assert.match(md, /did not match what the service did/);
  assert.match(md, /## Calls the service made/);
  assert.match(md, /`POST Slack chat\.postMessage` → 200, but the body says ok is false: channel_not_found/);
  assert.match(md, /## Reproduce from a terminal/);
  assert.match(md, /curl -i -X POST 'http:\/\/127\.0\.0\.1:\d+\/api\/orders' -H 'content-type: application\/json' -d '\{"customer":"Asha Rao"/);
});

test('nothing secret is written into a recording, and the service still receives it', async () => {
  const s = await start();
  const login = await post('/api/login', { email: 'asha@ledger.test', password: 'chai1234' });
  const body = await login.json();
  assert.equal(body.token, 'tok_live_9f8e7d6c5b4a', 'the client gets the real token');
  assert.match(login.headers.get('set-cookie'), /session=s3cr3t/, 'and the real cookie');
  const me = await send('/api/me', { headers: { authorization: `Bearer ${body.token}` } });
  assert.equal(me.status, 200, 'the service saw the real credential');
  await me.text();
  const u1 = await sayTo(s.id, 'the name should be Asha Rao');
  await post('/api/orders', { customer: 'Asha Rao', items: [{ sku: 'chai', qty: 1 }] }).then((r) => r.text());
  await sleep(200);

  const view = await stop(s.id);
  assert.deepEqual(st(verdictsOf(view)(u1)), ['match']);
  const raw = JSON.stringify(await X.api(`/api/sessions/${s.id}/session.json`));
  for (const secret of ['chai1234', 'tok_live_9f8e7d6c5b4a', 's3cr3t', 'xoxb-test-token', 'sk_test_123']) {
    assert.equal(raw.includes(secret), false, `${secret} must not be stored`);
  }
  assert.ok(raw.includes(MASK));
  for (const what of ['report.md', 'test.spec.ts', 'analysis.json']) {
    const text = JSON.stringify(await X.api(`/api/sessions/${s.id}/${what}`));
    for (const secret of ['chai1234', 'tok_live_9f8e7d6c5b4a', 's3cr3t', 'xoxb-test-token']) assert.equal(text.includes(secret), false, `${secret} in ${what}`);
  }
  assert.ok(view.analysis.steps.some((x) => x.text === 'Send POST /api/login with {"email":"asha@ledger.test","password":"•••"}'));
});

test('a secret can be asked about, but not compared', async () => {
  const s = await start();
  await post('/api/login', { email: 'asha@ledger.test', password: 'chai1234' }).then((r) => r.text());
  const u1 = await sayTo(s.id, 'the response should have a token');
  const u2 = await sayTo(s.id, 'the token should not be empty');
  const u3 = await sayTo(s.id, 'the token should be abc123');
  const v = verdictsOf(await stop(s.id));
  assert.deepEqual(st(v(u1)), ['match']);
  assert.deepEqual(st(v(u2)), ['match']);
  assert.deepEqual(st(v(u3)), ['unverified']);
  assert.match(v(u3)[0].verdict.seen, /is a secret, so EXPECT recorded only that it is set/);
});

test('a chat bot is checked by what it posts back, after it has already answered', async () => {
  const s = await start();
  const ack = await post('/slack/events', { type: 'event_callback', event: { type: 'app_mention', channel: 'C024BE91L', ts: '1733300100.000200', text: '<@U1> status of 1041' } });
  assert.deepEqual(await ack.json(), { ok: true }, 'the event is acknowledged at once');
  const u1 = await sayTo(s.id, 'the bot should reply and the message should say order 1041 is preparing');
  const u2 = await sayTo(s.id, 'it should add a reaction and the reaction should be eyes');
  const u3 = await sayTo(s.id, 'the message should say order 1041 is delivered');
  const u4 = await sayTo(s.id, 'the message should be sent to the orders channel');

  // A slash command answers in its response; the body arrives as a form with a verification token.
  const cmd = await send('/slack/commands', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: 'command=%2Forder-status&text=1040&token=verif123' });
  assert.equal((await cmd.json()).text, 'Order 1040 is delivered.');
  const u5 = await sayTo(s.id, 'it should say order 1040 is delivered');
  const u6 = await sayTo(s.id, 'it should not call Slack');

  const view = await stop(s.id);
  const v = verdictsOf(view);
  assert.deepEqual(st(v(u1)), ['match', 'match']);
  assert.equal(v(u1)[0].verdict.seen, 'The message sent to Slack to "C024BE91L" says "Order 1041 is preparing. Total ₹210."');
  assert.deepEqual(st(v(u2)), ['match', 'match']);
  assert.deepEqual(st(v(u3)), ['mismatch']);
  // A channel given as an id cannot be checked against a name: no verdict, and it says why.
  assert.deepEqual(st(v(u4)), ['unverified']);
  assert.match(v(u4)[0].verdict.seen, /cannot tell from an id/);
  assert.deepEqual(st(v(u5)), ['match']);
  assert.deepEqual(st(v(u6)), ['match']);
  assert.equal(JSON.stringify(view).includes('verif123'), false, 'the verification token in a form body is hidden too');
});

test('logs and anything else can be sent in: a line at a time, or as named events', async () => {
  const s = await start();
  await send('/api/health').then((r) => r.text());
  const logged = await fetch(`${X.url}/__expect__/log?source=worker`, {
    method: 'POST',
    body: [
      'worker started',
      '{"level":50,"msg":"queue connection lost","queue":"emails"}',
      '\u001b[31mERROR\u001b[0m payment webhook rejected',
      '    at verify (/srv/hooks.js:12:5)',
      '    at handle (/srv/hooks.js:40:9)',
      'WARN retrying in 5s'
    ].join('\n')
  });
  assert.deepEqual(await logged.json(), { lines: 4, recording: true }, 'a stack trace belongs to the error above it');
  const seen = await fetch(`${X.url}/__expect__/observe`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify([{ name: 'email.queued', data: { to: 'asha@ledger.test', subject: 'Welcome to Ledger', api_key: 'SG.secret' } }, { name: 'db.row', data: { table: 'users', id: 6, verified: false } }])
  });
  assert.deepEqual(await seen.json(), { recorded: 2, recording: true });
  assert.equal((await fetch(`${X.url}/__expect__/observe`, { method: 'POST', body: 'not json' })).status, 400);

  const u1 = await sayTo(s.id, 'the log should say worker started');
  const u2 = await sayTo(s.id, 'the logs should say queue connection lost');
  const u3 = await sayTo(s.id, 'there should be no errors in the logs');
  const u4 = await sayTo(s.id, 'an email should be queued and the subject should be Welcome to Ledger');
  const u5 = await sayTo(s.id, 'verified should be false');
  const view = await stop(s.id);
  const v = verdictsOf(view);
  assert.deepEqual(st(v(u1)), ['match']);
  assert.deepEqual(st(v(u2)), ['match']);
  assert.deepEqual(st(v(u3)), ['mismatch']);
  assert.deepEqual(st(v(u4)), ['match', 'match']);
  assert.deepEqual(st(v(u5)), ['match']);
  const errors = view.analysis.observations.consoleErrors;
  assert.equal(errors.length, 2);
  assert.match(errors[1].stack, /at verify \(\/srv\/hooks\.js:12:5\)/);
  assert.equal(errors[1].text.includes('\u001b'), false, 'colour codes are removed');
  assert.equal(JSON.stringify(view).includes('SG.secret'), false);
});

test('the proxy port is the service\'s front door while a service is recorded', async () => {
  const s = await start();
  const res = await fetch(`http://127.0.0.1:${X.config.proxyPort}/api/users?role=editor`);
  assert.equal(res.status, 200);
  assert.equal((await res.json()).users.length, 2);
  const u1 = await sayTo(s.id, 'it should return 2 users and every user should be active');
  const view = await stop(s.id);
  assert.deepEqual(st(verdictsOf(view)(u1)), ['match', 'match']);
  assert.deepEqual(view.analysis.steps.map((x) => x.text).slice(1), ['Send GET /api/users?role=editor']);
});

test('a service that is down is reported as down, to the caller and in the verdict', async () => {
  const s = await X.api('/api/sessions', { method: 'POST', body: { mode: 'service', url: 'http://127.0.0.1:9' } });
  const res = await send('/anything');
  assert.equal(res.status, 502);
  assert.match((await res.json()).error, /EXPECT could not reach http:\/\/127\.0\.0\.1:9/);
  const u1 = await sayTo(s.id, 'it should succeed');
  const u2 = await sayTo(s.id, 'the name should be Asha');
  const v = verdictsOf(await stop(s.id));
  assert.deepEqual(st(v(u1)), ['mismatch']);
  assert.match(v(u1)[0].verdict.seen, /got no response \(ECONNREFUSED\)/);
  assert.deepEqual(st(v(u2)), ['unverified'], 'there is nothing to read a name from');
});

test('the relay cannot be pointed back at EXPECT, and is off on a hosted copy', async () => {
  const self = await fetch(`${X.url}/__expect__/relay/http/127.0.0.1:${X.config.port}/api/sessions`);
  assert.equal(self.status, 400);
  assert.match((await self.json()).error, /EXPECT itself/);
  assert.equal((await fetch(`${X.url}/__expect__/relay/http/%20bad%20host/x`)).status, 400);
  const hosted = await startExpectServer({ EXPECT_HOSTED: '1' });
  try {
    assert.equal((await fetch(`${hosted.url}/__expect__/relay/http/${third.host}/api/auth.test`)).status, 403);
    const refused = await hosted.api('/api/sessions', { method: 'POST', body: { mode: 'service', url: service.url } });
    assert.match(refused.error, /switched off on this hosted copy/);
  } finally { await hosted.stop(); }
});

test('inside Docker, a relay address on localhost means the machine running Docker', async () => {
  // The container cannot reach this test's stand-ins as host.docker.internal, so what is
  // checked is where the relay tries to go, and how the call is shown.
  const docked = await startExpectServer();
  docked.config.inDocker = true;
  try {
    const s = await docked.api('/api/sessions', { method: 'POST', body: { mode: 'service', demo: true } });
    const res = await fetch(`${docked.url}/__expect__/relay/localhost:9/v1/charges`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"amount":100}' });
    assert.equal(res.status, 502);
    assert.match((await res.json()).error, /EXPECT could not reach http:\/\/host\.docker\.internal:9/);
    // The built-in chat stand-in is EXPECT itself, and stays on localhost.
    const chat = await fetch(`${docked.url}/__expect__/relay/~slack/http/127.0.0.1:${docked.config.port}/demo-chat/api/auth.test`, { method: 'POST' });
    assert.equal((await chat.json()).team, 'Tapri');
    const view = await docked.api(`/api/sessions/${s.id}/stop`, { method: 'POST', body: {} });
    assert.deepEqual(view.analysis.wire.exchanges.map((x) => x.url), ['http://localhost:9/v1/charges', `http://127.0.0.1:${docked.config.port}/demo-chat/api/auth.test`], 'the address is shown as it was written');
  } finally { await docked.stop(); }
});

test('a recording of a service can be run again, and exported as a test that needs no browser', async () => {
  const s = await start();
  await post('/api/login', { email: 'asha@ledger.test', password: 'chai1234' }).then((r) => r.json());
  await sayTo(s.id, 'it should succeed and the response should have a token');
  await send('/api/me', { headers: { authorization: 'Bearer tok_live_9f8e7d6c5b4a' } }).then((r) => r.text());
  await sayTo(s.id, 'the role should be admin');
  await send('/api/users/2').then((r) => r.text());
  await sayTo(s.id, 'the role should be admin');                                  // it is "editor": a mismatch
  await send('/api/slow').then((r) => r.text());
  await sayTo(s.id, 'it should respond in under 2 seconds');
  const first = await stop(s.id);
  const verdicts = (view) => view.analysis.items.flatMap((it) => it.checks.map((c) => c.status));
  assert.deepEqual(verdicts(first), ['match', 'match', 'match', 'mismatch', 'match']);

  const spec = await X.api(`/api/sessions/${s.id}/test.spec.ts`);
  assert.match(spec, /async \(\{ request \}\) =>/, 'it uses the request fixture, not a page');
  assert.ok(spec.includes(`const r2 = await request.fetch(BASE + '/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, data: {"email":"asha@ledger.test","password":"•••"} });`));
  assert.match(spec, /A secret in this request was hidden when it was recorded/);
  assert.ok(spec.includes(`'authorization': SECRET('authorization')`), 'a credential is read from the environment, never written out');
  assert.ok(spec.includes(`soft(r2.ok(), 'Said: "it should succeed and the response should have a token"').toBe(true);`));
  assert.match(spec, /soft\(body2\?\.token, .*\)\.toBeDefined\(\);/);
  assert.ok(spec.includes(`soft(text(body4?.role), 'Said: "the role should be admin"').toMatch(/^\\s*admin\\s*$/i);`));
  assert.match(spec, /soft\(ms5, .*\)\.toBeLessThan\(2000\);/);
  assert.equal(spec.includes('chai1234') || spec.includes('tok_live'), false);

  // Run it again: the same requests (with their real credentials, which this server still
  // remembers), the same sentences, a new recording linked to the first.
  const again = await X.api(`/api/sessions/${s.id}/rerun`, { method: 'POST', body: {} });
  const second = await X.api(`/api/sessions/${again.id}`);
  assert.equal(second.recording, false);
  assert.equal(second.target.rerunOf, s.id);
  assert.deepEqual(verdicts(second), verdicts(first), 'the same sentences get the same verdicts');
  assert.deepEqual(second.analysis.steps.map((x) => x.text), first.analysis.steps.map((x) => x.text));
  assert.equal(second.analysis.items.every((it) => it.utterance.source === 'script'), true);
  assert.equal((await X.api('/api/sessions/nope/rerun', { method: 'POST', body: {} })).error, 'No such recording');
});

// ---------------------------------------------------------------------------
// A page and the service behind it, in one recording
// ---------------------------------------------------------------------------

test('a page recording also sees what the backend did, when its calls go through the relay', async () => {
  const s = await X.api('/api/sessions', { method: 'POST', body: { mode: 'demo' } });
  const t = Date.now();
  const btn = el({ eid: 'p1:1', tag: 'button', role: 'button', name: 'Place order', text: 'Place order', loc: { role: 'button', name: 'Place order' } });
  const events = [
    { k: 'page', t: t + 10, page: 'p1', url: `${X.url}/shop/`, title: 'Tapri', vw: 1280, vh: 800, ua: 'test' },
    { k: 'snap', t: t + 20, page: 'p1', full: 1, els: [btn], gone: [], url: `${X.url}/shop/`, title: 'Tapri' },
    { k: 'action', t: t + 400, page: 'p1', id: 'a1', type: 'click', el: btn }
  ];
  await fetch(`${X.url}/__expect__/events`, { method: 'POST', body: JSON.stringify({ session: s.id, sentAt: Date.now(), events }) });
  await sleep(450);
  // The backend, handling that click, posts to Slack through the relay.
  const out = await fetch(`${X.url}/__expect__/relay/~slack/http/${third.host}/api/chat.postMessage`, {
    method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer xoxb-test-token' }, body: JSON.stringify({ channel: '#orders', text: 'New order #2001 from the shop' })
  });
  assert.equal((await out.json()).ok, true);
  const done = { k: 'snap', t: Date.now(), page: 'p1', full: 0, els: [el({ eid: 'p1:2', tag: 'div', role: 'status', kinds: ['success'], text: 'Order placed' })], gone: [], url: `${X.url}/shop/`, title: 'Tapri' };
  await fetch(`${X.url}/__expect__/events`, { method: 'POST', body: JSON.stringify({ session: s.id, sentAt: Date.now(), events: [done, { k: 'settle', t: Date.now() + 5, page: 'p1', action: 'a1', dur: 100 }] }) });
  await sleep(120);
  const say = async (text) => (await X.api(`/api/sessions/${s.id}/utterances`, { method: 'POST', body: { text, t1: Date.now(), sentAt: Date.now() } })).id;
  const u1 = await say('I should see order placed');
  const u2 = await say('a Slack message should be posted to the orders channel');
  const u3 = await say('the Slack message should say new order #2001');
  const u4 = await say('it should not call Stripe');
  const view = await stop(s.id);
  const v = verdictsOf(view);
  assert.deepEqual(st(v(u1)), ['match'], 'the page is judged as before');
  assert.deepEqual(st(v(u2)), ['match'], 'and so is what the backend sent');
  assert.deepEqual(st(v(u3)), ['match']);
  assert.deepEqual(st(v(u4)), ['match']);
  assert.equal(view.analysis.surface, 'both');
  assert.deepEqual(view.analysis.steps.map((x) => x.type), ['open', 'click']);
  await X.api(`/api/sessions/${s.id}`, { method: 'DELETE' });
});

// ---------------------------------------------------------------------------
// The engine on a recording of a service
// ---------------------------------------------------------------------------

test('a recorded response is judged by the same engine as a page, from saved events alone', () => {
  const t0 = 1_700_000_000_000;
  const x = { k: 'net', t: t0 + 100, id: 'x1', dir: 'in', surface: 'wire', method: 'GET', url: '/api/cart', status: 200, ok: true, dur: 12, resBody: JSON.stringify({ items: [{ name: 'Masala Chai', qty: 2 }], total: 270, coupon: null }), resType: 'application/json' };
  const events = [
    { k: 'page', surface: 'wire', t: t0, url: 'http://localhost:8080', title: 'cart service' },
    { k: 'action', t: t0 + 100, id: 'x1', type: 'request', surface: 'wire', method: 'GET', path: '/api/cart', el: { eid: '~req:x1', tag: 'request', name: 'GET /api/cart' } },
    x,
    { k: 'snap', t: t0 + 115, surface: 'wire', els: projectResponse(x), gone: [] },
    { k: 'settle', t: t0 + 480, action: 'x1', surface: 'wire' }
  ];
  const say = (text) => {
    const a = analyze({ events, utterances: [{ id: 'u1', t1: t0 + 2000, text }], startedAt: t0, stoppedAt: t0 + 3000 }, { now: t0 + 3000 });
    return a.items[0].checks.map((c) => `${c.status}: ${c.verdict.seen}`);
  };
  assert.deepEqual(say('the total should be 270'), ['match: "total" shows 270']);
  assert.deepEqual(say('the total should be 300'), ['mismatch: "total" shows 270']);
  assert.deepEqual(say('there should be one item'), ['match: 1 found: "items[0]"']);
  assert.deepEqual(say('the first item should be masala chai'), ['match: "items[0]" says "name Masala Chai qty 2"']);
  assert.deepEqual(say('the coupon should be null'), ['match: "coupon" is null']);
  assert.deepEqual(say('it should return 200'), ['match: GET /api/cart returned 200']);
  assert.match(say('the discount should be 30')[0], /^unverified: Nothing in the response matched "discount"/);
  assert.match(say('I should be on the cart page')[0], /^unverified: This is a recording of a service, which has no page/);

  const a = analyze({ events, utterances: [{ id: 'u1', t1: t0 + 2000, text: 'the total should be 300 and it should return 200' }], startedAt: t0, stoppedAt: t0 + 3000 }, { now: t0 + 3000 });
  assert.equal(a.title, '"total" shows 270 instead of 300');
  const spec = toTest(a);
  assert.equal(spec, toApiTest(a));
  assert.match(spec, /soft\(Number\(body2\?\.total\), 'Said: "the total should be 300 and it should return 200"'\)\.toBe\(300\);/);
  assert.match(spec, /soft\(r2\.status\(\), .*\)\.toBe\(200\);/);
  assert.equal(toCurl(a), "# 2. Send GET /api/cart\ncurl -i 'http://localhost:8080/api/cart'");
  assert.match(toMarkdown(a, { test: spec }), /\*\*Field:\*\* `total`/);
});

// ---------------------------------------------------------------------------
// Things that happen later, and things that happen out of sight
// ---------------------------------------------------------------------------

/** A recording of a service, built by hand: requests the tester sent, and calls the service made. */
function wireRecording(t0 = 1_700_000_000_000) {
  const events = [{ k: 'page', surface: 'wire', t: t0, url: 'http://localhost:8080', title: 'bot' }];
  let n = 0;
  let o = 0;
  return {
    t0, events,
    request(at, method, path, status, body, { settle = 400 } = {}) {
      const id = `x${++n}`;
      const x = { k: 'net', t: t0 + at, id, dir: 'in', surface: 'wire', method, url: path, status, ok: status < 400, dur: 5, resBody: body === undefined ? '' : JSON.stringify(body), resType: 'application/json' };
      events.push({ k: 'action', t: t0 + at, id, type: 'request', surface: 'wire', method, path, el: { eid: `~req:${id}`, tag: 'request', name: `${method} ${path}` } },
        x, { k: 'snap', t: t0 + at + 6, surface: 'wire', els: projectResponse(x), gone: [] });
      if (settle) events.push({ k: 'settle', t: t0 + at + settle, action: id, surface: 'wire' });
      return this;
    },
    slack(at, text, channel = 'C024BE91L', answer = { ok: true }) {
      const seq = ++o;
      const x = {
        k: 'net', t: t0 + at, id: `o${seq}`, seq, dir: 'out', surface: 'wire', method: 'POST', url: 'https://slack.com/api/chat.postMessage', host: 'slack.com', peer: 'Slack', noun: 'message',
        words: ['slack', 'message', 'chat', 'post'], status: 200, ok: true, dur: 20, reqBody: JSON.stringify({ channel, text }), reqType: 'application/json', resBody: JSON.stringify(answer), resType: 'application/json',
        soft: answer.ok === false ? `the body says ok is false: ${answer.error}` : undefined
      };
      events.push(x, { k: 'snap', t: t0 + at + 20, surface: 'wire', els: projectCall(x), gone: [] });
      return this;
    },
    /** Judge sentences, live (`now`) or once the recording is stopped (`stop`). */
    say(said, { now, stop } = {}) {
      const utterances = said.map(([at, text], i) => ({ id: `u${i + 1}`, t0: t0 + at - 800, t1: t0 + at, text }));
      const session = { events: events.filter((e) => e.t <= t0 + (stop ?? now)), utterances: utterances.filter((u) => u.t1 <= t0 + (stop ?? now)), startedAt: t0 };
      if (stop !== undefined) session.stoppedAt = t0 + stop;
      const a = analyze(session, { now: t0 + (stop ?? now) });
      return Object.assign(a.items.map((it) => it.checks.map((c) => `${c.status}: ${c.verdict.seen}`)), { analysis: a });
    }
  };
}

test('a bot that answers later is waited for, and judged on what it had sent by the time the tester moved on', () => {
  // The event is acknowledged at 1.0 s; the reply is posted at 6.0 s, when the model has finished.
  const rec = wireRecording().request(1000, 'POST', '/slack/events', 200, { ok: true }).slack(6000, 'Order 1041 is preparing.');
  const said = [[2000, 'the bot should reply saying order 1041 is preparing']];

  // Just after it was said, nothing has been sent. That is "not yet", not "no".
  const early = rec.say(said, { now: 3500 });
  assert.match(early[0][0], /^pending: Not yet\. No message was sent after POST \/slack\/events\. Still watching for it…/);
  assert.equal(early.analysis.items[0].checks[0].verdict.timed, true, 'the studio is told to look again');
  // Once it arrives, it matches.
  assert.deepEqual(rec.say(said, { now: 6500 })[0], ['match: The message sent to Slack to "C024BE91L" says "Order 1041 is preparing."']);
  // Stopped before it arrived: by then it had not been sent.
  assert.deepEqual(rec.say(said, { stop: 4000 })[0], ['mismatch: No message was sent after POST /slack/events']);
  // Stopped after: the whole of what the service did counts.
  assert.deepEqual(rec.say(said, { stop: 9000 })[0], ['match: The message sent to Slack to "C024BE91L" says "Order 1041 is preparing."']);

  // "Nothing should be sent" can be right for a while and then wrong. The last word is what was sent.
  const quiet = [[2000, 'no message should be sent']];
  assert.match(rec.say(quiet, { now: 3500 })[0][0], /^match: No message was sent/);
  assert.match(rec.say(quiet, { stop: 9000 })[0][0], /^mismatch: The message sent to Slack to "C024BE91L" says/);

  // Patience runs out: 45 seconds after the request settled, "not yet" becomes "no".
  const never = wireRecording().request(1000, 'POST', '/slack/events', 200, { ok: true });
  assert.match(never.say(said, { now: 30000 })[0][0], /^pending: Not yet/);
  assert.deepEqual(never.say(said, { now: 60000 })[0], ['mismatch: No message was sent after POST /slack/events']);

  // One that was sent and says something else is judged as it stands, at once.
  const other = wireRecording().request(1000, 'POST', '/slack/events', 200, { ok: true }).slack(1300, 'Let me check…');
  assert.deepEqual(other.say(said, { now: 3500 })[0], ['mismatch: The message sent to Slack to "C024BE91L" says "Let me check…"']);
  // ... and judged again when the real answer follows.
  other.slack(5000, 'Order 1041 is preparing.');
  assert.deepEqual(other.say(said, { now: 5500 })[0], ['match: The message sent to Slack to "C024BE91L" says "Order 1041 is preparing."']);

  // Moving on closes the window: what arrives after the next request belongs to that one.
  const moved = wireRecording().request(1000, 'POST', '/slack/events', 200, { ok: true }).request(4000, 'POST', '/slack/events', 200, { ok: true }).slack(6000, 'Order 1041 is preparing.');
  const both = moved.say([[2000, 'the bot should reply'], [8000, 'the bot should reply']], { stop: 10000 });
  assert.deepEqual(both.map((c) => c[0].split(':')[0]), ['mismatch', 'match']);
});

test('a step the tester only describes is taken as a step, when there is no page to see it on', () => {
  // A bot in Socket Mode: nothing arrives over HTTP. The tester types in Slack and says so.
  const rec = wireRecording().slack(2500, 'Order 1041 is preparing.');
  const said = [
    [1000, 'I mentioned the bot in the orders channel'],
    [4000, 'the bot should reply saying order 1041 is preparing'],
    [10000, "I've asked about order 9999."],
    [12000, 'the bot should not reply'],
    [12500, 'the bot should reply']
  ];
  const out = rec.say(said, { stop: 14000 });
  assert.match(out[0][0], /^note: Taken as a step you did: "Mentioned the bot in the orders channel"/);
  assert.deepEqual(out[1], ['match: The message sent to Slack to "C024BE91L" says "Order 1041 is preparing."']);
  assert.match(out[2][0], /^note: Taken as a step you did: "Asked about order 9999"/);
  // The reply to the first step is not counted against the second.
  assert.match(out[3][0], /^match: No message was sent/);
  assert.match(out[4][0], /^mismatch: No message was sent/);
  const a = out.analysis;
  assert.deepEqual(a.steps.map((x) => x.text), [
    'Start with the service at http://localhost:8080',
    'Mentioned the bot in the orders channel (as told by the tester)',
    'Asked about order 9999 (as told by the tester)'
  ]);
  assert.equal(a.items[1].checks[0].timing.triggerLabel, 'you said "Mentioned the bot in the orders channel"');
  assert.equal(a.items[1].afterStep, 2);
  assert.equal(a.items[3].afterStep, 3);
  assert.equal(a.summary.notes, 2);

  // Said the other way round, before doing it: what the service does next is what it was about.
  const before = wireRecording().slack(3000, 'Order 1041 is preparing.');
  assert.deepEqual(before.say([[1000, 'when I mention the bot it should reply saying order 1041 is preparing']], { stop: 9000 })[0], ['match: The message sent to Slack to "C024BE91L" says "Order 1041 is preparing."']);
  assert.match(before.say([[1000, 'when I mention the bot it should reply saying order 1041 is preparing']], { now: 2000 })[0][0], /^pending: Waiting for your next request, or for the service to do something…/);
  const nothing = wireRecording();
  assert.match(nothing.say([[1000, 'when I mention the bot it should reply']], { stop: 9000 })[0][0], /^unverified: You said this would happen after your next action, but the recording ended before one/);

  // An expectation is never mistaken for a step, and on a page a step is something EXPECT sees for itself.
  assert.match(rec.say([[1000, 'I sent a message and it should reply']], { stop: 9000 })[0].join(' '), /^(?!note: Taken as a step)/);
  const page = new Recording();
  page.page('http://app.test/', 'App').full([el({ eid: 'p1:1', tag: 'button', role: 'button', name: 'Save', text: 'Save' })]);
  const onPage = analyze({ events: page.events, utterances: [{ id: 'u1', t1: page.t + 500, text: 'I clicked the save button' }], startedAt: page.t0, stoppedAt: page.t + 900 }, { now: page.t + 900 });
  assert.doesNotMatch(onPage.items[0].checks[0].verdict.seen, /Taken as a step/);
  assert.deepEqual(onPage.steps.map((x) => x.type), ['open']);
});

test('"when I post an order" is about the request that was just sent, if that is what it was', () => {
  const rec = wireRecording()
    .request(1000, 'GET', '/api/users', 200, { users: [{ id: 1 }, { id: 2 }, { id: 3 }] })
    .request(5000, 'DELETE', '/api/users/3', 204)
    .request(9000, 'POST', '/api/orders', 201, { order: { id: 7, total: 300 } });
  // (A described step right after a request through the gateway is that request, not a new step.)
  assert.deepEqual(rec.say([[2000, 'I fetched the users'], [3000, 'it should return 3 users']], { stop: 4000 }).analysis.steps.map((x) => x.type), ['service', 'request']);
  const out = rec.say([
    [2000, 'when I get the users it should return 3 users'],           // said after doing it: about the request just sent
    [3000, 'when I delete user 3 it should return no content'],        // said before doing it: about the next request
    [6000, 'after deleting the user it should return no content'],
    [10000, 'when I post an order the total should be 300'],
    [10500, 'when I get the users it should return 3 users']           // not the last request, and none follows
  ], { stop: 12000 });
  assert.deepEqual(out[0], ['match: 3 found in "users": "users[0]", "users[1]", "users[2]"']);
  assert.deepEqual(out[1], ['match: DELETE /api/users/3 returned 204']);
  assert.deepEqual(out[2], ['match: DELETE /api/users/3 returned 204']);
  assert.deepEqual(out[3], ['match: "order.total" shows 300']);
  assert.match(out[4][0], /^unverified: You said this would happen after your next action/);
  assert.deepEqual(out.analysis.items.map((it) => it.afterStep), [2, 3, 3, 4, 4]);
});

test('"first name" and "last login" are names of fields, not positions in a list', () => {
  const rec = wireRecording().request(1000, 'GET', '/api/me', 200, {
    id: 7, first_name: 'Asha', last_name: 'Rao', username: 'asha', display_name: 'Asha R', lastLogin: '2026-12-01T09:30:00Z',
    firstOrder: { id: 1, total: 300 }, second_factor: true, orders: [{ id: 1, total: 300 }, { id: 2, total: 210 }]
  });
  const one = (text) => rec.say([[2500, text]], { stop: 4000 })[0][0];
  assert.equal(one('the last name should be Rao'), 'match: "last_name" says "Rao"');
  assert.equal(one('the first name should be Asha'), 'match: "first_name" says "Asha"');
  assert.equal(one('the last name should be Asha R'), 'mismatch: "last_name" says "Rao"');
  assert.equal(one('the first name should be Rao'), 'mismatch: "first_name" says "Asha"');
  assert.equal(one('the display name should be Asha R'), 'match: "display_name" says "Asha R"');
  assert.equal(one('the last login should be a date'), 'match: "lastLogin" is the string "2026-12-01T09:30:00Z"');
  assert.equal(one('the second factor should be true'), 'match: "second_factor" is true');
  assert.equal(one('the first order total should be 300'), 'match: "firstOrder.total" shows 300');
  // And a position is still a position where there is a list.
  assert.equal(one("the last order's total should be 210"), 'match: "orders[1].total" shows 210');
  assert.equal(one("the second order's total should be 300"), 'mismatch: "orders[1].total" shows 210');
});

test('the backend demo also works on a hosted copy, where recording other services is switched off', async () => {
  const hosted = await startExpectServer({ EXPECT_HOSTED: '1' });
  try {
    const s = await hosted.api('/api/sessions', { method: 'POST', body: { mode: 'service', demo: true } });
    assert.equal(s.target.label, 'Tapri orders API');
    const order = { items: [{ id: 'masala-chai', qty: 2 }], coupon: 'CHAI10', customer: { name: 'Asha Rao', email: 'asha@example.com', address: '12 Lake View Road', pincode: '560001' } };
    const res = await fetch(`${hosted.url}/__expect__/in/api/orders`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(order) });
    assert.equal(res.status, 201);
    assert.equal((await res.json()).order.total, 270);
    await sleep(250);
    const said = await hosted.api(`/api/sessions/${s.id}/utterances`, { method: 'POST', body: { text: 'a message should be posted to the kitchen channel' } });
    const view = await hosted.api(`/api/sessions/${s.id}/stop`, { method: 'POST', body: {} });
    const c = view.analysis.items.find((it) => it.utterance.id === said.id).checks[0];
    assert.equal(c.status, 'mismatch');
    assert.match(c.verdict.seen, /to "#kitchen-orders" was not delivered: Slack answered ok is false: channel_not_found/);
    assert.deepEqual(c.suspects.map((x) => `${x.file}:${x.line}`).slice(0, 2), ['notify.js:6', 'notify.js:20'], 'with suspect code from the X-ray of the shop');
    // Run again against the fixed build: the kitchen is told, at the right amount.
    const again = await hosted.api(`/api/sessions/${s.id}/rerun`, { method: 'POST', body: { build: 'fixed' } });
    const fixed = await hosted.api(`/api/sessions/${again.id}`);
    assert.equal(fixed.analysis.items[0].checks[0].status, 'match');
    assert.match(fixed.analysis.items[0].checks[0].verdict.seen, /to "#kitchen" says "New order #\d+: 2 × Masala Chai\. Total ₹270"/);
    // The gateway is for the demo only there; it is not a way to reach anything else.
    assert.equal((await fetch(`${hosted.url}/__expect__/in/api/products`)).status, 503);
  } finally { await hosted.stop(); }
});

test('a recording made by hand, of a page only, is unchanged by any of this', () => {
  const rec = new Recording();
  rec.page('http://app.test/', 'App').full([el({ eid: 'p1:1', tag: 'span', testid: 'status', text: 'delivered' }), el({ eid: 'p1:2', tag: 'span', testid: 'total', text: '404' })]);
  rec.wait(1000);
  const a = analyze({ events: rec.events, utterances: [
    { id: 'u1', t1: rec.t + 10, text: 'the status should be delivered' },
    { id: 'u2', t1: rec.t + 20, text: 'the total should be 404' },
    { id: 'u3', t1: rec.t + 30, text: 'it should call Slack' }
  ], startedAt: rec.t0, stoppedAt: rec.t + 100 }, { now: rec.t + 100 });
  assert.equal(a.surface, 'screen');
  assert.equal(a.wire, undefined);
  assert.deepEqual(a.items.map((it) => it.checks[0].status), ['match', 'match', 'unverified']);
  // The page did not call Slack; whether the backend did cannot be seen from a page. It says so.
  assert.match(a.items[2].checks[0].verdict.seen, /The page itself sent no request to slack\. If your backend makes that call, EXPECT sees it only when the backend sends it through the relay/);
});
