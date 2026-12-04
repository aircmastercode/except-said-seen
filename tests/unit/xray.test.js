// Repo X-ray: static scan -> app map -> suspect code for a mismatch.

import test from 'node:test';
import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { scanLocal, AppMap } from '../../server/xray/index.js';
import { parseGitHub, untar, readGitHub } from '../../server/xray/files.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const shop = scanLocal(path.join(ROOT, 'demo-shop'), { ignore: ['fixed'], name: 'Tapri demo shop' });

const mismatch = (expectation, verdict) => ({ status: 'mismatch', expectation, verdict });
const where = (r) => r.suspects.map((s) => `${s.file}:${s.line}`);

test('the demo shop is mapped: elements, routes, requests, vocabulary', () => {
  const s = shop.summary();
  assert.ok(s.stats.files >= 14 && s.stats.testids >= 30 && s.stats.functions >= 30, JSON.stringify(s.stats));
  assert.deepEqual(s.stack, ['JavaScript']);
  const routes = s.routes.map((r) => `${r.method} ${r.path}`);
  for (const r of ['GET /api/products', 'POST /api/orders', 'ANY /checkout']) assert.ok(routes.includes(r), `route ${r}`);
  const requests = s.requests.map((r) => `${r.method} ${r.path}`);
  assert.ok(requests.includes('POST api/orders'));
  assert.ok(requests.includes('GET api/coupons/'), 'a GET is not mistaken for the POST in the next function');
  for (const w of ['cart', 'checkout', 'coupon', 'order']) assert.ok(s.vocabulary.includes(w), `vocabulary has ${w}`);
  // The fixed build is a different release; it is not part of what was scanned.
  assert.equal([...shop.files.keys()].some((f) => f.startsWith('fixed/')), false);
});

test('bug 1 (badge counts lines): the line that sets it, then the function that computes it', () => {
  const r = shop.suspects(mismatch({ kind: 'text' }, { element: { testid: 'cart-count', text: '1' } }));
  assert.equal(r.suspects[0].file, 'public/js/app.js');
  assert.match(r.suspects[0].why, /sets `textContent` on `cart-count`/);
  assert.equal(where(r)[1], 'public/js/cart-count.js:2');
  assert.match(r.suspects[1].excerpt, /return cart\.lines\.length;/);
  assert.match(r.suspects[1].excerpt, /^> 2 \|/m, 'the suspect line is marked');
});

test('bug 2 (button never disabled): the exact assignment, and the comment that states the intent', () => {
  const r = shop.suspects(mismatch({ kind: 'state', op: 'disabled' }, { element: { testid: 'place-order' } }));
  assert.match(r.suspects[0].excerpt, /> \d+ \|\s+button\.disabled = !form\.checkValidity;/);
  assert.equal(r.claims[0].text, '"The order can only be placed once every required field is filled in correctly."');
});

