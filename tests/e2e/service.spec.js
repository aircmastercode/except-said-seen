// A backend has no page. These tests drive the studio the way a tester would while recording
// one: send requests, say what should have happened, read the report - and then run the test
// EXPECT exports, for real, against the service.

import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { test, expect } from './fixtures.js';
import { startLedgerApi } from '../fixtures/service/ledger-api.js';
import { startThirdParties } from '../fixtures/service/third-parties.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

function runExported(dir, env = {}) {
  const cli = path.join(ROOT, 'node_modules', '@playwright', 'test', 'cli.js');
  const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(?:PW_|PWTEST_|PLAYWRIGHT_|TEST_WORKER_INDEX|TEST_PARALLEL_INDEX|EXPECT_)/.test(k)));
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [cli, 'test', '--config', path.join(dir, 'playwright.config.mjs'), '--reporter=line'], { cwd: dir, env: { ...clean, ...env, CI: '1', FORCE_COLOR: '0' } });
    let out = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { out += d; });
    const timer = setTimeout(() => child.kill('SIGKILL'), 120_000);
    child.on('close', (status) => { clearTimeout(timer); resolve({ status, out }); });
  });
}

/** Type an expectation into the side panel and wait for its verdict. */
async function say(page, text, nth) {
  const input = page.locator('.say-input');
  await input.fill(text);
  await input.press('Enter');
  const entry = page.locator('.timeline .entry.say').nth(nth);
  await entry.locator('.check.match, .check.mismatch, .check.unverified').first().waitFor({ timeout: 20_000 });
  return entry;
}

