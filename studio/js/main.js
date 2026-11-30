// Studio entry point: two screens, selected by the URL hash.
//   #/          start
//   #/s/<id>    one recording (live while recording, the report afterwards)

import { h, clear } from './dom.js';
import { api, MOUNT } from './api.js';
import { mountStart } from './start.js';
import { mountSession } from './session.js';

const root = document.getElementById('app');

const ctx = {
  status: null,
  runs: new Map(),
  /** A script to run as soon as a recording's screen opens (guided demo, re-run). */
  queueRun(id, run) { this.runs.set(id, run); },
  takeRun(id) { const run = this.runs.get(id); this.runs.delete(id); return run; }
};

let unmount = null;
let token = 0;

async function route() {
  const mine = ++token;
  if (unmount) { unmount(); unmount = null; }
  try {
    ctx.status = await api.status();
  } catch (err) {
    if (mine !== token) return;
    clear(root, h('main', { class: 'boot' },
      h('h1', {}, 'EXPECT cannot reach its server'),
      h('p', {}, `${err.message}. Is it still running?`),
      h('button', { class: 'btn primary', type: 'button', onclick: route }, 'Try again')));
    return;
  }
  if (mine !== token) return;
  const m = /^#\/s\/([\w-]+)/.exec(location.hash);
  // The start screen belongs to the studio's own origin.
  if (!m && MOUNT) { location.replace(`${location.protocol}//${location.hostname.replace(/^app\./, '')}:${ctx.status.port}/`); return; }
  unmount = m ? mountSession(root, m[1], ctx) : mountStart(root, ctx);
}

window.addEventListener('hashchange', route);
route();