test('bug 4 (coupon maths): follows the value into the pricing functions', () => {
  const r = shop.suspects(mismatch({ kind: 'text' }, { element: { testid: 'cart-total', text: '₹290' } }));
  const files = where(r);
  assert.ok(files.some((f) => f.startsWith('public/js/pricing.js:')), files.join(', '));
  const discount = r.suspects.find((s) => /discount\(\)/.test(s.why));
  assert.ok(discount, 'discount() is among the suspects');
  assert.match(discount.excerpt, /Math\.min\(cart\.coupon\.percent/);
});

test('bug 3 (success shown for a failed order): the throwing line, the wrong message, the server line', () => {
  const r = shop.suspects(mismatch({ kind: 'exists', op: 'present' }, {
    instead: { testid: 'toast', text: 'Order placed!' },
    element: { testid: 'toast', text: 'Order placed!' },
    related: {
      requests: [{ method: 'POST', url: '/shop/api/orders', status: 422, resBody: '{"error":"Sorry, we do not deliver to 110001 yet"}' }],
      console: [{ text: "Unhandled promise rejection: Cannot read properties of undefined (reading 'id')", stack: 'TypeError: x\n    at HTMLFormElement.<anonymous> (http://localhost:3000/shop/assets/js/checkout-form.js:68:32)' }]
    }
  }));
  assert.equal(where(r)[0], 'public/js/checkout-form.js:68');
  assert.match(r.suspects[0].why, /an exception was thrown here/);
  assert.match(r.suspects[0].why, /"Order placed!" is shown/, 'the message two lines up is folded into the same suspect');
  const server = r.suspects.find((s) => s.file === 'server.js' && /answers 422/.test(s.why));
  assert.ok(server, 'the server line that produced the 422 is found through its message template');
  assert.match(server.excerpt, /Sorry, we do not deliver to/);
});

test('names from the source become aliases, and the source can vouch for an element', () => {
  assert.ok(shop.aliasOf({ testid: 'cart-count' }).includes('badge'));
  assert.ok(shop.aliasOf({ testid: 'place-order' }).includes('checkout'));
  // Dynamic test ids in the source ("add-${product.id}") match the ids seen at runtime.
  assert.ok(shop.elementsFor({ testid: 'add-masala-chai' }).length >= 1);
  assert.deepEqual(shop.aliasOf({ testid: 'no-such-thing' }), []);
  const found = shop.lookup({ tokens: ['product', 'dialog'] });
  assert.equal(found.what, 'data-testid="product-dialog"');
  assert.match(found.where, /^public\/js\/product-details\.js:\d+$/);
  assert.equal(shop.lookup({ tokens: ['wishlist'] }), null);
});

test('a React + Express codebase: JSX attributes, router and server routes, requests, tests', () => {
  const map = new AppMap([
    { path: 'package.json', content: JSON.stringify({ dependencies: { react: '^18', 'react-router-dom': '^6', express: '^4' }, devDependencies: { typescript: '^5', '@playwright/test': '^1' } }) },
    { path: 'src/components/CartButton.tsx', content: [
      'export function CartButton({ count }: { count: number }) {',
      '  return (',
      '    <a className="shopping_cart_link" data-test="shopping-cart-link" href="/cart">',
      '      {count > 0 && <span className="shopping_cart_badge" data-test="shopping-cart-badge">{count}</span>}',
      '    </a>',
      '  );',
      '}'
    ].join('\n') },
    { path: 'src/App.tsx', content: '<Routes>\n  <Route path="/inventory" element={<Inventory />} />\n  <Route path="cart" element={<Cart />} />\n</Routes>' },
    { path: 'src/api.ts', content: "export const save = (body: unknown) =>\n  fetch('/api/orders', {\n    method: 'POST',\n    body: JSON.stringify(body)\n  });\nexport const list = () => fetch('/api/items');" },
    { path: 'server/routes.js', content: "router.post('/api/orders', createOrder);\napp.get('/api/items', listItems);" },
    { path: 'tests/cart.spec.ts', content: "test('badge', async ({ page }) => {\n  await expect(page.locator('[data-test=\"shopping-cart-badge\"]')).toHaveText('1');\n});" },
    { path: 'node_modules/x/index.js', content: 'ignored by the walker, but harmless if present' }
  ], { name: 'fixture' });
  const s = map.summary();
  assert.deepEqual(s.stack.sort(), ['Express', 'Playwright', 'React', 'React Router', 'TypeScript']);
  assert.deepEqual(s.elements.filter((e) => e.testid).map((e) => e.testid), ['shopping-cart-link', 'shopping-cart-badge']);
  assert.deepEqual(s.routes.map((r) => `${r.type} ${r.method} ${r.path}`).sort(), ['api GET /api/items', 'api POST /api/orders', 'page GET /cart', 'page GET /inventory']);
  assert.deepEqual(s.requests.map((r) => `${r.method} ${r.path}`), ['POST /api/orders', 'GET /api/items']);
  assert.equal(s.stats.assertions, 1, 'assertions in test files are indexed, their selectors are not treated as elements');
  // Non-standard test id attributes are understood.
  const r = map.suspects(mismatch({ kind: 'text' }, { element: { testid: 'shopping-cart-badge', text: '1' } }));
  assert.equal(where(r)[0], 'src/components/CartButton.tsx:4');
  assert.deepEqual(map.aliasOf({ testid: 'shopping-cart-badge' }).sort(), ['button', 'cart']);
});

// ---------------------------------------------------------------------------
// fetching source from GitHub
// ---------------------------------------------------------------------------

function tarEntry(name, content, type = '0') {
  const data = Buffer.from(content);
  const head = Buffer.alloc(512);
  head.write(name.slice(0, 100), 0);
  head.write('0000644\0', 100);
  head.write(data.length.toString(8).padStart(11, '0') + '\0', 124);
  head.write(type, 156);
  head.write('ustar\0', 257);
  return Buffer.concat([head, data, Buffer.alloc((512 - (data.length % 512)) % 512)]);
}

test('GitHub references are understood in their common forms', () => {
  assert.deepEqual(parseGitHub('https://github.com/saucelabs/sample-app-web'), { owner: 'saucelabs', repo: 'sample-app-web', ref: '', subdir: '' });
  assert.deepEqual(parseGitHub('github.com/a/b.git'), { owner: 'a', repo: 'b', ref: '', subdir: '' });
  assert.deepEqual(parseGitHub('https://github.com/a/b/tree/dev/packages/web/'), { owner: 'a', repo: 'b', ref: 'dev', subdir: 'packages/web' });
  assert.deepEqual(parseGitHub('a/b'), { owner: 'a', repo: 'b', ref: '', subdir: '' });
  assert.equal(parseGitHub('not a repo'), null);
});

test('the tar reader handles plain, pax and long-name entries', () => {
  const long = 'src/' + 'deep/'.repeat(25) + 'file.js';
  const tar = Buffer.concat([
    tarEntry('pax_global_header', '52 comment=0123456789012345678901234567890123456789\n', 'g'),
    tarEntry('repo-abc/', '', '5'),
    tarEntry('repo-abc/a.js', 'A'),
    tarEntry('PaxHeader', `${String(long.length + 'repo-abc/'.length + 9).padStart(2)} path=repo-abc/${long}\n`, 'x'),
    tarEntry('truncated-name', 'LONG'),
    tarEntry('././@LongLink', 'repo-abc/gnu-long-name.js\0', 'L'),
    tarEntry('short', 'GNU'),
    Buffer.alloc(1024)
  ]);
  const files = [...untar(tar)].map((e) => [e.name, e.data.toString()]);
  assert.deepEqual(files, [['repo-abc/a.js', 'A'], [`repo-abc/${long}`, 'LONG'], ['repo-abc/gnu-long-name.js', 'GNU']]);
});

test('a repository tarball is fetched, unpacked in memory and filtered to source files', async () => {
  const tar = zlib.gzipSync(Buffer.concat([
    tarEntry('repo-sha/src/App.jsx', '<button data-testid="save">Save</button>'),
    tarEntry('repo-sha/node_modules/lib/index.js', 'skip me'),
    tarEntry('repo-sha/logo.png', 'binary'),
    tarEntry('repo-sha/dist/bundle.min.js', 'skip me too'),
    tarEntry('repo-sha/packages/web/index.html', '<h1 id="title">Hi</h1>'),
    Buffer.alloc(1024)
  ]));
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(url);
    if (url.endsWith('/HEAD')) return { ok: false, status: 404 };
    return { ok: true, status: 200, arrayBuffer: async () => tar.buffer.slice(tar.byteOffset, tar.byteOffset + tar.byteLength) };
  };
  const whole = await readGitHub('https://github.com/acme/shop', { fetchImpl });
  assert.deepEqual(whole.files.map((f) => f.path), ['src/App.jsx', 'packages/web/index.html']);
  assert.equal(whole.ref, 'main', 'falls back from HEAD to main');
  assert.deepEqual(calls, ['https://codeload.github.com/acme/shop/tar.gz/HEAD', 'https://codeload.github.com/acme/shop/tar.gz/main']);

  const sub = await readGitHub('https://github.com/acme/shop/tree/main/packages/web', { fetchImpl });
  assert.deepEqual(sub.files.map((f) => f.path), ['index.html']);

  await assert.rejects(readGitHub('https://github.com/acme/missing', { fetchImpl: async () => ({ ok: false, status: 404 }) }), /no public repository acme\/missing/);
  await assert.rejects(readGitHub('nonsense', { fetchImpl }), /does not look like a GitHub repository/);
});

