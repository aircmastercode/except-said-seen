// Talks to the recorder inside the app frame: runs steps (guided demo, re-run), asks it to
// flush before stopping, and highlights elements. Commands carry the session token the
// server issued, which the recorder checks before acting.

export class Driver {
  /**
   * @param {() => Window|null} getWindow  the app frame's window
   * @param {string} token                 session token
   */
  constructor(getWindow, token) {
    this.getWindow = getWindow;
    this.token = token;
    this.seq = 0;
    this.acks = new Map();
    this.helloWaiters = [];
    this.listeners = new Set();
    this.lastHello = null;
    this.onMessage = (e) => {
      const m = e.data;
      if (!m || m.__expect !== true || e.source !== this.getWindow()) return;
      if (m.type === 'ack') {
        const resolve = this.acks.get(m.id);
        if (resolve) { this.acks.delete(m.id); resolve({ ok: m.ok !== false, error: m.error }); }
      } else if (m.type === 'hello') {
        this.lastHello = m;
        const waiting = this.helloWaiters.splice(0);
        for (const w of waiting) { if (!w.test || w.test(m)) w.resolve(m); else this.helloWaiters.push(w); }
      }
      for (const fn of this.listeners) fn(m);
    };
    window.addEventListener('message', this.onMessage);
  }

  on(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }

  post(type, payload = {}) {
    const w = this.getWindow();
    if (w) w.postMessage({ __expect: true, type, token: this.token, ...payload }, '*');
  }

  /** Tell the recorder the recording state changed (it re-reads it from the server). */
  notifyState() { this.post('state'); }

  /** Resolves with the next "hello" from the frame (optionally one matching `test`), or null on timeout. */
  waitHello(timeout = 15000, test) {
    return new Promise((resolve) => {
      const waiter = { resolve, test };
      this.helloWaiters.push(waiter);
      setTimeout(() => {
        const i = this.helloWaiters.indexOf(waiter);
        if (i !== -1) { this.helloWaiters.splice(i, 1); resolve(null); }
      }, timeout);
    });
  }

  command(type, payload = {}, timeout = 20000) {
    const id = ++this.seq;
    return new Promise((resolve) => {
      this.acks.set(id, resolve);
      this.post(type, { id, ...payload });
      setTimeout(() => { if (this.acks.delete(id)) resolve({ ok: false, error: 'The app did not respond in time' }); }, timeout);
    });
  }

  /** Perform one step in the app. Steps that load a new document finish when the new page says hello. */
  async step(step) {
    if (step.type === 'goto' || step.type === 'open' || step.type === 'reload') {
      const loaded = this.waitHello(20000);
      this.post('step', { id: ++this.seq, step });
      const hello = await loaded;
      return hello ? { ok: true } : { ok: false, error: 'The page did not finish loading' };
    }
    return this.command('step', { step }, step.type === 'say' ? 30000 : 20000);
  }

  flush() { return this.command('flush', {}, 4000); }
  highlight(sel, tone) { if (sel) this.post('highlight', { sel, tone }); }
  unhighlight() { this.post('unhighlight'); }
  hideCursor() { this.post('cursor', { show: false }); }

  dispose() {
    window.removeEventListener('message', this.onMessage);
    for (const resolve of this.acks.values()) resolve({ ok: false, error: 'cancelled' });
    this.acks.clear();
  }
}

/** A page address without its origin: a re-run stays on whichever origin the app is shown from. */
function pathOf(url) {
  try { const u = new URL(url); return u.pathname + u.search + u.hash; } catch { return url; }
}

/** Turn a finished recording back into a script: its steps, with each expectation after the step it followed. */
export function scriptFromAnalysis(analysis) {
  const steps = [];
  const saidAfter = (n) => analysis.items.filter((it) => (it.afterStep ?? 1) === n && it.checks.some((c) => c.status !== 'note'));
  const say = (it) => ({ type: 'say', text: it.utterance.text, source: 'script', hold: 900 });
  const skipped = [];
  for (const s of analysis.steps) {
    if (s.type === 'open') {
      steps.push({ type: 'wait', ms: 600 });
    } else if (['click', 'dblclick', 'fill', 'select', 'check', 'uncheck', 'key'].includes(s.type)) {
      if (s.masked) { skipped.push(s.text); continue; }
      steps.push({
        type: s.type === 'dblclick' ? 'click' : s.type, sel: s.el && s.el.sel, loc: s.el && s.el.loc, value: s.value, key: s.key,
        mods: s.mods, optionText: s.optionText, label: s.text
      });
    } else if (s.type === 'goto') steps.push({ type: 'goto', url: pathOf(s.url) });
    else if (s.type === 'reload') steps.push({ type: 'reload' });
    else if (s.type === 'back') steps.push({ type: 'back' });
    for (const it of saidAfter(s.n)) steps.push(say(it));
  }
  return { steps, skipped };
}
