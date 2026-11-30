// Push-to-talk through the Wispr Flow API. A stand-in for the API and Chrome's fake microphone
// prove the plumbing end to end; no real key is needed.

import http from 'node:http';
import { test, expect, startExpect, recordShop, stopAndAnalyze, checksOf } from './fixtures.js';

// The fake microphone is a browser launch flag, so this file gets its own browser.
test.use({
  launchOptions: { args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] },
  permissions: ['microphone', 'clipboard-read', 'clipboard-write']
});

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

test('held-key audio is transcribed by the API, with the app\'s vocabulary and screen text as context', async ({ page }) => {
  const calls = [];
  const wispr = await listen((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      calls.push({ auth: req.headers.authorization, path: req.url, body: JSON.parse(body) });
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ id: 't1', text: 'I expect the cart count to be two.', detected_language: 'en', total_time: 300 }));
    });
  });
  const instance = await startExpect({ WISPR_API_KEY: 'test-key', WISPR_API_URL: `${wispr.url}/api/v1/dash/api` });
  try {
    expect((await instance.api('/api/status')).voice.wisprApi.status).toBe('ready');
    const session = await recordShop(page, instance);
    await page.getByTestId('add-masala-chai').click();
    await page.getByTestId('add-masala-chai').click();

    // Hold Option/Alt, "speak" (the fake microphone supplies a tone), release.
    await page.keyboard.down('Alt');
    await expect(page.locator('expect-hud .hud')).toHaveAttribute('data-state', 'listening');
    await page.waitForTimeout(1400);
    await page.keyboard.up('Alt');

    await expect(page.locator('expect-hud .verdict')).toHaveAttribute('data-status', 'mismatch', { timeout: 15_000 });
    await expect(page.locator('expect-hud .verdict .seen')).toContainText('"Cart count" badge shows 1');

    // What was sent to the API.
    expect(calls).toHaveLength(1);
    const { auth, path, body } = calls[0];
    expect(auth).toBe('Bearer test-key');
    expect(path).toBe('/api/v1/dash/api');
    const wav = Buffer.from(body.audio, 'base64');
    expect(wav.toString('ascii', 0, 4)).toBe('RIFF');
    expect(wav.toString('ascii', 8, 12)).toBe('WAVE');
    expect(wav.readUInt16LE(20)).toBe(1);        // PCM
    expect(wav.readUInt16LE(22)).toBe(1);        // mono
    expect(wav.readUInt32LE(24)).toBe(16000);    // 16 kHz
    expect(wav.readUInt16LE(34)).toBe(16);       // 16-bit
    const seconds = wav.readUInt32LE(40) / 2 / 16000;
    expect(seconds).toBeGreaterThan(0.6);
    expect(seconds).toBeLessThan(4);
    expect(wav.length).toBe(44 + wav.readUInt32LE(40));
    expect(body.context.app).toEqual({ name: 'EXPECT', type: 'other' });
    expect(body.context.dictionary_context).toEqual(expect.arrayContaining(['cart', 'checkout', 'coupon']));
    expect(body.context.content_text).toContain('Masala Chai');

    const [check] = checksOf(await stopAndAnalyze(instance, session.id));
    expect(check).toMatchObject({ said: 'I expect the cart count to be two.', source: 'wispr-api', status: 'mismatch' });
  } finally {
    await instance.stop();
    await wispr.close();
  }
});
