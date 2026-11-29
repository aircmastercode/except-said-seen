// Builds synthetic recordings for engine tests: the same event shapes the in-page recorder emits.

let seq = 0;

/** An element description with sensible defaults. */
export function el(props) {
  seq += 1;
  return {
    eid: props.eid ?? `p1:${seq}`,
    tag: 'div',
    vis: 1,
    inVp: 1,
    box: [0, seq * 30, 100, 20],
    ...props
  };
}

export class Recording {
  constructor(t0 = 1_700_000_000_000) {
    this.t0 = t0;
    this.t = t0;
    this.events = [];
    this.utterances = [];
    this.actionSeq = 0;
    this.utterSeq = 0;
    this.lastAction = null;
  }

  /** Move the clock forward. */
  wait(ms) { this.t += ms; return this; }

  page(url, title = '', extra = {}) {
    this.events.push({ k: 'page', t: this.t, page: 'p1', url, title, vw: 1280, vh: 800, ua: 'test-agent', nav: 'navigate', ...extra });
    this.url = url;
    this.title = title;
    return this;
  }

  nav(url, how = 'push') {
    this.events.push({ k: 'nav', t: this.t, url, from: this.url, how });
    this.url = url;
    return this;
  }

  /** Incremental snapshot: elements that changed, and ids that went away. */
  snap(els = [], gone = [], extra = {}) {
    this.events.push({ k: 'snap', t: this.t, page: 'p1', full: 0, els, gone: gone.map((g) => (typeof g === 'string' ? g : g.eid)), url: this.url, title: this.title, why: 'mutation', ...extra });
    return this;
  }

  full(els, extra = {}) {
    this.events.push({ k: 'snap', t: this.t, page: 'p1', full: 1, els, gone: [], url: this.url, title: this.title, why: 'load', ...extra });
    return this;
  }

  action(type, element, extra = {}) {
    this.actionSeq += 1;
    const a = { k: 'action', t: this.t, page: 'p1', id: `a${this.actionSeq}`, type, el: element, ...extra };
    this.events.push(a);
    this.lastAction = a;
    return this;
  }

  click(element) { return this.action('click', element); }
  fill(element, value) { return this.action('fill', element, { value }); }

  /** The page finished reacting to the last action. */
  settle(afterMs = 0) {
    this.t += afterMs;
    this.events.push({ k: 'settle', t: this.t, page: 'p1', action: this.lastAction.id, dur: this.t - this.lastAction.t, why: 'quiet' });
    return this;
  }

  net(method, url, status, extra = {}) {
    this.events.push({ k: 'net', t: this.t, page: 'p1', id: `n${this.events.length}`, method, url, status, ok: status >= 200 && status < 400, dur: 40, type: 'fetch', ...extra });
    return this;
  }

  consoleError(text) {
    this.events.push({ k: 'console', t: this.t, page: 'p1', level: 'error', text });
    return this;
  }

  /** An utterance that finishes now; `speakMs` is how long it took to say. */
  say(text, { speakMs = 1800, source = 'typed', pointer } = {}) {
    this.utterSeq += 1;
    this.utterances.push({ id: `u${this.utterSeq}`, t0: this.t - speakMs, t1: this.t, raw: text, text, source, pointerEid: pointer ? pointer.eid : undefined, pointer });
    return this;
  }

  build({ stopped = true } = {}) {
    return { id: 'test', events: this.events, utterances: this.utterances, startedAt: this.t0, stoppedAt: stopped ? this.t + 5000 : undefined };
  }
}

/** The check for the nth utterance (and optional index within it). */
export function check(analysis, utterIndex, checkIndex = 0) {
  return analysis.items[utterIndex].checks[checkIndex];
}
