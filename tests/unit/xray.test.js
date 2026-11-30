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
