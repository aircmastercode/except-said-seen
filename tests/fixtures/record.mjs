// Records the fixture apps and the demo shop with the real recorder in a real browser, and
// saves each recording with its named checkpoints to tests/fixtures/recordings/.
//
//   node tests/fixtures/record.mjs            (needs Chrome; takes about three minutes)
//
// The corpus tests replay thousands of spoken sentences against these recordings without a
// browser. A checkpoint ("mark") is a moment in a recording that sentences are said at; it
// remembers what the mouse was over, so "this should be ..." can be tested too.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';
import { startExpect } from '../e2e/fixtures.js';
import { startFixtureSite } from './site/server.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const MARK = '@@';

/** The flows. Each gets (page, mark) and drives one app the way a tester would. */
export const FLOWS = {
  admin: {
    path: '/admin.html',
    async run(page, mark) {
      await mark('loaded');
      await mark('point-revenue', { hover: '[data-testid="revenue"]' });
      await mark('point-export', { hover: '#export' });
      await mark('point-status-chitra', { hover: 'tbody tr:nth-child(3) .status' });
      await mark('point-next', { hover: '#next' });
      await page.click('#next');
      await mark('page2');
      await page.click('#prev');
      await mark('page1-again');
      await page.fill('#search', 'sha');
      await mark('search-sha');
      await page.fill('#search', 'zzz');
      await mark('search-none');
      await page.fill('#search', '');
      await page.selectOption('#role-filter', 'Admin');
      await mark('role-admin');
      await page.selectOption('#role-filter', '');
      await page.click('#tab-suspended');
      await mark('tab-suspended');
      await page.click('#tab-all');
      await page.click('#sort-name');
      await mark('sorted-desc');
      await page.click('#sort-name');
      await page.click('[aria-label="Delete Bilal Khan"]');
      await mark('confirm-open');
      await page.click('#confirm-delete');
      await mark('deleted');
      await page.click('#show-inactive');
      await mark('switch-on');
      await page.click('#advanced summary');
      await mark('advanced-open');
      await page.click('#only-admins');
      await mark('only-admins-checked');
      await page.click('#user-menu');
      await mark('menu-open');
      await page.click('#user-menu');
      await page.click('#next');
      await page.click('[aria-label="Delete Hari Menon"]');
      await page.click('#confirm-delete');
      await mark('delete-failed');
    }
  },

  login: {
    path: '/login.html',
    async run(page, mark, { ready }) {
      await mark('loaded');
      await mark('point-submit', { hover: '#submit' });
      await page.fill('#email', 'not-an-email');
      await page.press('#email', 'Tab');
      await mark('bad-email');
      await page.fill('#email', 'asha@ledger.test');
      await page.fill('#password', 'wrong');
      await mark('filled');
      await page.click('#toggle-password');
      await mark('shown');
      await page.click('#toggle-password');
      await page.check('#remember');
      await mark('remembered');
      await page.click('#submit');
      await mark('rejected');
      await page.fill('#password', 'chai1234');
      await page.click('#submit');
      await page.waitForURL(/welcome/);
      await ready();
      await mark('welcome');
      await page.click('#logout');
      await page.waitForURL(/login/);
      await ready();
      await mark('signed-out');
    }
  },

  tasks: {
    path: '/tasks.html',
    async run(page, mark) {
      await mark('loaded');
      await mark('point-first-task', { hover: '[data-test="task"]:nth-child(1) .title' });
      await mark('point-items-left', { hover: '[data-test="items-left"]' });
      await page.fill('[data-test="new-task"]', 'Water plants');
      await mark('typed');
      await page.click('[data-test="add-task"]');
      await mark('added');
      await page.selectOption('[data-test="sort"]', 'az');
      await mark('sorted-az');
      await page.selectOption('[data-test="sort"]', 'added');
      await page.click('[data-test="add-task"]');
      await mark('empty-error');
      await page.check('[aria-label="Mark Call plumber as done"]');
      await mark('checked');
      await page.click('[data-test="filter-active"]');
      await mark('active-filter');
      await page.click('[data-test="filter-completed"]');
      await mark('completed-filter');
      await page.click('[data-test="clear-completed"]');
      await mark('cleared');
      await page.click('[data-test="filter-all"]');
      await mark('all-again');
      await page.click('[aria-label="Delete Write report"]');
      await mark('deleted');
    }
  },

  settings: {
    path: '/settings.html',
    async run(page, mark) {
      await mark('loaded');
      await mark('point-price', { hover: '#plan-price' });
      await mark('point-save', { hover: '#save' });
      await page.selectOption('#language', 'Hindi');
      await mark('dirty');
      await page.check('input[name="theme"][value="dark"]');
      await mark('dark');
      await page.check('#notify-sms');
      await mark('sms-on');
      await page.focus('#volume');
      await page.keyboard.press('ArrowRight');
      await page.keyboard.press('ArrowRight');
      await mark('volume-80');
      await page.fill('#display-name', '');
      await page.click('#save');
      await mark('save-failed');
      await page.fill('#display-name', 'Asha R');
      await page.click('#save');
      await mark('saved');
      await page.click('#delete-account');
      await mark('delete-dialog');
      await page.fill('#confirm-text', 'DELETE');
      await mark('delete-armed');
      await page.click('#cancel-delete');
      await mark('dialog-closed');
    }
  },

  shop: {
    demo: true,
    path: '/shop/?fresh=1',
    async run(page, mark) {
      const t = (id) => page.getByTestId(id);
      await t('add-masala-chai').waitFor();
      await mark('loaded');
      await mark('point-badge', { hover: '[data-testid="cart-count"]' });
      await t('add-masala-chai').click();
      await t('add-masala-chai').click();
      await mark('two-chai');
      await t('add-samosa').click();
      await mark('three-items');
      await t('cart-button').click();
      await mark('cart');
      await t('coupon').fill('CHAI10');
      await t('apply-coupon').click();
      await mark('coupon');
      await t('go-checkout').click();
      await mark('checkout');
      await page.locator('#name').fill('Asha Rao');
      await page.locator('#email').fill('asha@example.com');
      await page.locator('#address').fill('12 Lake View Road');
      await page.locator('#pincode').fill('110001');
      await t('place-order').click();
      await mark('order-rejected');
    }
  }
};

