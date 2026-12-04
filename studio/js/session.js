// One recording: the app under test on the left, what was said and seen on the right.
// While recording the right side is a live timeline; once stopped it is the report.

import { h, clear, icon, STATUS, clock } from './dom.js';
import { api, openStream, MOUNT } from './api.js';
import { Driver, scriptFromAnalysis } from './driver.js';
import { renderReport, SOURCE_LABEL, reqName } from './report.js';
import { mountWireStage } from './wire-stage.js';
import { parseUtterance } from '../../engine/parse.js';

const STEP_ICON = { open: 'open', goto: 'open', reload: 'reload', back: 'back', click: 'click', dblclick: 'click', fill: 'type', key: 'key', select: 'select', check: 'check', uncheck: 'x', upload: 'download', request: 'send', service: 'server', said: 'mic' };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function mountSession(root, id, ctx) {
  let view = null;
  let tab = 'timeline';
  let disposed = false;
  let frame = null;
  let driver = null;
  let wire = null;              // the stage of a recorded service (no page, so no frame and no driver)
  let run = null;               // { i, total, label, error }
  let baseline = null;
  let closeStream = null;
  let timer = null;
  let stopping = false;
  let exportTab = 'md';
  const exportCache = new Map();

  // ---- skeleton -------------------------------------------------------------
  const title = h('div', { class: 'session-title' });
  const controls = h('div', { class: 'controls' });
  const urlText = h('span', { class: 'url-text' });
  const stage = h('section', { class: 'stage' });
  const tabs = h('div', { class: 'tabs' });
  const body = h('div', { class: 'panel-body' });
  const composer = h('div', { class: 'composer' });
  const runBar = h('div', { class: 'run-bar', hidden: true });
  const el = h('div', { class: 'session', dataset: { mode: 'loading' } },
    h('header', { class: 'topbar' },
      h('a', { class: 'brand', href: '#/', title: 'Back to start', onclick: (e) => { if (onAppOrigin) { e.preventDefault(); location.href = home(); } } }, h('span', { class: 'brand-mark' }), h('span', { class: 'brand-name' }, 'EXPECT')),
      title,
      controls),
    runBar,
    h('div', { class: 'workspace' },
      stage,
      h('aside', { class: 'panel' }, tabs, body, composer)));
  clear(root, el);

  // An app recorded through the proxy gets an origin of its own: app.localhost on this port
  // (Chrome, Edge and Firefox resolve *.localhost to this machine), otherwise the proxy port.
  // The studio then moves to that origin too, so the app's frame is same-origin with it and
  // the app's cookies and logins work exactly as they do in a tab of their own.
  const onAppOrigin = MOUNT !== '';
  // Which of the two is reachable depends on the browser and on which ports are published, so
  // it is tried rather than assumed.
  const appOrigin = async () => {
    const local = /^(?:localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname);
    const candidates = [];
    if (local) candidates.push(`${location.protocol}//app.localhost${location.port ? `:${location.port}` : ''}`);
    if (ctx.status.proxy.port) candidates.push(`${location.protocol}//${location.hostname}:${ctx.status.proxy.port}`);
    for (const origin of candidates) {
      try {
        const res = await fetch(`${origin}/__expect__/state`, { cache: 'no-store', signal: AbortSignal.timeout(2500) });
        if (res.ok) return origin;
      } catch { /* not reachable from this browser; try the next one */ }
    }
    return null;
  };
  /** Where the studio's start screen lives. */
  const home = () => {
    if (!onAppOrigin) return '#/';
    const host = location.hostname.replace(/^app\./, '');
    return `${location.protocol}//${host}:${ctx.status.port}/#/`;
  };
  const frameSrc = (v) => {
    const t = v.target || {};
    if (t.mode === 'demo') return t.start || '/shop/?fresh=1';
    if (t.mode === 'proxy') return onAppOrigin ? (t.path || '/') : null;
    return null;
  };

  // ---- the app frame --------------------------------------------------------
  function buildStage() {
    if (view.target && view.target.mode === 'service') {
      wire = mountWireStage(stage, view, ctx);
      return;
    }
    const src = frameSrc(view);
    if (!src) {
      const origin = location.origin;
      const snippet = `<script src="${origin}/__expect__/recorder.js"></script>`;
      clear(stage, h('div', { class: 'snippet-help' },
        h('h2', {}, 'Record your own app with one line'),
        h('p', {}, 'Add this as the first script in your app\'s <head>, then open your app in another tab. While this recording is running, everything you do there shows up here.'),
        h('pre', {}, snippet),
        h('p', { class: 'dim' }, 'In your app: tap Ctrl, then dictate with Wispr Flow. From the console: __EXPECT__.say("...").')));
      return;
    }
    frame = h('iframe', { class: 'app-frame', src, title: 'App under test', allow: 'microphone; clipboard-read; clipboard-write' });
    urlText.textContent = src;
    clear(stage,
      h('div', { class: 'frame-bar' },
        h('button', { class: 'icon-btn', type: 'button', title: 'Reload the app', onclick: () => { try { frame.contentWindow.location.reload(); } catch { frame.src = frame.src; } } }, icon('reload', 15)),
        h('div', { class: 'url' }, urlText),
        h('a', { class: 'icon-btn', href: src, target: '_blank', rel: 'opener', title: 'Open the app in its own tab (recording continues there)' }, icon('external', 15))),
      h('div', { class: 'frame-wrap' }, frame));
    driver = new Driver(() => (frame ? frame.contentWindow : null), view.token);
    driver.on((m) => {
      if ((m.type === 'hello' || m.type === 'url') && m.url) {
        try { const u = new URL(m.url); urlText.textContent = u.pathname + u.search + u.hash; } catch { urlText.textContent = m.url; }
      }
    });
  }

  // ---- recording controls ---------------------------------------------------
  async function stop() {
    if (stopping || !view || !view.recording) return;
    stopping = true;
    renderControls();
    try {
      if (driver) await driver.flush();
      await api.stop(id);
      if (driver) driver.notifyState();
      tab = 'report';
    } catch (err) {
      alertBar(err.message);
    } finally {
      stopping = false;
    }
  }

  async function runScript(script, { restoreBuild = false } = {}) {
    run = { i: 0, total: script.steps.length, label: 'Starting…', error: null };
    renderRunBar();
    for (let i = 0; i < script.steps.length; i++) {
      if (disposed || !run || run.cancelled) break;
      const step = script.steps[i];
      run.i = i + 1;
      run.label = step.type === 'say' ? `Saying: "${step.text}"` : step.type === 'wait' ? 'Waiting for the app…' : (step.label || step.type);
      renderRunBar();
      const res = driver ? await driver.step(step) : await serviceStep(step);
      if (!res.ok) { run.error = `${run.label}: ${res.error || 'the step failed'}`; break; }
    }
    const failed = run && run.error;
    if (driver) driver.hideCursor();
    if (!disposed) await stop();
    if (restoreBuild) { try { await api.shopBuild('buggy'); } catch { /* the shop keeps the fixed build */ } }
    if (failed) alertBar(`The run stopped early. ${failed}`);
    run = null;
    renderRunBar();
  }

  /** One step of a script against a service: a request through the gateway, or a sentence. */
  async function serviceStep(step) {
    if (step.type === 'wait') { await sleep(step.ms || 400); return { ok: true }; }
    if (step.type === 'request') {
      if (wire) wire.fill(step);
      await sleep(500);
      const r = wire ? await wire.send(step) : { ok: false, error: 'the stage is not ready' };
      await sleep(900);                                   // the response, and what it set off, settle
      return r;
    }
    if (step.type === 'say') {
      // The words appear as they would when dictated, then go in like any others.
      const input = composer.querySelector('.say-input');
      if (input) {
        input.value = '';
        for (const ch of step.text) { if (disposed || (run && run.cancelled)) break; input.value += ch; input.dispatchEvent(new Event('input')); await sleep(16); }
        await sleep(350);
        input.value = '';
        input.dispatchEvent(new Event('input'));
      }
      try { await api.say(id, step.text, 'script'); } catch (err) { return { ok: false, error: err.message }; }
      await sleep(step.hold || 1500);
      return { ok: true };
    }
    return { ok: true };
  }

  async function rerun(fixed) {
    if (view.target && view.target.mode === 'service') {
      // The server sends the same requests again and says the same things.
      run = { i: 1, total: 1, label: fixed ? 'Sending the requests again, to the fixed build…' : 'Sending the requests again…', error: null };
      renderRunBar();
      try {
        const made = await api.rerun(id, fixed ? { build: 'fixed' } : {});
        run = null;
        renderRunBar();
        location.hash = `#/s/${made.id}`;
      } catch (err) {
        run = null;
        renderRunBar();
        alertBar(err.message);
      }
      return;
    }
    try {
      const script = scriptFromAnalysis(view.analysis);
      const t = view.target || {};
      let start;
      try { const u = new URL(view.analysis.env.url); start = u.pathname + u.search; } catch { start = undefined; }
      if (fixed) await api.shopBuild('fixed');
      const created = await api.create({
        mode: t.mode, url: t.url, start, rerunOf: id, build: fixed ? 'fixed' : undefined,
        name: `${fixed ? 'After the fix' : 'Re-run'}: ${view.analysis.title}`.slice(0, 118)
      });
      ctx.queueRun(created.id, { script, restoreBuild: fixed });
      location.hash = `#/s/${created.id}`;
    } catch (err) {
      alertBar(err.message);
    }
  }

  function alertBar(message) {
    const bar = h('div', { class: 'alert' }, message, h('button', { class: 'icon-btn', type: 'button', onclick: () => bar.remove() }, icon('x', 14)));
    el.querySelector('.workspace').before(bar);
    setTimeout(() => bar.remove(), 9000);
  }

  // ---- rendering ------------------------------------------------------------
  function renderControls() {
    const a = view.analysis;
    clear(title,
      h('span', { class: 'name' }, view.recording ? (view.name || 'Recording') : a.title),
      view.target && view.target.label ? h('span', { class: 'target' }, view.target.label) : null);
    if (view.recording) {
      clear(controls,
        h('span', { class: 'rec' }, h('span', { class: 'rec-dot' }), h('span', { class: 'rec-time' }, clock(Date.now() - view.startedAt))),
        h('button', { class: 'btn stop', type: 'button', disabled: stopping || Boolean(run), onclick: stop }, icon('stop', 14), stopping ? ' Building the report…' : ' Stop and build the report'));
    } else {
      clear(controls,
        h('a', { class: 'btn', href: home() }, icon('record', 14), ' New recording'));
    }
  }

  function renderRunBar() {
    if (!run) { runBar.hidden = true; return; }
    runBar.hidden = false;
    clear(runBar,
      h('div', { class: 'run-progress' }, h('div', { class: 'run-fill', style: `width:${Math.round((run.i / Math.max(1, run.total)) * 100)}%` })),
      h('span', { class: 'run-label' }, `${run.i} / ${run.total} · ${run.label}`),
      h('button', { class: 'btn small', type: 'button', onclick: () => { if (run) run.cancelled = true; } }, 'Stop here'));
  }

  function renderTabs() {
    const a = view.analysis;
    const tabBtn = (key, label, count, status) => h('button', { type: 'button', class: tab === key ? 'active' : '', onclick: () => { tab = key; renderPanel(); } },
      label, count ? h('span', { class: `count ${status || ''}` }, String(count)) : null);
    clear(tabs,
      tabBtn('timeline', 'Timeline', a.steps.length + a.items.length),
      tabBtn('report', 'Said vs Seen', a.summary.mismatch || a.summary.match, a.summary.mismatch ? 'mismatch' : 'match'));
  }

  function sayEntry(it, t0) {
    const editing = h('div', { class: 'say-text' }, it.utterance.text);
    const startEdit = () => {
      const input = h('input', { class: 'say-edit', value: it.utterance.text, 'aria-label': 'Edit what was said' });
      editing.replaceWith(input);
      input.focus();
      input.select();
      const done = async (save) => {
        if (save && input.value.trim() && input.value.trim() !== it.utterance.text) { try { await api.edit(id, it.utterance.id, input.value.trim()); } catch (err) { alertBar(err.message); } }
        else input.replaceWith(editing);
      };
      input.addEventListener('keydown', (e) => { if (e.key === 'Enter') done(true); else if (e.key === 'Escape') done(false); });
      input.addEventListener('blur', () => done(true));
    };
    return h('li', { class: `entry say ${it.status}` },
      h('div', { class: 'entry-time' }, clock(it.utterance.t1 - t0)),
      h('div', { class: 'entry-body' },
        h('div', { class: 'say-head' },
          icon('mic', 13),
          h('span', { class: 'source' }, SOURCE_LABEL[it.utterance.source] || it.utterance.source, it.utterance.edited ? ' · edited' : '', it.lang === 'hinglish' ? ' · Hinglish' : ''),
          h('span', { class: 'spacer' }),
          h('button', { class: 'icon-btn tiny', type: 'button', title: 'Fix what was heard', onclick: startEdit }, icon('edit', 13)),
          h('button', { class: 'icon-btn tiny', type: 'button', title: 'Remove', onclick: () => api.unsay(id, it.utterance.id).catch((err) => alertBar(err.message)) }, icon('trash', 13))),
        editing,
        it.checks.map((c) => {
          const sel = c.verdict.element && c.verdict.element.sel;
          const row = h('div', { class: `check ${c.status}` },
            h('span', { class: `mark ${c.status}` }, (STATUS[c.status] || STATUS.note).mark),
            c.status === 'note'
              ? h('div', { class: 'check-text' }, h('div', { class: 'seen-line' }, c.verdict.seen))
              : h('div', { class: 'check-text' },
                h('div', { class: 'exp-line' }, h('b', {}, 'Said '), c.verdict.expected),
                h('div', { class: 'seen-line' }, h('b', {}, 'Seen '), c.verdict.seen)));
          if (sel && driver) {
            row.addEventListener('mouseenter', () => driver.highlight(sel, c.status === 'mismatch' ? 'bad' : c.status === 'match' ? 'good' : ''));
            row.addEventListener('mouseleave', () => driver.unhighlight());
          }
          return row;
        })));
  }

  function renderTimeline() {
    const a = view.analysis;
    const t0 = a.env.t0 || view.startedAt;
    const entries = [];
    for (const s of a.steps) entries.push({ t: s.t, node: () => h('li', { class: 'entry step' }, h('div', { class: 'entry-time' }, clock(s.t - t0)), h('div', { class: 'entry-body' }, icon(STEP_ICON[s.type] || 'click', 14), h('span', {}, s.text))) });
    for (const it of a.items) entries.push({ t: it.utterance.t1, node: () => sayEntry(it, t0) });
    for (const r of a.observations.failedRequests) entries.push({ t: r.t, node: () => h('li', { class: 'entry obs' }, h('div', { class: 'entry-time' }, clock(r.t - t0)), h('div', { class: 'entry-body' }, icon('net', 13), h('code', {}, reqName(r)), h('span', { class: 'bad' }, r.error ? ' failed' : ` ${r.status}${r.soft ? `, but ${r.soft}` : ''}`))) });
    for (const e of a.observations.consoleErrors) entries.push({ t: e.t, node: () => h('li', { class: 'entry obs' }, h('div', { class: 'entry-time' }, clock(e.t - t0)), h('div', { class: 'entry-body' }, icon('bug', 13), h('code', {}, e.text))) });
    entries.sort((x, y) => x.t - y.t);
    if (!entries.length) {
      const service = view.target && view.target.mode === 'service';
      return h('div', { class: 'empty-panel' },
        h('p', {}, view.recording ? (service ? 'Recording. Send a request on the left; every one lands here.' : 'Recording. Use the app on the left; every action lands here.') : 'Nothing was recorded.'),
        view.recording ? h('p', { class: 'dim' }, 'When something should be a certain way, say so out loud.') : null);
    }
    return h('ol', { class: 'timeline' }, entries.map((e) => e.node()));
  }

  let shownTab = null;
  function renderPanel() {
    renderTabs();
    const nearBottom = body.scrollHeight - body.scrollTop - body.clientHeight < 80;
    // Switching tabs starts at the top; a live update keeps your place.
    const keep = shownTab === tab ? body.scrollTop : 0;
    shownTab = tab;
    if (tab === 'report') {
      const demo = view.target && (view.target.mode === 'demo' || view.target.demo);
      clear(body, renderReport(view, {
        baseline,
        exportCache, exportTab, onExportTab: (k) => { exportTab = k; },
        repo: ctx.status.xray.user && ctx.status.xray.user.source && ctx.status.xray.user.source.repo,
        onHighlight: driver ? (sel, tone) => driver.highlight(sel, tone) : null,
        onUnhighlight: driver ? () => driver.unhighlight() : null,
        onRerun: !view.recording && view.target && view.target.mode !== 'snippet' ? () => rerun(false) : null,
        onRerunFixed: !view.recording && demo && view.analysis.summary.mismatch && view.target.build !== 'fixed' ? () => rerun(true) : null
      }));
      body.scrollTop = keep;
    } else {
      clear(body, renderTimeline());
      body.scrollTop = nearBottom ? body.scrollHeight : keep;
    }
  }

  function buildComposer() {
    if (!view.recording) { clear(composer); composer.hidden = true; return; }
    composer.hidden = false;
    const mac = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
    const input = h('input', { class: 'say-input', placeholder: 'Type or dictate what you expect, then Enter', 'aria-label': 'Add an expectation', autocomplete: 'off' });
    const understood = h('div', { class: 'understood' });
    let pasteTimer = null;
    const submit = async (source = 'typed') => {
      const text = input.value.trim();
      if (!text) return;
      input.value = '';
      understood.textContent = '';
      if (source === 'dictation') { sayThroughApp(text); return; }
      try { await api.say(id, text, source); } catch (err) { alertBar(err.message); }
    };
    input.addEventListener('input', (e) => {
      const text = input.value.trim();
      if (!text) { understood.textContent = ''; return; }
      // Show how the sentence is read before it is added.
      let parsed;
      try { parsed = parseUtterance(text); } catch { parsed = null; }
      const read = parsed ? parsed.expectations.filter((x) => x.kind !== 'note').map((x) => x.understood) : [];
      clear(understood, read.length ? [h('b', {}, 'Reads as: '), read.join('  ·  ')] : h('span', { class: 'dim' }, 'Not a checkable expectation yet - it will be kept as a note.'));
      // Dictation arrives as one paste; add it without another keypress.
      if (e.inputType === 'insertFromPaste' || e.inputType === 'insertFromDictation') {
        clearTimeout(pasteTimer);
        pasteTimer = setTimeout(() => submit('dictation'), 800);
      }
    });
    clear(composer,
      h('div', { class: 'voice-help' },
        icon('mic', 14),
        h('span', {}, 'Voice is Wispr Flow. Tap ', h('kbd', {}, 'Ctrl'), ', then hold ', h('kbd', {}, mac ? 'Fn' : 'Ctrl+Win'), view.target && view.target.mode === 'service' ? ' and say what the service should have done.' : ' and say what you expect.',
          ctx.status.voice.wisprApi.status === 'ready' && !(view.target && view.target.mode === 'service') ? [' Or hold ', h('kbd', {}, mac ? 'Option' : 'Alt'), ' to talk through the Wispr Flow API.'] : null)),
      h('form', { class: 'say-form', onsubmit: (e) => { e.preventDefault(); clearTimeout(pasteTimer); submit(); } },
        input,
        h('button', { class: 'btn primary', type: 'submit' }, 'Add')),
      understood);
  }

  function onView(v) {
    if (disposed) return;
    const wasRecording = view && view.recording;
    view = v;
    if (wire) wire.update(view);
    el.dataset.mode = view.recording ? 'recording' : 'review';
    if (!view.recording && wasRecording !== false && tab === 'timeline' && wasRecording) tab = 'report';
    renderControls();
    if (wasRecording !== view.recording) buildComposer();
    renderPanel();
    if (!view.recording && view.target && view.target.rerunOf && !baseline) {
      api.session(view.target.rerunOf).then((b) => { baseline = b; if (!disposed) renderPanel(); }).catch(() => {});
    }
  }

  async function init() {
    try {
      view = await api.session(id);
    } catch (err) {
      clear(root, h('main', { class: 'boot' }, h('h1', {}, 'Recording not found'), h('p', {}, err.message), h('a', { class: 'btn primary', href: '#/' }, 'Back to start')));
      return;
    }
    // A live recording of a proxied app is shown from the app's own origin (see appOrigin).
    if (view.recording && view.target && view.target.mode === 'proxy' && !onAppOrigin) {
      const origin = await appOrigin();
      if (origin) { location.replace(`${origin}/__expect__/studio/#/s/${id}`); return; }
      clear(root, h('main', { class: 'boot' },
        h('h1', {}, 'This browser cannot open the proxied app'),
        h('p', {}, 'EXPECT serves your app at app.localhost on this port, and this browser could not reach it. Open EXPECT in Chrome, Edge or Firefox, or add the one-line script tag to your app instead.'),
        h('a', { class: 'btn primary', href: '#/' }, 'Back to start')));
      api.stop(id).catch(() => {});
      return;
    }
    el.dataset.mode = view.recording ? 'recording' : 'review';
    tab = view.recording ? 'timeline' : 'report';
    if (view.recording) buildStage();
    renderControls();
    buildComposer();
    renderPanel();
    closeStream = openStream(id, onView);
    timer = setInterval(() => {
      const t = controls.querySelector('.rec-time');
      if (t && view && view.recording) t.textContent = clock(Date.now() - view.startedAt);
    }, 500);
    if (!view.recording && view.target && view.target.rerunOf) {
      api.session(view.target.rerunOf).then((b) => { baseline = b; if (!disposed) renderPanel(); }).catch(() => {});
    }

    let queued = ctx.takeRun(id);
    // A re-run that has not started (the page was just opened for it, perhaps on another
    // origin) rebuilds its script from the recording it repeats.
    if (!queued && view.recording && driver && view.target && view.target.rerunOf && !view.events) {
      try { queued = { script: scriptFromAnalysis((await api.session(view.target.rerunOf)).analysis) }; } catch { queued = null; }
    }
    if (queued && view.recording && wire) { runScript(queued.script, { restoreBuild: queued.restoreBuild }); return; }
    if (queued && view.recording && driver) {
      // Wait until the recorder in the frame is up and recording, then drive it.
      let hello = driver.lastHello && driver.lastHello.recording ? driver.lastHello : await driver.waitHello(15000, (m) => m.recording);
      if (!hello) { driver.notifyState(); hello = await driver.waitHello(8000, (m) => m.recording); }
      if (!hello) { alertBar('The app did not load in the frame, so the run could not start.'); return; }
      runScript(queued.script, { restoreBuild: queued.restoreBuild });
    }
  }
  init();

  // Tapping Ctrl opens the dictation field wherever the focus happens to be. Inside the app's
  // frame the recorder hears the key itself; when the focus is out here, pass the tap on.
  const tap = { at: 0, clean: false };
  const onKeyDown = (e) => {
    if (e.key === 'Control' && !e.repeat) { tap.at = Date.now(); tap.clean = true; } else tap.clean = false;
  };
  const onKeyUp = (e) => {
    if (e.key === 'Control' && tap.clean && Date.now() - tap.at < 450 && view && view.recording && !run) {
      if (driver) driver.post('arm');
      else { const input = composer.querySelector('.say-input'); if (input) input.focus(); }
    }
    tap.clean = false;
  };
  const onPointer = () => { tap.clean = false; };
  // A dictated sentence goes through the recorder inside the app when there is one: it knows
  // what the mouse is over, which is what "this" means.
  const sayThroughApp = (text) => {
    if (driver && frame) driver.post('say', { text, source: 'dictation' });
    else api.say(id, text, 'dictation').catch((err) => alertBar(err.message));
  };
  // Wispr Flow delivers what was said as a paste at the focus. With the focus out here and no
  // text field selected, that sentence is for EXPECT.
  const onPaste = (e) => {
    if (!view || !view.recording || run) return;
    if (e.target && e.target.closest && e.target.closest('input, textarea, [contenteditable=""], [contenteditable="true"]')) return;
    const text = (e.clipboardData ? e.clipboardData.getData('text/plain') : '').replace(/\s+/g, ' ').trim();
    if (!text || text.length > 400 || !/\s/.test(text) || /https?:\/\/|[{}<>=;]/.test(text)) return;
    e.preventDefault();
    sayThroughApp(text);
  };
  document.addEventListener('paste', onPaste, true);
  window.addEventListener('keydown', onKeyDown, true);
  window.addEventListener('keyup', onKeyUp, true);
  window.addEventListener('mousedown', onPointer, true);

  return () => {
    disposed = true;
    window.removeEventListener('keydown', onKeyDown, true);
    window.removeEventListener('keyup', onKeyUp, true);
    window.removeEventListener('mousedown', onPointer, true);
    document.removeEventListener('paste', onPaste, true);
    if (run) run.cancelled = true;
    if (closeStream) closeStream();
    if (timer) clearInterval(timer);
    if (driver) driver.dispose();
    if (wire) wire.dispose();
  };
}
