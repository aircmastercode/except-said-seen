// The hub: recordings in memory (and on disk), the engine run over them, live updates out.
//
// The recorder posts events and utterances here; the studio subscribes to a stream and
// gets a fresh analysis whenever something changes. Analysis is a pure function of the
// session, so it is simply recomputed (and cached per revision).

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { analyze, toMarkdown, toTest, toCurl } from '../engine/index.js';

const MAX_EVENTS = 80000;
const STOP_GRACE_MS = 4000;
const rid = (bytes = 4) => crypto.randomBytes(bytes).toString('hex');

export class Hub {
  /**
   * @param {{ dataDir?: string, getAppMap?: () => object|null, log?: Function }} opts
   */
  constructor(opts = {}) {
    this.dataDir = opts.dataDir || null;
    this.getAppMap = opts.getAppMap || (() => null);
    this.log = opts.log || (() => {});
    this.sessions = new Map();
    this.activeId = null;
    this.subs = new Map();          // session id -> Set of SSE handles
    this.timers = new Map();        // session id -> { publish, persist, recheck }
    this.persistBroken = false;
    this.counter = 0;
    this._load();
  }

  // ---- storage ------------------------------------------------------------

  _dir() { return this.dataDir ? path.join(this.dataDir, 'sessions') : null; }

  _load() {
    const dir = this._dir();
    if (!dir) return;
    let files = [];
    try { files = fs.readdirSync(dir).filter((f) => f.endsWith('.json')); } catch { return; }
    for (const f of files) {
      try {
        const s = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
        if (!s || !s.id || !Array.isArray(s.events)) continue;
        // Anything still "recording" when the server last stopped is over now.
        if (!s.stoppedAt) s.stoppedAt = s.lastEventAt || s.startedAt || Date.now();
        s.rev = 0;
        s.skew = 0;
        s.utterances = s.utterances || [];
        this.sessions.set(s.id, s);
        this.counter = Math.max(this.counter, s.number || 0);
      } catch { /* an unreadable file is skipped, not fatal */ }
    }
  }