/**
 * Record every flow (or the named ones) and return { name: recording }.
 * @param {{ only?: string[], channel?: string, log?: (line: string) => void }} opts
 */
export async function recordAll({ only, channel = process.env.PW_CHANNEL || 'chrome', log = () => {} } = {}) {
  const expectApp = await startExpect();
  const site = await startFixtureSite();
  const browser = await chromium.launch({ channel, headless: true });
  const out = {};
  try {
    for (const [name, flow] of Object.entries(FLOWS)) {
      if (only && !only.includes(name)) continue;
      const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
      const session = await expectApp.api('/api/sessions', {
        method: 'POST',
        body: flow.demo ? { mode: 'demo', t: Date.now() } : { mode: 'proxy', url: site.url + flow.path, t: Date.now() }
      });
      const base = flow.demo ? expectApp.url : `http://app.localhost:${expectApp.config.port}`;
      const ready = () => page.waitForFunction(() => window.__EXPECT__ && window.__EXPECT__.recording, null, { timeout: 15_000 });
      const mark = async (label, { hover } = {}) => {
        if (hover) await page.locator(hover).first().hover();
        await page.waitForTimeout(550);                       // the page settles after the last action
        await page.evaluate((text) => { window.__EXPECT__.say(text); }, MARK + label);
        await page.waitForTimeout(1500);                      // room for the grace period before the next action
      };
      await page.goto(base + flow.path);
      await ready();
      await flow.run(page, mark, { ready });
      await expectApp.api(`/api/sessions/${session.id}/stop`, { method: 'POST', body: { t: Date.now() } });
      const raw = await expectApp.api(`/api/sessions/${session.id}/session.json`);
      await page.close();

      const marks = {};
      for (const u of raw.utterances) {
        if (!String(u.text).startsWith(MARK)) continue;
        marks[u.text.slice(MARK.length)] = { t: u.t1, pointerEid: u.pointerEid, pointer: u.pointer };
      }
      out[name] = { app: name, target: raw.target, startedAt: raw.startedAt, stoppedAt: raw.stoppedAt, events: raw.events, marks };
      log(`${name}: ${raw.events.length} events, ${Object.keys(marks).length} marks`);
    }
  } finally {
    await browser.close();
    await site.close();
    await expectApp.stop();
  }
  return out;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const only = process.argv.slice(2).filter((a) => !a.startsWith('-'));
  const dir = path.join(HERE, 'recordings');
  fs.mkdirSync(dir, { recursive: true });
  const recordings = await recordAll({ only: only.length ? only : undefined, log: (l) => console.log(l) });
  for (const [name, rec] of Object.entries(recordings)) {
    const file = path.join(dir, `${name}.json`);
    fs.writeFileSync(file, JSON.stringify(rec));
    console.log(`saved ${path.relative(process.cwd(), file)} (${(fs.statSync(file).size / 1024).toFixed(0)} KB)`);
  }
}