test('the backend demo: no page, two requests, and what the response hides', async ({ page, expectApp }) => {
  await page.goto(expectApp.url);
  await page.getByTestId('run-backend-demo').click();
  await page.waitForSelector('.session[data-mode="recording"]');

  // While it runs: the stage shows the request, what came back, and the call the service made.
  const first = page.locator('.xch').first();
  await expect(first.locator('.method')).toHaveText('POST');
  await expect(first.locator('.path')).toHaveText('/api/orders');
  await expect(first.locator('header .status')).toHaveText('201');
  const call = first.locator('.call');
  await expect(call).toContainText('Slack message');
  await expect(call).toContainText('#kitchen-orders');
  await expect(call.locator('.call-says')).toHaveText('New order #1042: 2 × Masala Chai. Total ₹300');
  await expect(call).toHaveClass(/bad/);
  await expect(call.locator('.soft')).toHaveText('ok is false: channel_not_found');

  await page.waitForSelector('.session[data-mode="review"]', { timeout: 90_000 });
  // The response was a 201 with the right total. What was wrong was behind it.
  await expect(page.locator('.report-head h1')).toHaveText('The message sent to Slack to "#kitchen-orders" was not delivered (channel_not_found) (+1 more)');
  await expect(page.locator('.report-head .pills')).toContainText('2 mismatches');
  await expect(page.locator('.report-head .pills')).toContainText('4 matches');
  const cards = page.locator('.card.mismatch');
  await expect(cards).toHaveCount(2);
  await expect(cards.nth(0).locator('.said-line q')).toHaveText('A message should be posted to the kitchen channel.');
  await expect(cards.nth(0).locator('.suspect-head code').first()).toHaveText('notify.js:6');
  await expect(cards.nth(0).locator('.excerpt').first()).toContainText("const KITCHEN_CHANNEL = '#kitchen-orders';");
  await expect(cards.nth(1).locator('.said-line q')).toHaveText('The message should say total 270 rupees.');
  await expect(cards.nth(1).locator('.suspect-head code').first()).toHaveText('notify.js:11');
  await expect(cards.nth(1).locator('.claim').first()).toContainText('what it comes to after any coupon');
  await expect(page.locator('.card.match')).toHaveCount(4);
  await expect(page.getByRole('heading', { name: 'What went over the wire' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'API test (no browser)' })).toBeVisible();

  // The report as a GitHub issue: the calls the service made, and how to reproduce from a terminal.
  const id = /#\/s\/([\w-]+)/.exec(page.url())[1];
  const md = await expectApp.api(`/api/sessions/${id}/report.md`);
  expect(md).toContain('## Calls the service made');
  expect(md).toContain('`POST Slack chat.postMessage` → 200, but the body says ok is false: channel_not_found');
  expect(md).toContain("curl -i -X POST 'http://localhost:");
  expect(md).toContain('**Suspect code:** `notify.js:6`');

  // After the fix: the same requests, the same sentences, and everything matches.
  await page.getByRole('button', { name: 'Re-run against the fixed build' }).click();
  await expect(page.locator('.compare-headline')).toHaveText('All 2 mismatches are fixed: every expectation now matches.', { timeout: 60_000 });
  await expect(page.locator('.session-title .target')).toHaveText('Tapri orders API, fixed build v1.4.3');
  await expect(page.locator('.card.mismatch')).toHaveCount(0);
  const kitchen = await expectApp.api('/demo-chat/api/conversations.history?channel=%23kitchen');
  expect(kitchen.messages[0].text).toMatch(/^New order #\d+: 2 × Masala Chai\. Total ₹270$/);
});

test('a service of your own: requests from the studio, spoken expectations, and an exported test that really runs', async ({ page, expectApp }) => {
  const third = await startThirdParties();
  const relay = `${expectApp.url}/__expect__/relay`;
  const service = await startLedgerApi({ chatUrl: `${relay}/~slack/http/${third.host}/api`, paymentsUrl: `${relay}/~stripe/http/${third.host}` });
  let dir = null;
  try {
    await page.goto(expectApp.url);
    await page.getByTestId('service-url').fill(service.url);
    await page.getByTestId('record-service').click();
    await page.waitForSelector('.session[data-mode="recording"]');
    await expect(page.locator('.wire-empty h2')).toHaveText('Waiting for the first request');

    // A request typed into the stage goes to the service through EXPECT.
    await page.getByTestId('wire-path').fill('/api/users/2');
    await page.getByTestId('wire-send').click();
    await expect(page.locator('.xch').first().locator('header .status')).toHaveText('200');
    await expect(page.locator('.xch').first().locator('pre').last()).toContainText('"name": "Bilal Khan"');
    const wrong = await say(page, 'the role should be admin', 0);
    await expect(wrong.locator('.check')).toHaveClass(/mismatch/);
    await expect(wrong.locator('.seen-line')).toHaveText('Seen "role" says "editor"');
    const right = await say(page, 'it should return 200 and the name should be Bilal Khan', 1);
    await expect(right.locator('.check.match')).toHaveCount(2);

    // What is typed is shown as it is read, before it is added.
    await page.locator('.say-input').fill('a message should be posted to the orders channel');
    await expect(page.locator('.understood')).toContainText('Reads as:');
    await page.locator('.say-input').fill('');

    // A request with a body; the service calls a payment provider and a chat service because of it.
    await page.getByTestId('wire-method').selectOption('POST');
    await page.getByTestId('wire-path').fill('/api/orders');
    await page.getByTestId('wire-body').fill('{ "customer": "Asha Rao", "items": [{ "sku": "chai", "qty": 2 }] }');
    await page.getByTestId('wire-send').click();
    const order = page.locator('.xch').nth(1);
    await expect(order.locator('header .status')).toHaveText('201');
    await expect(order.locator('.call')).toHaveCount(2);
    await expect(order.locator('.call').nth(0)).toContainText('Stripe charge');
    await expect(order.locator('.call').nth(1).locator('.call-says')).toHaveText('New order #1042 from Asha Rao: ₹300');
    const sent = await say(page, 'a message should be posted to the orders channel saying new order', 2);
    await expect(sent.locator('.check')).toHaveClass(/match/);
    const charged = await say(page, 'it should charge 300 rupees and the order total should be 300', 3);
    await expect(charged.locator('.check.match')).toHaveCount(2);

    // Dictation arrives as a paste (that is how Wispr Flow delivers it); with no field selected it is taken.
    await page.locator('.wire-log').click();
    await page.evaluate(() => {
      const data = new DataTransfer();
      data.setData('text/plain', 'it should not call Twilio');
      document.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
    });
    const dictated = page.locator('.timeline .entry.say').nth(4);
    await expect(dictated.locator('.source')).toContainText('Dictated');
    await expect(dictated.locator('.check')).toHaveClass(/match/, { timeout: 20_000 });

    await page.getByRole('button', { name: 'Stop and build the report' }).click();
    await page.waitForSelector('.session[data-mode="review"]');
    await expect(page.locator('.report-head h1')).toHaveText('"role" says "editor"');
    await expect(page.locator('.report-head .pills')).toContainText('1 mismatch');
    await expect(page.locator('.report-head .pills')).toContainText('6 matches');

    // The exported test needs no browser. It fails where "said" did not match "seen"...
    const id = /#\/s\/([\w-]+)/.exec(page.url())[1];
    const spec = await expectApp.api(`/api/sessions/${id}/test.spec.ts`);
    expect(spec).toContain("async ({ request }) =>");
    dir = path.join(ROOT, '.expect-exported', id);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'repro.spec.ts'), spec);
    fs.writeFileSync(path.join(dir, 'playwright.config.mjs'), "export default { testDir: '.', respectGitIgnore: false, outputDir: './out', timeout: 60000, workers: 1 };\n");
    const failing = await runExported(dir);
    expect(failing.status, failing.out).toBe(1);
    expect(failing.out).toContain('Error: Said: "the role should be admin"');
    expect(failing.out).not.toContain('Error: Said: "it should return 200 and the name should be Bilal Khan"');
    expect(failing.out).not.toContain('Error: Said: "it should charge 300 rupees and the order total should be 300"');
    expect(failing.out).toMatch(/1 failed/);

    // ... and passes once the service does what was said.
    await fetch(`${service.url}/api/users/2`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ role: 'admin' }) });
    const passing = await runExported(dir);
    expect(passing.status, passing.out).toBe(0);
    expect(passing.out).toMatch(/1 passed/);

    // Re-running from the report sends the same requests again; the role is admin now.
    await page.getByRole('button', { name: 'Re-run this recording' }).click();
    await expect(page.locator('.compare-headline')).toHaveText('All 1 mismatches are fixed: every expectation now matches.', { timeout: 60_000 });
  } finally {
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
    await service.close();
    await third.close();
  }
});

