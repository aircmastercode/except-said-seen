// End-to-end tests drive the real studio and the real recorder in a browser.
// They use the Chrome already installed on the machine (set PW_CHANNEL=chromium to use
// Playwright's bundled browser instead, after `npx playwright install chromium`).

import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: 'tests/e2e',
  timeout: 150_000,
  expect: { timeout: 12_000 },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [['list']],
  outputDir: 'test-results',
  use: {
    channel: process.env.PW_CHANNEL || 'chrome',
    headless: true,
    viewport: { width: 1440, height: 900 },
    permissions: ['clipboard-read', 'clipboard-write'],
    trace: 'retain-on-failure'
  }
});