  _persist(s) {
    const dir = this._dir();
    if (!dir || this.persistBroken) return;
    try {
      fs.mkdirSync(dir, { recursive: true });
      const { rev, skew, _cache, stoppedWall, ...data } = s;
      const file = path.join(dir, `${s.id}.json`);
      const tmp = `${file}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(data));
      fs.renameSync(tmp, file);
    } catch (err) {
      // A read-only or missing data directory must not stop recording; it only means no history.
      this.persistBroken = true;
      this.log(`sessions will not be saved to disk (${err.code || err.message})`);
    }
  }

  // ---- sessions -----------------------------------------------------------

  create({ target, name, t } = {}) {
    if (this.activeId) this.stop(this.activeId, t);
    this.counter += 1;
    const s = {
      id: rid(4),
      token: rid(12),
      number: this.counter,
      name: name || `Repro ${this.counter}`,
      target: target || { mode: 'demo' },
      startedAt: t || Date.now(),
      stoppedAt: null,
      lastEventAt: null,
      events: [],
      utterances: [],
      rev: 1,
      skew: 0
    };
    this.sessions.set(s.id, s);
    this.activeId = s.id;
    this._persist(s);
    return s;
  }

  get(id) { return this.sessions.get(id) || null; }

  get active() { return this.activeId ? this.sessions.get(this.activeId) || null : null; }

  list() {
    return [...this.sessions.values()]
      .sort((a, b) => b.startedAt - a.startedAt)
      .map((s) => {
        const a = this.analysis(s.id);
        return {
          id: s.id, name: s.name, title: a.title, target: s.target, startedAt: s.startedAt, stoppedAt: s.stoppedAt,
          recording: this.activeId === s.id, summary: a.summary
        };
      });
  }

  addEvents(id, batch) {
    const s = this.get(id);
    if (!s) return false;
    // A page that was not told about the stop directly (opened in its own tab, or using the
    // snippet) notices within a couple of seconds and sends what it still holds. Take it.
    if (s.stoppedAt && !(s.stoppedWall && Date.now() - s.stoppedWall < STOP_GRACE_MS)) return false;
    const events = Array.isArray(batch.events) ? batch.events : [];
    if (typeof batch.sentAt === 'number') s.skew = Date.now() - batch.sentAt;
    const room = MAX_EVENTS - s.events.length;
    for (const e of events.slice(0, Math.max(0, room))) {
      if (!e || typeof e !== 'object' || typeof e.k !== 'string' || typeof e.t !== 'number') continue;
      s.events.push(e);
      if (!s.lastEventAt || e.t > s.lastEventAt) s.lastEventAt = e.t;
    }
    this._changed(s);
    return true;
  }

  addUtterance(id, u) {
    const s = this.get(id);
    if (!s) return null;
    const text = String(u.text || '').replace(/\s+/g, ' ').trim().slice(0, 600);
    if (!text) return null;
    let t0 = typeof u.t0 === 'number' ? u.t0 : undefined;
    let t1;
    if (s.target && s.target.mode === 'service') {
      // A service is timed by this server's clock. What the studio sends is in the browser's:
      // keep only how long ago it was said.
      const lag = typeof u.sentAt === 'number' && typeof u.t1 === 'number' ? Math.min(Math.max(0, u.sentAt - u.t1), 120000) : 0;
      t1 = Date.now() - lag;
      t0 = typeof u.t0 === 'number' && typeof u.t1 === 'number' && u.t1 >= u.t0 ? t1 - (u.t1 - u.t0) : undefined;
    } else {
      if (typeof u.sentAt === 'number') s.skew = Date.now() - u.sentAt;
      t1 = typeof u.t1 === 'number' ? u.t1 : Date.now() - s.skew;
    }
    const utter = {
      id: `u${s.utterances.length + 1}-${rid(2)}`,
      t0,
      t1,
      raw: text,
      text,
      source: ['dictation', 'browser-mic', 'typed', 'script', 'wispr-api'].includes(u.source) ? u.source : 'typed',
      pointerEid: typeof u.pointerEid === 'string' ? u.pointerEid : undefined,
      pointer: u.pointer && typeof u.pointer === 'object' ? u.pointer : undefined
    };
    s.utterances.push(utter);
    this._changed(s);
    return utter;
  }

  editUtterance(id, uid, text) {
    const s = this.get(id);
    const u = s && s.utterances.find((x) => x.id === uid);
    const clean = String(text || '').replace(/\s+/g, ' ').trim().slice(0, 600);
    if (!u || !clean) return null;
    if (clean !== u.text) { u.text = clean; u.edited = true; }
    this._changed(s);
    return u;
  }

  deleteUtterance(id, uid) {
    const s = this.get(id);
    const u = s && s.utterances.find((x) => x.id === uid);
    if (!u) return false;
    u.deleted = true;
    this._changed(s);
    return true;
  }

  stop(id, t) {
    const s = this.get(id);
    if (!s) return null;
    if (!s.stoppedAt) {
      s.stoppedWall = Date.now();
      s.stoppedAt = Math.max(t || Date.now() - s.skew, s.lastEventAt || 0, ...s.utterances.map((u) => u.t1));
      const a = this.analysis(id);
      if (/^Repro \d+$/.test(s.name) && a.summary.checks) s.name = a.title;
    }
    if (this.activeId === id) this.activeId = null;
    this._changed(s, true);
    return s;
  }

  remove(id) {
    const s = this.get(id);
    if (!s) return false;
    if (this.activeId === id) this.activeId = null;
    this.sessions.delete(id);
    const t = this.timers.get(id);
    if (t) { clearTimeout(t.publish); clearTimeout(t.persist); clearTimeout(t.recheck); this.timers.delete(id); }
    const dir = this._dir();
    if (dir) { try { fs.unlinkSync(path.join(dir, `${id}.json`)); } catch { /* never saved */ } }
    return true;
  }

  // ---- analysis -----------------------------------------------------------

  /** Full analysis (with exporter recipes). Cached until the session or the app map changes. */
  analysis(id) {
    const s = this.get(id);
    if (!s) return null;
    const map = this.getAppMap(s);
    const key = `${s.rev}:${map ? map.id : '-'}:${s.stoppedAt ? 'final' : Math.floor(Date.now() / 250)}`;
    if (s._cache && s._cache.key === key) return s._cache.value;
    const value = analyze(s, {
      now: Date.now() - (s.skew || 0),
      aliasOf: map ? (d) => map.aliasOf(d) : undefined,
      sourceLookup: map ? (t) => map.lookup(t) : undefined,
      basePath: s.target && s.target.basePath
    });
    if (map) {
      for (const it of value.items) {
        for (const c of it.checks) {
          if (c.status !== 'mismatch') continue;
          try {
            const found = map.suspects(c, value);                 // (the analysis says which request a field came from)
            if (found.suspects.length) c.suspects = found.suspects;
            if (found.claims.length) c.claims = found.claims;
          } catch (err) { this.log(`x-ray lookup failed: ${err.message}`); }
        }
      }
      value.xray = { id: map.id, name: map.name };
    }
    // A proxied app was seen at the proxy's address. Reports and exported tests name its own.
    if (s.target && s.target.mode === 'proxy' && s.target.origin && value.env.url) {
      let seenAt = '';
      try { seenAt = new URL(value.env.url).origin; } catch { seenAt = ''; }
      const own = (text) => (seenAt && typeof text === 'string' ? text.split(seenAt).join(s.target.origin) : text);
      if (seenAt && seenAt !== s.target.origin) {
        value.env.url = own(value.env.url);
        for (const step of value.steps) { step.text = own(step.text); if (step.url) step.url = own(step.url); }
      }
    }
    Object.defineProperty(s, '_cache', { value: { key, value }, enumerable: false, writable: true, configurable: true });
    return value;
  }

  /** What the studio receives: the analysis without exporter-only detail. */
  view(id) {
    const s = this.get(id);
    if (!s) return null;
    const a = this.analysis(id);
    const clip = (text, n) => (typeof text === 'string' && text.length > n ? `${text.slice(0, n)}…` : text);
    const light = (r) => ({ id: r.id, dir: r.dir, method: r.method, url: r.url, peer: r.peer, noun: r.noun, status: r.status, error: r.error, soft: r.soft, dur: r.dur, t: r.t, reqBody: clip(r.reqBody, 1200), resBody: clip(r.resBody, 1200) });
    const items = a.items.map((it) => ({
      ...it,
      checks: it.checks.map((c) => {
        const { assertion, group, requests, ...v } = c.verdict;
        return { ...c, verdict: { ...v, requests: requests ? requests.slice(0, 4).map(light) : undefined, groupSize: group ? group.length : undefined } };
      })
    }));
    return {
      id: s.id, name: s.name, target: s.target, startedAt: s.startedAt, stoppedAt: s.stoppedAt, token: s.token,
      recording: this.activeId === s.id, rev: s.rev, events: s.events.length,
      analysis: { ...a, items }
    };
  }

  /** The verdict(s) for one utterance, as the in-page HUD shows them. */
  utteranceResult(id, uid) {
    const a = this.analysis(id);
    const it = a && a.items.find((x) => x.utterance.id === uid);
    if (!it) return { id: uid, pending: false, checks: [] };
    return {
      id: uid,
      pending: it.checks.some((c) => c.status === 'pending'),
      status: it.status,
      checks: it.checks.map((c) => ({
        status: c.status,
        expected: c.verdict.expected,
        seen: c.verdict.seen,
        understood: c.expectation.understood,
        sel: c.verdict.element ? c.verdict.element.sel : undefined
      }))
    };
  }

  markdown(id, { withTest = true } = {}) {
    const a = this.analysis(id);
    if (!a) return null;
    return toMarkdown(a, { test: withTest && a.summary.checks ? toTest(a) : undefined, xray: a.xray ? a.xray.name : undefined, curl: a.surface === 'wire' ? toCurl(a) : undefined });
  }

  playwright(id) {
    const a = this.analysis(id);
    return a ? toTest(a) : null;
  }

  // ---- live updates -------------------------------------------------------

  subscribe(id, sse) {
    if (!this.subs.has(id)) this.subs.set(id, new Set());
    const set = this.subs.get(id);
    set.add(sse);
    sse.onClose(() => set.delete(sse));
    const v = this.view(id);
    if (v) sse.send('session', v);
  }

  _publish(s) {
    const set = this.subs.get(s.id);
    const view = this.view(s.id);
    if (set && view) for (const sse of set) sse.send('session', view);
    // Verdicts waiting on time (page settling, grace period) are re-checked shortly.
    const timed = view && !s.stoppedAt && view.analysis.items.some((it) => it.checks.some((c) => c.status === 'pending' && c.verdict.timed));
    if (timed) {
      const t = this._timer(s.id);
      clearTimeout(t.recheck);
      t.recheck = setTimeout(() => { if (this.sessions.has(s.id)) this._publish(s); }, 350);
      if (t.recheck.unref) t.recheck.unref();
    }
  }

  _timer(id) {
    if (!this.timers.has(id)) this.timers.set(id, {});
    return this.timers.get(id);
  }

  _changed(s, now = false) {
    s.rev += 1;
    const t = this._timer(s.id);
    clearTimeout(t.publish);
    if (now) this._publish(s);
    else { t.publish = setTimeout(() => this._publish(s), 90); if (t.publish.unref) t.publish.unref(); }
    clearTimeout(t.persist);
    if (now) this._persist(s);
    else { t.persist = setTimeout(() => this._persist(s), 2500); if (t.persist.unref) t.persist.unref(); }
  }

  /** Flush everything to disk (used on shutdown). */
  close() {
    for (const [id, t] of this.timers) {
      clearTimeout(t.publish); clearTimeout(t.persist); clearTimeout(t.recheck);
      const s = this.sessions.get(id);
      if (s) this._persist(s);
    }
    this.timers.clear();
  }
}
