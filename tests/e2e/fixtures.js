// Shared setup: one EXPECT instance per worker, on ports the OS picks, with its own data folder.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test as base, expect } from '@playwright/test';
import { loadConfig } from '../../server/config.js';
import { createExpect } from '../../server/app.js';

export async function startExpect(env = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'expect-e2e-'));
  const config = loadConfig({ PORT: '0', PROXY_PORT: '0', SHOP_PORT: '0', DATA_DIR: dataDir, EXPECT_QUIET: '1', ...env });
  config.enableProxy = true;
  config.enableShop = true;
  const app = await createExpect(config).start();
  const url = `http://localhost:${config.port}`;
  const api = async (p, init) => {
    const res = await fetch(url + p, init && init.body && typeof init.body !== 'string' ? { ...init, body: JSON.stringify(init.body) } : init);
    const type = res.headers.get('content-type') || '';
    return type.includes('json') ? res.json() : res.text();
  };
  return {
    app, config, url, api,
    async stop() {
      await app.stop();
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  };
}

export const test = base.extend({
  expectApp: [async ({}, use) => {
    const instance = await startExpect();
    await use(instance);
    await instance.stop();
  }, { scope: 'worker' }]
});

export { expect };

/** Start a recording on the demo shop and open the shop itself (top-level, recorder injected). */
export async function recordShop(page, expectApp) {
  const session = await expectApp.api('/api/sessions', { method: 'POST', body: { mode: 'demo', t: Date.now() } });
  await page.goto(`${expectApp.url}/shop/?fresh=1`);
  await page.waitForFunction(() => window.__EXPECT__ && window.__EXPECT__.recording, null, { timeout: 10_000 });
  await page.getByTestId('add-masala-chai').waitFor();
  return session;
}

/** Say something through the recorder and wait until it has been judged. */
export async function say(page, text) {
  await page.evaluate((t) => window.__EXPECT__.say(t), text);
  await page.waitForTimeout(1700);
}

export async function stopAndAnalyze(expectApp, id) {
  const view = await expectApp.api(`/api/sessions/${id}/stop`, { method: 'POST', body: { t: Date.now() } });
  return view.analysis;
}

export const checksOf = (analysis) => analysis.items.flatMap((it) => it.checks.map((c) => ({ said: it.utterance.text, source: it.utterance.source, ...c })));
