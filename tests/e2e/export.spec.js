// The exported Playwright test is only worth anything if it really runs: it must fail on the
// build that has the bugs and pass on the build where they are fixed.

import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { test, expect, startExpect, recordShop, say, stopAndAnalyze } from './fixtures.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

function runExported(dir, baseUrl) {
  const cli = path.join(ROOT, 'node_modules', '@playwright', 'test', 'cli.js');
  // A clean environment: this run must not inherit the outer test runner's settings.
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(?:PW_|PWTEST_|PLAYWRIGHT_|TEST_WORKER_INDEX|TEST_PARALLEL_INDEX)/.test(k)));
  // Asynchronous on purpose: the EXPECT server under test lives in this process and must keep serving.
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [cli, 'test', '--config', path.join(dir, 'playwright.config.mjs'), '--reporter=line'], {
      cwd: dir, env: { ...env, EXPECT_BASE_URL: baseUrl, CI: '1', FORCE_COLOR: '0' }
    });
    let out = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { out += d; });
    const timer = setTimeout(() => child.kill('SIGKILL'), 120_000);
    child.on('close', (status) => { clearTimeout(timer); resolve({ status, out }); });
  });
}

test('the exported test fails on the buggy build and passes on the fixed build', async ({ page, expectApp }) => {
  // Record the hero flow by hand (real clicks), saying what is expected at each step.
  const session = await recordShop(page, expectApp);
  await page.getByTestId('add-masala-chai').click();
  await page.getByTestId('add-masala-chai').click();
  await say(page, 'I expect the cart count to be two.');
  await page.getByTestId('cart-button').click();
  await say(page, 'The total should be 300 rupees.');
  await page.getByTestId('coupon').fill('CHAI10');
  await page.getByTestId('apply-coupon').click();
  await say(page, 'Now the total should be 270 rupees.');
  await page.getByTestId('go-checkout').click();
  await say(page, 'The place order button should be disabled.');
  await page.locator('#name').fill('Asha Rao');
  await page.locator('#email').fill('asha@example.com');
  await page.locator('#address').fill('12 Lake View Road');
  await page.locator('#pincode').fill('110001');
  await page.getByTestId('place-order').click();
  await say(page, 'I expect an error, not success.');
  await say(page, 'there should be no console errors');
  // The server is right to refuse this order (the PIN code is outside the delivery area); the bug is in what the page does with that answer.
  await say(page, 'the orders request should return 422');
  const analysis = await stopAndAnalyze(expectApp, session.id);
  expect(analysis.summary).toMatchObject({ mismatch: 6, match: 2 });

  const spec = await expectApp.api(`/api/sessions/${session.id}/test.spec.ts`);
  // Inside the repository so '@playwright/test' resolves, but outside the folders the outer run manages.
  const dir = path.join(ROOT, '.expect-exported', session.id);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'repro.spec.ts'), spec);
  fs.writeFileSync(path.join(dir, 'playwright.config.mjs'), `export default { testDir: '.', respectGitIgnore: false, outputDir: './out', timeout: 90000, workers: 1, use: { channel: '${process.env.PW_CHANNEL || 'chrome'}', headless: true } };\n`);

  // Against the build it was recorded on: every spoken mismatch is a failed assertion.
  const buggy = await runExported(dir, expectApp.url);
  const out = buggy.out;
  expect(buggy.status, out).toBe(1);
  for (const said of ['I expect the cart count to be two.', 'Now the total should be 270 rupees.', 'The place order button should be disabled.', 'I expect an error, not success.', 'there should be no console errors']) {
    expect(out).toContain(`Error: Said: "${said}"`);
  }
  // The two expectations that were right do not show up as failures.
  expect(out).not.toContain('Error: Said: "The total should be 300 rupees."');
  expect(out).not.toContain('Error: Said: "the orders request should return 422"');
  expect(out).toMatch(/1 failed/);

  // Against a build with the fixes: the same test passes.
  const fixed = await startExpect({ SHOP_BUILD: 'fixed' });
  try {
    const ok = await runExported(dir, fixed.url);
    expect(ok.status, ok.out).toBe(0);
    expect(ok.out).toMatch(/1 passed/);
  } finally {
    await fixed.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
