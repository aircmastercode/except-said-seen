// The "Seen" side: everything the recorder observed, organised so it can be asked
// questions such as "what was on screen at time T?" and "what appeared after that click?".
//
// The recorder sends incremental snapshots: each one lists the elements that changed
// (`els`) and the ones that went away (`gone`), keyed by a per-page element id (`eid`).
// From those we keep, per element, the list of versions it went through. That makes
// both point-in-time state and "what changed in this window" cheap to answer.

const byTime = (a, b) => a.t - b.t || (a.seq ?? 0) - (b.seq ?? 0);

// Elements that come from the wire (a service's responses, the calls it makes) live beside the
// page, not in it: a page load does not remove them. Their ids start with "~".
const onWire = (eid) => typeof eid === 'string' && eid.charCodeAt(0) === 126;

/** What an element shows: a field's value, anything else's text. */
const wordsOf = (d) => (d ? String(d.value !== undefined && d.value !== null ? d.value : d.text || '') : '');

/** Index of the last item with item.t <= t, or -1. `arr` must be sorted by t. */
function lastAtOrBefore(arr, t) {
  let lo = 0;
  let hi = arr.length - 1;
  let ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (arr[mid].t <= t) { ans = mid; lo = mid + 1; } else hi = mid - 1;
  }
  return ans;
}

export class World {
  /** @param {object[]} events recorder events, any order */
  constructor(events = []) {
    const sorted = events.map((e, i) => ({ ...e, seq: e.seq ?? i })).sort(byTime);
    this.events = sorted;
    this.pages = [];
    this.actions = [];
    this.net = [];
    this.logs = [];
    this.dialogs = [];
    this.navs = [];
    this.snaps = [];
    this.surfaces = new Set();   // 'screen' (a page was recorded), 'wire' (a service was)
    this.observed = [];          // named events sent in by other systems
    this.hist = new Map(); // eid -> [{ t, d }]  (d === null means removed)
    this._stateCache = new Map();

    const alive = new Set();
    const settles = new Map();
    const lastJson = new Map();

    const put = (eid, t, d) => {
      let list = this.hist.get(eid);
      if (!list) { list = []; this.hist.set(eid, list); }
      list.push({ t, d });
    };

    for (const e of sorted) {
      switch (e.k) {
        case 'page': {
          if (e.surface === 'wire') {
            // Not a document: the service a recording is of.
            this.surfaces.add('wire');
            this.service = { url: e.url, name: e.title || '' };
            break;
          }
          this.surfaces.add('screen');
          // A new document: nothing from the previous one survives.
          for (const eid of [...alive]) {
            if (onWire(eid)) continue;
            put(eid, e.t, null);
            alive.delete(eid);
            lastJson.delete(eid);
          }
          this.pages.push(e);
          this.navs.push({ t: e.t, url: e.url, how: e.nav || 'load', title: e.title, load: true });
          break;
        }
        case 'nav':
          this.navs.push({ t: e.t, url: e.url, how: e.how || 'push', from: e.from });
          break;
        case 'action':
          this.actions.push(e);
          break;
        case 'settle':
          settles.set(e.action, e);
          break;
        case 'net':
          this.net.push(e);
          if (e.dir) this.surfaces.add('wire');
          break;
        case 'console':
          this.logs.push(e);
          if (e.surface === 'wire') this.surfaces.add('wire');
          break;
        case 'obs':
          this.observed.push(e);
          this.surfaces.add('wire');
          break;
        case 'error':
          this.logs.push({ ...e, level: 'error', text: e.message, uncaught: true });
          break;
        case 'dialog':
          this.dialogs.push(e);
          break;
        case 'snap': {
          const els = e.els || [];
          if (e.full) {
            const present = new Set(els.map((d) => d.eid));
            for (const eid of [...alive]) {
              if (!present.has(eid) && !onWire(eid)) { put(eid, e.t, null); alive.delete(eid); lastJson.delete(eid); }
            }
          }
          for (const d of els) {
            const json = JSON.stringify(d);
            if (lastJson.get(d.eid) === json) continue;
            lastJson.set(d.eid, json);
            put(d.eid, e.t, d);
            alive.add(d.eid);
          }
          for (const eid of e.gone || []) {
            if (!alive.has(eid)) continue;
            put(eid, e.t, null);
            alive.delete(eid);
            lastJson.delete(eid);
          }
          // Snapshots of the wire say nothing about which page is open.
          if (e.surface !== 'wire') this.snaps.push({ t: e.t, url: e.url, title: e.title, why: e.why, focus: e.focus, hover: e.hover, page: e.page });
          break;
        }
        default:
          break;
      }
    }

    this.actions.forEach((a, i) => {
      a.index = i;
      const s = settles.get(a.id);
      a.settleT = s ? s.t : null;
    });
    this.net.sort(byTime);
    this.t0 = sorted.length ? sorted[0].t : 0;
    this.t1 = sorted.length ? sorted[sorted.length - 1].t : 0;
  }

