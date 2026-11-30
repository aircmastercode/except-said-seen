// Another way in: the one-line snippet, on an app EXPECT neither serves nor proxies.

import http from 'node:http';
import { test, expect, say, stopAndAnalyze, checksOf } from './fixtures.js';

function listen(handler) {
  return new Promise((resolve) => {
    const server = http.createServer(handler);
    const sockets = new Set();
    server.on('connection', (s) => { sockets.add(s); s.once('close', () => sockets.delete(s)); });
    server.listen(0, '127.0.0.1', () => resolve({
      url: `http://127.0.0.1:${server.address().port}`,
      close: () => new Promise((r) => { for (const s of sockets) s.destroy(); server.close(() => r()); })
    }));
  });
}

test('one script tag is enough: an app on another origin, not proxied, is recorded', async ({ page, expectApp }) => {
  const other = await listen((req, res) => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(`<!doctype html><html><head>
      <script src="${expectApp.url}/__expect__/recorder.js"></script>
      <title>Someone else's app</title></head><body>
      <button data-testid="save">Save</button>
      <p data-testid="status">Not saved</p>
      <script>
        document.querySelector('[data-testid="save"]').onclick = () => {
          fetch('/api/save', { method: 'POST' }).then(() => { document.querySelector('[data-testid="status"]').textContent = 'Saved at noon'; });
        };
      </script></body></html>`);
  });
  try {
    const session = await expectApp.api('/api/sessions', { method: 'POST', body: { mode: 'snippet', t: Date.now() } });
    await page.goto(other.url);
    await page.waitForFunction(() => window.__EXPECT__ && window.__EXPECT__.recording, null, { timeout: 10_000 });
    await expect(page.locator('expect-hud .pill')).toBeVisible();

    await page.getByTestId('save').click();
    await say(page, 'the status should say saved at noon');
    await say(page, 'the status should say saved at midnight');
    await say(page, 'the save request should succeed');

    const analysis = await stopAndAnalyze(expectApp, session.id);
    expect(analysis.steps.map((s) => s.text)).toEqual([`Open ${other.url}/`, 'Click "Save" button']);
    expect(checksOf(analysis).map((c) => c.status)).toEqual(['match', 'mismatch', 'match']);
    expect(checksOf(analysis)[1].verdict.seen).toBe('"Status" says "Saved at noon"');

    // The page notices the stop by itself and puts the HUD away.
    await expect(page.locator('expect-hud .pill')).toBeHidden({ timeout: 6000 });
  } finally {
    await other.close();
  }
});