test('a path that is not a readable folder is a clear error, not a crash', () => {
  assert.throws(() => scanLocal('/definitely/not/here'), /is not a directory EXPECT can read/);
});

// ---------------------------------------------------------------------------
// Backends
// ---------------------------------------------------------------------------

const scan = (files) => new AppMap(Object.entries(files).map(([p, content]) => ({ path: p, content })), { name: 'test' });
const routesOf = (map) => map.summary().routes.map((r) => `${r.method} ${r.path}`);

test('routes are found however a backend declares them', () => {
  const map = scan({
    'express/app.js': "const app = require('express')();\napp.get('/api/users', list);\nrouter.post('/api/users', create);\napp.delete('/api/users/:id', remove);\n",
    'fastify/server.js': "fastify.route({\n  method: 'PUT',\n  url: '/items/:id',\n  handler: update\n});\nfastify.get('/health', ok);\n",
    'raw/server.js': "http.createServer((req, res) => {\n  if (p === '/api/login' && m === 'POST') return login(req, res);\n  if ((r = /^\\/api\\/orders\\/(\\d+)$/.exec(p)) && m === 'GET') return order(r[1]);\n  switch (url.pathname) {\n    case '/metrics':\n      return metrics(res);\n  }\n});\n",
    'nest/orders.controller.ts': "@Controller('orders')\nexport class OrdersController {\n  @Get()\n  findAll() {}\n  @Post(':id/refund')\n  refund() {}\n}\n",
    'flask/app.py': "@app.route('/api/items')\ndef items():\n    return jsonify(items)\n\n@app.post('/api/items')\ndef create():\n    pass\n",
    'fastapi/main.py': "@router.get('/v1/users/{user_id}')\nasync def user(user_id: int):\n    return {'id': user_id}\n",
    'django/urls.py': "urlpatterns = [\n    path('orders/<int:pk>/', views.order),\n    re_path(r'^reports/(?P<year>[0-9]{4})/$', views.report),\n]\n",
    'go/main.go': 'func main() {\n\thttp.HandleFunc("/healthz", health)\n\tmux.HandleFunc("POST /orders", createOrder)\n\tr.GET("/users/:id", getUser)\n}\n',
    'rails/config/routes.rb': "Rails.application.routes.draw do\n  get '/dashboard', to: 'dashboard#show'\n  resources :invoices\nend\n",
    'dotnet/Program.cs': 'app.MapPost("/api/payments", (Payment p) => Results.Ok());\n[HttpGet("api/customers/{id}")]\npublic IActionResult Get(int id) { return Ok(); }\n',
    'spring/Api.java': '@GetMapping("/api/books")\npublic List<Book> books() { return repo.findAll(); }\n',
    'laravel/routes/api.php': "Route::post('/api/tickets', [TicketController::class, 'store']);\n",
    'next/app/api/hello/route.ts': 'export async function GET() { return Response.json({ ok: true }); }\n'
  });
  const routes = routesOf(map);
  for (const r of [
    'GET /api/users', 'POST /api/users', 'DELETE /api/users/:id', 'PUT /items/:id', 'GET /health', 'POST /api/login', 'GET /api/orders/:id', 'ANY /metrics',
    'GET /orders', 'POST /orders/:id/refund', 'ANY /api/items', 'POST /api/items', 'GET /v1/users/{user_id}', 'ANY /orders/:pk/', 'ANY /reports/:year/',
    'ANY /healthz', 'POST /orders', 'GET /users/:id', 'GET /dashboard', 'ANY /invoices', 'POST /api/payments', 'GET /api/customers/{id}', 'GET /api/books',
    'POST /api/tickets', 'ANY /api/hello'
  ]) assert.ok(routes.includes(r), `route "${r}" in ${routes.join(' | ')}`);
  // A request is matched to its handler whatever the id in the path is.
  assert.equal(map.handlerOf('GET', '/api/orders/1042').file, 'raw/server.js');
  assert.equal(map.handlerOf('POST', '/orders/77/refund').file, 'nest/orders.controller.ts');
});