  // ---- elements -----------------------------------------------------------

  /** The element as it was at time t, or null if it did not exist then. */
  descAt(eid, t) {
    const list = this.hist.get(eid);
    if (!list) return null;
    const i = lastAtOrBefore(list, t);
    return i === -1 ? null : list[i].d;
  }

  /** Every element in the document at time t (hidden ones included). */
  stateAt(t) {
    const cached = this._stateCache.get(t);
    if (cached) return cached;
    const out = [];
    for (const [, list] of this.hist) {
      const i = lastAtOrBefore(list, t);
      if (i !== -1 && list[i].d) out.push(list[i].d);
    }
    if (this._stateCache.size > 64) this._stateCache.clear();
    this._stateCache.set(t, out);
    return out;
  }

  visibleAt(t) {
    return this.stateAt(t).filter((d) => d.vis);
  }

  /**
   * What was visible at any moment in (t0, t1], and how it got there.
   * Returns Map<eid, { desc, startVis, appearedAt, visibleAtEnd, goneAt, textBefore, textAfter }>
   */
  window(t0, t1) {
    const out = new Map();
    for (const [eid, list] of this.hist) {
      const i = lastAtOrBefore(list, t0);
      const start = i === -1 ? null : list[i].d;
      const startVis = Boolean(start && start.vis);
      let visNow = startVis;
      let lastVisible = startVis ? start : null;
      let appearedAt = null;
      let goneAt = null;
      let touched = false;
      for (let j = i + 1; j < list.length && list[j].t <= t1; j++) {
        const d = list[j].d;
        const v = Boolean(d && d.vis);
        touched = true;
        if (v && !visNow && appearedAt === null) appearedAt = list[j].t;
        if (!v && visNow) goneAt = list[j].t;
        if (v) { lastVisible = d; goneAt = null; }
        visNow = v;
      }
      if (!lastVisible) continue;
      out.set(eid, {
        eid,
        desc: lastVisible,
        startVis,
        appearedAt,
        visibleAtEnd: visNow,
        goneAt: visNow ? null : goneAt,
        touched,
        // Its words changed, as opposed to an attribute or a state.
        textChanged: startVis && wordsOf(start) !== wordsOf(lastVisible),
        before: start
      });
    }
    return out;
  }

  /** Was this element ever visible during the whole recording? */
  everVisible(predicate) {
    for (const [, list] of this.hist) {
      for (const v of list) if (v.d && v.d.vis && predicate(v.d)) return v;
    }
    return null;
  }

  /** Every element that was visible at some point, as it last looked while visible. */
  everShown() {
    if (this._everShown) return this._everShown;
    const out = [];
    for (const [, list] of this.hist) {
      for (let i = list.length - 1; i >= 0; i--) {
        const d = list[i].d;
        if (d && d.vis) { out.push(d); break; }
      }
    }
    this._everShown = out;
    return out;
  }

  // ---- actions ------------------------------------------------------------

  lastActionAtOrBefore(t) {
    const i = lastAtOrBefore(this.actions, t);
    return i === -1 ? null : this.actions[i];
  }

