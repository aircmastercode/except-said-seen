// The start screen: what EXPECT is, one click to see it work, and the ways to point it at an app.

import { h, clear, icon, ago } from './dom.js';
import { api } from './api.js';

export function mountStart(root, ctx) {
  const status = ctx.status;
  let disposed = false;
  const error = h('p', { class: 'form-error', hidden: true });
  const fail = (err) => { error.textContent = err.message || String(err); error.hidden = false; };
  const busy = (btn, on) => { btn.disabled = on; btn.classList.toggle('busy', on); };

  // ---- actions --------------------------------------------------------------
  const demoBtn = h('button', { class: 'btn primary big', type: 'button', 'data-testid': 'run-demo' }, icon('play', 16), ' Run the guided demo');
  demoBtn.addEventListener('click', async () => {
    busy(demoBtn, true);
    try {
      const script = await api.demoScript();
      // The shop remembers "Deploy the fix" in a cookie. The demo is about the released build.
      await api.shopBuild('buggy').catch(() => {});
      const s = await api.create({ mode: 'demo', name: script.name, start: `/shop/${script.start || ''}` });
      ctx.queueRun(s.id, { script });
      location.hash = `#/s/${s.id}`;
    } catch (err) { fail(err); busy(demoBtn, false); }
  });

  const recordBtn = h('button', { class: 'btn big', type: 'button', 'data-testid': 'record-demo' }, icon('record', 14), ' Record it yourself');
  recordBtn.addEventListener('click', async () => {
    busy(recordBtn, true);
    try {
      await api.shopBuild('buggy').catch(() => {});
      const s = await api.create({ mode: 'demo' });
      location.hash = `#/s/${s.id}`;
    } catch (err) { fail(err); busy(recordBtn, false); }
  });

  // The same demo for a backend: the shop's orders API, with the kitchen's chat channel behind it.
  const backendBtn = h('button', { class: 'btn big', type: 'button', 'data-testid': 'run-backend-demo' }, icon('server', 16), ' Run the backend demo');
  backendBtn.addEventListener('click', async () => {
    busy(backendBtn, true);
    try {
      const script = await api.demoScript('service');
      await api.shopBuild('buggy').catch(() => {});
      const s = await api.create({ mode: 'service', demo: true, name: script.name });
      ctx.queueRun(s.id, { script });
      location.hash = `#/s/${s.id}`;
    } catch (err) { fail(err); busy(backendBtn, false); }
  });

  const serviceInput = h('input', { class: 'field', type: 'url', placeholder: 'http://localhost:8080', 'aria-label': 'URL of your service', 'data-testid': 'service-url', value: localStorage.getItem('expect.service') || '' });
  const serviceBtn = h('button', { class: 'btn', type: 'submit', 'data-testid': 'record-service' }, icon('record', 14), ' Record');
  const serviceForm = h('form', { class: 'inline-form', onsubmit: async (e) => {
    e.preventDefault();
    error.hidden = true;
    busy(serviceBtn, true);
    try {
      const s = await api.create({ mode: 'service', url: serviceInput.value });
      localStorage.setItem('expect.service', serviceInput.value.trim());
      location.hash = `#/s/${s.id}`;
    } catch (err) { fail(err); busy(serviceBtn, false); }
  } }, serviceInput, serviceBtn);
  const serviceDemoLink = h('button', { class: 'link', type: 'button' }, 'or try it on the built-in orders API');
  serviceDemoLink.addEventListener('click', async () => {
    try { await api.shopBuild('buggy').catch(() => {}); const s = await api.create({ mode: 'service', demo: true }); location.hash = `#/s/${s.id}`; } catch (err) { fail(err); }
  });

  const urlInput = h('input', { class: 'field', type: 'url', placeholder: 'http://localhost:5173', 'aria-label': 'URL of your app', 'data-testid': 'target-url', value: localStorage.getItem('expect.target') || '' });
  const urlBtn = h('button', { class: 'btn', type: 'submit', 'data-testid': 'record-url' }, icon('record', 14), ' Record');
  const urlForm = h('form', { class: 'inline-form', onsubmit: async (e) => {
    e.preventDefault();
    error.hidden = true;
    busy(urlBtn, true);
    try {
      const s = await api.create({ mode: 'proxy', url: urlInput.value });
      localStorage.setItem('expect.target', urlInput.value.trim());
      location.hash = `#/s/${s.id}`;
    } catch (err) { fail(err); busy(urlBtn, false); }
  } }, urlInput, urlBtn);

  const snippetLink = h('button', { class: 'link', type: 'button' }, 'or add one script tag to your app instead');
  snippetLink.addEventListener('click', async () => {
    try { const s = await api.create({ mode: 'snippet' }); location.hash = `#/s/${s.id}`; } catch (err) { fail(err); }
  });

  // ---- X-ray ----------------------------------------------------------------
  const xrayOut = h('div', { class: 'xray-out' });
  const renderMap = (map, removable) => {
    if (!map) return null;
    const s = map.stats;
    return h('div', { class: 'xray-card' },
      h('div', { class: 'xray-name' }, icon('scan', 15), h('b', {}, map.name), map.stack && map.stack.length ? h('span', { class: 'dim' }, ` · ${map.stack.join(', ')}`) : null,
        removable ? h('button', { class: 'link', type: 'button', onclick: async () => { await api.unscan(); ctx.status = await api.status(); drawXray(); } }, 'remove') : null),
      h('div', { class: 'xray-stats' },
        [[s.files, 'files'], [s.elements, 'elements'], [s.testids, 'test ids'], [s.routes, 'routes'], [s.requests, 'requests'], [s.functions, 'functions'], [s.stateChanges, 'state changes'],
          [s.handlers, s.handlers === 1 ? 'bot handler' : 'bot handlers'], [s.integrations, s.integrations === 1 ? 'service called' : 'services called'], [s.env, s.env === 1 ? 'setting read' : 'settings read']]
          .filter(([n]) => n !== undefined && (n || n === s.files)).map(([n, label]) => h('span', {}, h('b', {}, String(n)), ` ${label}`))),
      map.integrations && map.integrations.length ? h('div', { class: 'vocab' }, h('span', { class: 'dim' }, 'Talks to: '),
        map.integrations.slice(0, 6).map((t) => h('span', { class: 'word', title: `${t.where[0].file}:${t.where[0].line}` }, `${t.service} · ${t.noun}`))) : null,
      map.vocabulary && map.vocabulary.length ? h('div', { class: 'vocab' }, h('span', { class: 'dim' }, 'Words this app uses: '), map.vocabulary.slice(0, 22).map((w) => h('span', { class: 'word' }, w))) : null);
  };
  async function drawXray() {
    const [demo, user] = await Promise.all([api.xray('demo').catch(() => null), api.xray('user').catch(() => null)]);
    if (disposed) return;
    clear(xrayOut, user && user.map ? renderMap(user.map, true) : null, demo && demo.map ? renderMap(demo.map, false) : null);
  }
  const xrayInput = h('input', { class: 'field', placeholder: 'https://github.com/owner/repo  or  /path/in/container', 'aria-label': 'Repository to X-ray', 'data-testid': 'xray-source' });
  const xrayBtn = h('button', { class: 'btn', type: 'submit', 'data-testid': 'xray-scan' }, icon('scan', 15), ' X-ray');
  const xrayErr = h('p', { class: 'form-error', hidden: true });
  const xrayForm = h('form', { class: 'inline-form', onsubmit: async (e) => {
    e.preventDefault();
    xrayErr.hidden = true;
    busy(xrayBtn, true);
    try { await api.scan(xrayInput.value); ctx.status = await api.status(); xrayInput.value = ''; await drawXray(); } catch (err) { xrayErr.textContent = err.message; xrayErr.hidden = false; }
    busy(xrayBtn, false);
  } }, xrayInput, xrayBtn);

  // ---- voice and keys --------------------------------------------------------
  const line = (name, state, note, ok) => h('li', {},
    h('span', { class: `dot ${ok ? 'ok' : 'off'}` }),
    h('div', {}, h('b', {}, name), h('span', { class: `state ${ok ? 'ok' : 'off'}` }, state), h('div', { class: 'dim small' }, note)));
  const voice = h('ul', { class: 'status-list' },
    line('Wispr Flow', 'ready, no key', 'The voice input. While recording, tap Ctrl in the app under test, then hold Flow\'s key (Fn) and say what you expect. EXPECT takes the text Flow types and checks it.', true),
    line('Wispr Flow API', status.voice.wisprApi.status, status.voice.wisprApi.status === 'ready' ? 'Hold Option in the app under test and talk: the audio is transcribed by the Wispr Flow API with this app\'s vocabulary as context.' : 'Optional. Set WISPR_API_KEY to also talk by holding Option, transcribed by the Wispr Flow API with your app\'s vocabulary as context.', status.voice.wisprApi.status === 'ready'),
    line('Typing', 'always works', 'To correct a sentence, or when Wispr Flow is not installed.', true),
    line('LLM assist', status.llm.status, status.llm.status === 'ready' ? `Rephrases sentences the parser cannot read (${status.llm.model}). It never decides a verdict.` : 'Optional. EXPECT parses and judges without any model. Set LLM_API_KEY to rephrase unusual sentences.', status.llm.status === 'ready'));

  // ---- recent recordings ------------------------------------------------------
  const recent = h('div', { class: 'recent' });
  async function drawRecent() {
    let list = [];
    try { list = await api.sessions(); } catch { list = []; }
    if (disposed) return;
    if (!list.length) { clear(recent, h('p', { class: 'dim' }, 'No recordings yet. The guided demo makes the first one.')); return; }
    clear(recent, h('ul', { class: 'recent-list' }, list.slice(0, 12).map((s) => h('li', {},
      h('a', { href: `#/s/${s.id}` },
        h('span', { class: 'recent-title' }, s.recording ? 'Recording in progress…' : s.title),
        h('span', { class: 'recent-meta' },
          s.summary.mismatch ? h('span', { class: 'pill mismatch' }, h('b', {}, String(s.summary.mismatch)), ' ≠') : null,
          s.summary.match ? h('span', { class: 'pill match' }, h('b', {}, String(s.summary.match)), ' =') : null,
          h('span', { class: 'dim' }, `${s.target && s.target.label ? `${s.target.label} · ` : ''}${ago(s.startedAt)}`))),
      h('button', { class: 'icon-btn tiny', type: 'button', title: 'Delete this recording', onclick: async () => { await api.remove(s.id).catch(() => {}); drawRecent(); } }, icon('trash', 13))))));
  }

  // A serverless host cannot keep a recording between requests: say so rather than let it hang.
  const serverless = Boolean(status.host && status.host.serverless);
  if (serverless) {
    for (const b of [demoBtn, recordBtn, urlBtn, backendBtn, serviceBtn]) { b.disabled = true; b.title = 'Recording needs EXPECT running with Docker'; }
  }
  const hostNote = serverless
    ? h('p', { class: 'host-note', 'data-testid': 'host-note' }, h('b', {}, 'This is a preview of the main screen. '), 'It is running on a serverless host, which cannot keep a recording between requests, so recording is switched off here. To use EXPECT, run it on your machine: ', h('code', {}, 'docker compose up --build'), ', then open http://localhost:3000.')
    : null;

  // ---- page ---------------------------------------------------------------------
  const hosted = Boolean(status.host && status.host.hosted);
  const proxyNote = hosted
    ? 'This hosted copy records its built-in shop. To record your own app, run EXPECT on your machine (docker compose up --build): it then serves your app through itself with the recorder added.'
    : `Your app is served through EXPECT at app.localhost:${location.port || '80'} with the recorder added. Nothing in your app changes.`;

  clear(root, h('main', { class: 'start' },
    h('header', { class: 'start-top' },
      h('div', { class: 'brand' }, h('span', { class: 'brand-mark' }), h('span', { class: 'brand-name' }, 'EXPECT')),
      h('span', { class: 'version' }, `v${status.version}`)),

    h('section', { class: 'hero' },
      h('h1', {}, h('span', { class: 'said' }, 'Said'), ' ', h('span', { class: 'neq' }, '≠'), ' ', h('span', { class: 'seen' }, 'Seen')),
      h('p', { class: 'lead' }, 'Speak what you expect while you reproduce a bug. EXPECT lines up what you said with what the app actually did, and hands you the bug report and the failing test.'),
      hostNote,
      h('div', { class: 'hero-actions' }, demoBtn, backendBtn, recordBtn),
      h('p', { class: 'dim small' }, 'The guided demo reproduces a checkout bug in the built-in shop, speaks five expectations and builds the report. The backend demo does the same with no page at all: it sends two requests to the shop\'s orders API and finds what the response does not show. Under a minute each, no microphone needed.'),
      error),

    h('section', { class: 'trio' },
      h('article', { class: 'said' }, h('h3', {}, icon('mic', 16), ' Said'), h('p', {}, 'What you expected, in your own words, while your hands are busy reproducing. "The cart count should be two." "I expect an error, not success."')),
      h('article', { class: 'seen' }, h('h3', {}, icon('click', 16), ' Seen'), h('p', {}, 'What the app did: every action, what appeared on screen and when, each request and its status, each console error. For a backend: each response, each call it made to another service, each line it logged.')),
      h('article', { class: 'coded' }, h('h3', {}, icon('code', 16), ' Coded'), h('p', {}, 'Where the source disagrees with both. An X-ray of the repo points each mismatch at the lines that set that value or showed that message.'))),

    h('section', { class: 'grid' },
      h('div', { class: 'box' },
        h('h2', {}, 'Test your own app'),
        h('p', { class: 'dim' }, proxyNote),
        status.proxy.enabled && !hosted ? urlForm : null,
        hosted ? null : snippetLink,
        h('h2', { class: 'spaced' }, 'Test a backend, an API or a bot'),
        h('p', { class: 'dim' }, hosted
          ? 'This hosted copy records its built-in orders API. To record your own service, run EXPECT on your machine (docker compose up --build).'
          : 'No page needed. EXPECT stands in front of your service: send your requests through it and say what should come back. Point the service\'s outbound URLs at EXPECT\'s relay and it also sees what your code tells Slack, Stripe or any other service.'),
        hosted ? null : serviceForm,
        serviceDemoLink,
        h('h2', { class: 'spaced' }, 'X-ray a repository'),
        h('p', { class: 'dim' }, 'Optional. Scan the source so mismatches come with suspect code, and so mis-heard words snap to the names your app really uses.'),
        xrayForm,
        xrayErr,
        xrayOut),
      h('div', { class: 'box' },
        h('h2', {}, 'Voice and keys'),
        voice)),

    h('section', { class: 'box wide' },
      h('h2', {}, 'Recordings'),
      recent),

    h('footer', { class: 'start-foot' }, 'Everything runs on this machine. Recordings stay in the EXPECT server; nothing is sent anywhere unless you set a key above.')));

  drawXray();
  drawRecent();
  return () => { disposed = true; };
}