test('a chat bot\'s handlers are routes too, and what a repo calls is listed with where', () => {
  const map = scan({
    'package.json': JSON.stringify({ dependencies: { '@slack/bolt': '^3', stripe: '^14', express: '^4' } }),
    'bot/app.js': [
      "const { App } = require('@slack/bolt');",
      'const app = new App({ token: process.env.SLACK_BOT_TOKEN, signingSecret: process.env.SLACK_SIGNING_SECRET });',
      "app.command('/order-status', async ({ command, ack, respond }) => {",
      '  await ack();',
      "  await respond(`Order ${command.text} is on its way`);",
      '});',
      "app.event('app_mention', async ({ event, client }) => {",
      "  await client.chat.postMessage({ channel: event.channel, thread_ts: event.ts, text: 'On it' });",
      '});',
      "app.action('approve_refund', async ({ ack }) => { await ack(); });",
      "app.message(/hello/i, async ({ say }) => { await say('Hi there'); });",
      "app.on('error', console.error);"
    ].join('\n'),
    'billing/charge.js': [
      "const stripe = require('stripe')(process.env.STRIPE_SECRET_KEY);",
      'async function charge(order) {',
      "  const intent = await stripe.paymentIntents.create({ amount: order.total * 100, currency: 'inr' });",
      "  await fetch('https://hooks.slack.com/services/T000/B000/XXXX', { method: 'POST', body: JSON.stringify({ text: 'Paid' }) });",
      "  await axios.post(`${process.env.INVENTORY_URL}/v2/reserve`, { sku: order.sku });",
      "  logger.error('charge failed for order %s', order.id);",
      '}'
    ].join('\n'),
    'worker/mail.py': [
      'import os, requests',
      "API = os.environ['MAIL_API_URL']",
      'def send(to):',
      "    requests.post(f'{API}/mail/send', json={'to': to})",
      "    logging.warning('mail queued for %s', to)"
    ].join('\n'),
    'tests/charge.test.js': "test('charges', () => { stripe.charges.create({}); });\n"
  });
  const s = map.summary();
  assert.ok(['Slack Bolt', 'Stripe', 'Express'].every((x) => s.stack.includes(x)), s.stack.join(', '));
  const handlers = s.routes.filter((r) => r.type === 'event').map((r) => `${r.method} ${r.path}`);
  assert.deepEqual(handlers, ['COMMAND /order-status', 'EVENT app_mention', 'ACTION approve_refund', 'MESSAGE /hello/i']);
  assert.equal(s.stats.handlers, 4);
  const talks = s.integrations.map((i) => `${i.service}: ${i.noun} @ ${i.where[0].file}:${i.where[0].line}`);
  assert.ok(talks.some((t) => t.startsWith('Slack: message @ bot/app.js')), talks.join(' | '));
  assert.ok(talks.some((t) => t.startsWith('Stripe: payment @ billing/charge.js:3')), talks.join(' | '));
  const slack = s.integrations.find((i) => i.service === 'Slack' && i.noun === 'message');
  assert.deepEqual(slack.where.map((w) => `${w.file}:${w.line}`), ['bot/app.js:5', 'bot/app.js:8', 'bot/app.js:11', 'billing/charge.js:4'], 'a reply, a posted message, say(), and an incoming webhook are all messages to Slack');
  assert.ok(talks.includes('inventory service: call @ billing/charge.js:5'), 'a base URL in a variable names the service');
  assert.ok(talks.some((t) => /email @ worker\/mail\.py:4/.test(t)), talks.join(' | '));
  assert.equal(talks.some((t) => /tests\//.test(t)), false, 'what a test calls is not what the product calls');
  // Settings read from the environment, and which of them say where another service lives.
  const env = Object.fromEntries(s.env.map((e) => [e.name, Boolean(e.address)]));
  assert.deepEqual(env, { SLACK_BOT_TOKEN: false, SLACK_SIGNING_SECRET: false, STRIPE_SECRET_KEY: false, INVENTORY_URL: true, MAIL_API_URL: true });
  assert.ok(map.rec.logs.some((l) => l.level === 'error' && l.text === 'charge failed for order *' && l.file === 'billing/charge.js'));
  for (const w of ['slack', 'stripe', 'order']) assert.ok(s.vocabulary.includes(w), `vocabulary has ${w}`);
});

test('a mismatch in a recorded service is traced to the handler, the field, the call and the words', () => {
  const shopMap = scanLocal(path.join(ROOT, 'demo-shop'), { ignore: ['fixed', 'chat-stub.js'], name: 'Tapri demo shop' });
  const analysis = {
    surface: 'wire',
    wire: { exchanges: [
      { id: 'x1', dir: 'in', method: 'POST', url: '/api/orders', status: 201 },
      { id: 'o1', dir: 'out', method: 'POST', url: 'http://127.0.0.1:3000/demo-chat/api/chat.postMessage', peer: 'Slack', status: 200, soft: 'the body says ok is false: channel_not_found',
        reqBody: JSON.stringify({ channel: '#kitchen-orders', text: 'New order #1042: 2 × Masala Chai. Total ₹300' }) }
    ] }
  };
  const message = { tag: 'message', path: 'Slack message', text: 'New order #1042: 2 × Masala Chai. Total ₹300', to: '#kitchen-orders', wire: { x: 'o1', dir: 'out', part: 'message', peer: 'Slack' } };

  // It did not arrive: where it was sent comes first.
  const undelivered = shopMap.suspects(mismatch({ kind: 'exists' }, { element: message, instead: message }), analysis);
  assert.deepEqual(where(undelivered), ['notify.js:6', 'notify.js:20', 'notify.js:11']);
  assert.match(undelivered.suspects[0].why, /"#kitchen-orders"/);
  assert.match(undelivered.suspects[0].excerpt, /> 6 \| const KITCHEN_CHANNEL = '#kitchen-orders';/);
  assert.match(undelivered.suspects[1].why, /the call to Slack \(chat\.postMessage\) is made here/);
  // It says the wrong thing: where the words are put together comes first, and the code's own comment disagrees with it.
  const wording = shopMap.suspects(mismatch({ kind: 'text' }, { element: message }), analysis);
  assert.equal(where(wording)[0], 'notify.js:11');
  assert.match(wording.suspects[0].excerpt, /Total ₹\$\{order\.subtotal\}/);
  assert.deepEqual(wording.claims.map((c) => `${c.file}:${c.line} ${c.text}`)[0], 'notify.js:8 "One line for the kitchen: what was ordered, and what it comes to after any coupon."');
  // A field of the response: the handler, and the line that sets it.
  const total = { tag: 'field', path: 'order.total', text: '300', wire: { x: 'x1', dir: 'in', part: 'body' } };
  const field = shopMap.suspects(mismatch({ kind: 'text', valueType: 'number' }, { element: total }), analysis);
  assert.equal(field.suspects[0].file, 'server.js');
  assert.match(field.suspects[0].why, /this line sets `total` in what is returned/);
  assert.match(field.suspects[0].excerpt, /total: subtotal - discount/);
  assert.ok(field.suspects.some((x) => /POST \/api\/orders is handled here/.test(x.why)));
  // "It should succeed", when a call behind the response was refused: the handler, the call, and what was sent.
  const outcome = shopMap.suspects(mismatch({ kind: 'outcome' }, { requests: [{ ...analysis.wire.exchanges[0] }, { ...analysis.wire.exchanges[1] }] }), analysis);
  assert.deepEqual(where(outcome).sort(), ['notify.js:20', 'notify.js:6', 'server.js:86'].sort());
  assert.equal(outcome.suspects.some((x) => /public\//.test(x.file)), false, 'in a recording of the service alone, the front end did not send the request');
});

test('stack traces from other languages lead to their lines', () => {
  const map = scan({
    'app/orders.py': 'def create(order):\n    total = order["total"]\n    return total\n',
    'cmd/server/main.go': 'package main\nfunc handler() {\n\tpanic("boom")\n}\n',
    'src/main/java/com/shop/OrderService.java': 'class OrderService {\n  void place() {\n    throw new IllegalStateException();\n  }\n}\n',
    'lib/worker.rb': "def run\n  raise 'nope'\nend\n",
    'app/Orders.php': "<?php\nclass Orders {\n  function place() { throw new Exception('no'); }\n}\n",
    'src/jobs/report.js': 'function build() {\n  throw new Error("x");\n}\n'
  });
  const at = (stack) => where(map.suspects(mismatch({ kind: 'console' }, { logs: [{ text: 'error', stack }] })));
  assert.deepEqual(at('Traceback (most recent call last):\n  File "/srv/app/orders.py", line 2, in create\nKeyError: \'total\''), ['app/orders.py:2']);
  assert.deepEqual(at('panic: boom\n\ngoroutine 1 [running]:\nmain.handler()\n\t/build/cmd/server/main.go:3 +0x39'), ['cmd/server/main.go:3']);
  assert.deepEqual(at('java.lang.IllegalStateException\n\tat com.shop.OrderService.place(OrderService.java:3)\n\tat java.base/java.lang.Thread.run(Thread.java:840)'), ['src/main/java/com/shop/OrderService.java:3']);
  assert.deepEqual(at("/srv/lib/worker.rb:2:in `run': nope (RuntimeError)"), ['lib/worker.rb:2']);
  assert.deepEqual(at('PHP Fatal error:  Uncaught Exception: no\nStack trace:\n#0 /var/www/app/Orders.php(3): Orders->place()\n#1 {main}'), ['app/Orders.php:3']);
  assert.deepEqual(at('Error: x\n    at build (/srv/src/jobs/report.js:2:9)\n    at node:internal/process/task_queues:95:5\n    at /srv/node_modules/express/lib/router/layer.js:95:5'), ['src/jobs/report.js:2']);
});

test('a router\'s prefix is part of its routes, wherever the prefix is written', () => {
  const map = scan({
    // FastAPI: the prefix is on the router, in the same file.
    'app/api/routes/items.py': 'router = APIRouter(prefix="/items", tags=["items"])\n\n@router.get("/")\ndef read_items():\n    return []\n\n@router.put("/{id}")\ndef update_item(id: int):\n    return {}\n',
    // FastAPI: the prefix is where the router is included.
    'app/api/routes/users.py': 'router = APIRouter()\n\n@router.get("/{user_id}")\ndef read_user(user_id: int):\n    return {}\n',
    'app/api/main.py': 'api_router = APIRouter()\napi_router.include_router(users.router, prefix="/users")\n',
    // Flask: a blueprint with a prefix.
    'shop/orders.py': "bp = Blueprint('orders', __name__, url_prefix='/orders')\n\n@bp.route('/<int:id>')\ndef order(id):\n    return jsonify({})\n",
    // Express: mounted in another file, under a name that matches the file.
    'src/routes/articles.js': "const router = require('express').Router();\nrouter.get('/', list);\nrouter.get('/:slug', one);\nrouter.post('/', create);\nmodule.exports = router;\n",
    'src/app.js': "const articlesRouter = require('./routes/articles');\napp.use('/api/articles', articlesRouter);\napp.get('/health', (req, res) => res.json({ ok: true }));\napp.get('/', (req, res) => res.render('home'));\napp.get('/about', (req, res) => {\n  res.sendFile('about.html');\n});\n",
    // A formatter puts the path on a line of its own.
    'src/routes/profiles.ts': "router.get(\n  '/profiles/:username',\n  auth.optional,\n  async (req, res) => { res.json({}); },\n);\nrouter.delete(\n  '/profiles/:username/follow',\n  auth.required,\n  handler,\n);\n",
    'app/api/routes/login.py': '@router.post(\n    "/password-recovery-html-content/{email}",\n    dependencies=[Depends(get_current_active_superuser)],\n)\ndef recover_html(email: str):\n    return HTMLResponse(content="")\n'
  });
  const routes = map.summary().routes.map((r) => `${r.type} ${r.method} ${r.path}`);
  for (const r of ['api GET /items', 'api PUT /items/{id}', 'api GET /users/{user_id}', 'api ANY /orders/<int:id>', 'api GET /api/articles', 'api GET /api/articles/:slug', 'api POST /api/articles', 'api GET /health',
    'api GET /profiles/:username', 'api DELETE /profiles/:username/follow', 'api POST /password-recovery-html-content/{email}']) {
    assert.ok(routes.includes(r), `"${r}" in ${routes.join(' | ')}`);
  }
  // A GET that renders a template or sends a file is a page; the rest are endpoints.
  assert.ok(routes.includes('page GET /'));
  assert.ok(routes.includes('page GET /about'));
  // With the prefix, two routes that both end in an id are no longer the same route.
  assert.equal(map.handlerOf('GET', '/api/v1/users/7').file, 'app/api/routes/users.py');
  assert.equal(map.handlerOf('PUT', '/api/v1/items/7').file, 'app/api/routes/items.py');
  assert.equal(map.handlerOf('GET', '/api/articles/hello-world').file, 'src/routes/articles.js');
});

test('in a Slack app, say() and respond() are how it answers; words only tests use are not the app\'s words', () => {
  const map = scan({
    'app.py': [
      'from slack_bolt import App',
      'app = App(token=os.environ.get("SLACK_BOT_TOKEN"))',
      '@app.message("hello")',
      'def message_hello(message, say):',
      '    say(',
      '        blocks=[{"type": "section", "text": {"type": "mrkdwn", "text": f"Hey there <@{message[\'user\']}>!"}}],',
      '        text=f"Hey there <@{message[\'user\']}>!"',
      '    )',
      '@app.command("/echo")',
      'def repeat_text(ack, respond, command):',
      '    ack()',
      '    respond(f"{command[\'text\']}")'
    ].join('\n'),
    'tests/test_app.py': 'def test_hello():\n    assert reply == "Zebra quokka wombat"\n',
    'notes.py': 'def say(words):\n    print(words)\nsay("not a Slack app")\n'
  });
  const s = map.summary();
  assert.deepEqual(s.routes.filter((r) => r.type === 'event').map((r) => `${r.method} ${r.path}`), ['MESSAGE hello', 'COMMAND /echo']);
  const slack = s.integrations.find((i) => i.service === 'Slack');
  assert.deepEqual(slack.where.map((w) => `${w.file}:${w.line}`), ['app.py:5', 'app.py:12'], 'the handler\'s say() and respond(), not their definitions');
  assert.equal(s.integrations.some((i) => i.where.some((w) => w.file === 'notes.py')), false, 'a function called say() elsewhere is just a function');
  assert.equal(s.vocabulary.some((w) => /zebra|quokka|wombat/.test(w)), false);
  assert.ok(s.vocabulary.includes('hello'));
});