  firstActionAfter(t) {
    for (const a of this.actions) if (a.t > t) return a;
    return null;
  }

  /**
   * When the page had finished reacting to an action.
   * `known` is false when the recorder never reported it (still in flight, or the page went away).
   */
  settleOf(action) {
    if (!action) return { t: this.t0, known: true };
    if (action.settleT != null) return { t: action.settleT, known: true };
    const next = this.actions[action.index + 1];
    const guess = Math.min(action.t + 1500, next ? next.t - 1 : Infinity, Math.max(this.t1, action.t));
    return { t: guess, known: false };
  }

  // ---- page ---------------------------------------------------------------

  urlAt(t) {
    let url = this.navs.length ? this.navs[0].url : '';
    for (const n of this.navs) { if (n.t <= t) url = n.url; else break; }
    const i = lastAtOrBefore(this.snaps, t);
    // Snapshots carry the URL too and catch changes the navigation hooks could miss.
    if (i !== -1 && this.snaps[i].url) {
      const lastNav = [...this.navs].reverse().find((n) => n.t <= t);
      if (!lastNav || this.snaps[i].t >= lastNav.t) url = this.snaps[i].url;
    }
    return url || '';
  }

  titleAt(t) {
    const i = lastAtOrBefore(this.snaps, t);
    if (i !== -1 && this.snaps[i].title != null) return this.snaps[i].title;
    let title = '';
    for (const p of this.pages) { if (p.t <= t) title = p.title || ''; else break; }
    return title;
  }

  snapMetaAt(t) {
    const i = lastAtOrBefore(this.snaps, t);
    return i === -1 ? null : this.snaps[i];
  }

  navsIn(t0, t1) {
    return this.navs.filter((n) => n.t > t0 && n.t <= t1);
  }

  /** Requests that started in (t0, t1]. */
  netIn(t0, t1) {
    return this.net.filter((n) => n.t > t0 && n.t <= t1);
  }

  logsIn(t0, t1, level = 'error') {
    const want = level === 'warning' ? ['error', 'warn', 'warning'] : ['error'];
    return this.logs.filter((l) => l.t > t0 && l.t <= t1 && want.includes(l.level));
  }

  dialogsIn(t0, t1) {
    return this.dialogs.filter((d) => d.t > t0 && d.t <= t1);
  }

  get startUrl() {
    return this.pages.length ? this.pages[0].url : (this.navs[0]?.url || (this.service ? this.service.url : ''));
  }

  /** Did the service do anything (a call out, a log line, an event) after this moment? */
  wireActivityAfter(t) {
    return this.net.some((n) => n.dir === 'out' && n.t > t) || this.logs.some((l) => l.surface === 'wire' && l.t > t) || this.observed.some((x) => x.t > t);
  }

  /** When the activity that began after `t` went quiet (the last of a run with no gap over two seconds). */
  wireQuietAfter(t) {
    const times = [...this.net.filter((n) => n.dir === 'out').map((n) => n.t + (n.dur || 0)), ...this.logs.filter((l) => l.surface === 'wire').map((l) => l.t), ...this.observed.map((x) => x.t)]
      .filter((x) => x > t).sort((a, b) => a - b);
    if (!times.length) return t;
    let last = times[0];
    for (const x of times.slice(1)) { if (x - last > 2000) break; last = x; }
    return last;
  }

  /** Is this a recording of a service only, with no page? */
  get wireOnly() {
    return this.surfaces.has('wire') && !this.surfaces.has('screen');
  }

  /** Requests the tester sent to the service (inbound), oldest first. */
  get exchanges() {
    return this.net.filter((n) => n.dir === 'in');
  }
}

/** A request that did not do what it was asked: no answer, an error status, or a body that says so. */
export function failedRequest(n) {
  return Boolean(n.error) || n.status === 0 || n.status >= 400 || Boolean(n.soft);
}

/** "/api/orders?x=1" from an absolute or relative URL. */
export function pathOf(url) {
  try {
    const u = new URL(url, 'http://x');
    return u.pathname + u.search;
  } catch {
    return String(url || '');
  }
}