test('a page and its backend in one recording: what the click showed, and what it set off', async ({ page, expectApp }) => {
  const { recordShop, say: sayInPage, stopAndAnalyze } = await import('./fixtures.js');
  const session = await recordShop(page, expectApp);
  await page.getByTestId('add-masala-chai').click();
  await page.getByTestId('cart-button').click();
  await page.getByTestId('go-checkout').click();
  await page.locator('#name').fill('Asha Rao');
  await page.locator('#email').fill('asha@example.com');
  await page.locator('#address').fill('12 Lake View Road');
  await page.locator('#pincode').fill('560001');
  await page.getByTestId('place-order').click();
  await page.getByTestId('order-id').waitFor();
  // The page is right: the order went through. The backend then told the kitchen, through the relay.
  await sayInPage(page, 'I should see your order is on its way');
  await sayInPage(page, 'a Slack message should be posted to the kitchen channel');
  await sayInPage(page, 'the Slack message should say Masala Chai');
  await sayInPage(page, 'it should not call Stripe');
  const a = await stopAndAnalyze(expectApp, session.id);
  expect(a.surface).toBe('both');
  const verdicts = a.items.map((it) => it.checks.map((c) => c.status).join(','));
  expect(verdicts).toEqual(['match', 'mismatch', 'match', 'match']);
  expect(a.items[1].checks[0].verdict.seen).toMatch(/to "#kitchen-orders" was not delivered: Slack answered ok is false: channel_not_found/);
  expect(a.items[1].checks[0].suspects[0]).toMatchObject({ file: 'notify.js', line: 6 });
  // The steps are the page's; the backend's call is evidence, not a step.
  expect(a.steps.some((s) => /Click "Place order"/.test(s.text))).toBe(true);
  expect(a.steps.some((s) => s.type === 'request')).toBe(false);
  expect(a.wire.exchanges.map((x) => `${x.dir} ${x.peer} ${x.noun}`)).toEqual(['out Slack message']);

  // The report shows what the backend did; the browser test does not pretend to check it.
  await page.goto(`${expectApp.url}/#/s/${session.id}`);
  await expect(page.getByRole('heading', { name: 'What the backend did' })).toBeVisible();
  await expect(page.locator('.xchs .call')).toContainText('#kitchen-orders');
  const spec = await expectApp.api(`/api/sessions/${session.id}/test.spec.ts`);
  expect(spec).toContain("await page.getByTestId('place-order').click();");
  expect(spec).toContain('(not asserted: this is about what the backend did, which a browser test cannot see; re-run the recording in EXPECT to check it)');
  expect(spec).not.toMatch(/toast|snackbar/);
});
