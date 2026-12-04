// The app map: what a codebase says about the app, indexed so a mismatch seen at runtime
// can be traced back to the lines most likely responsible.
//
// Said vs Seen gets a third column here - Coded:
//   aliasOf(element)   names the source uses for an element (function, file, variable)
//   lookup(target)     does the source define something by that name, even if it never rendered?
//   suspects(check)    for a mismatch: where the element gets its value or state, where the
//                      wrong message comes from, where the failing request is handled, and
//                      where an exception was thrown - each with a code excerpt
//
// For a backend the same questions have other answers: which handler answered the request,
// which line puts that field in the response, where the call to another service is made, and
// where the text or the channel it was sent came from.

import path from 'node:path';
import crypto from 'node:crypto';
import { extract } from './extract.js';

const STOP = new Set(['the', 'and', 'your', 'you', 'not', 'for', 'with', 'this', 'that', 'from', 'are', 'was', 'has', 'have', 'our', 'out', 'all', 'can', 'could', 'yet', 'too', 'far', 'much', 'something', 'nothing', 'each', 'into', 'its', 'their', 'there', 'here', 'what', 'when', 'will', 'please', 'just', 'now', 'way']);
const GENERIC = new Set(['render', 'draw', 'view', 'app', 'index', 'main', 'js', 'ts', 'handle', 'handler', 'update', 'refresh', 'get', 'set',
  'on', 'use', 'create', 'make', 'build', 'show', 'init', 'component', 'page', 'container', 'wrapper', 'src', 'public', 'lib', 'utils',
  'util', 'helpers', 'ui', 'api', 'store', 'state', 'ctx', 'el', 'root', 'node', 'item', 'element', 'data', 'value', 'default', 'export']);

const words = (s) => String(s || '').replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
const stemLite = (w) => (w.length > 3 && /s$/.test(w) && !/ss$/.test(w) ? w.slice(0, -1) : w);
const norm = (s) => String(s || '').toLowerCase().replace(/\s+/g, ' ').trim();

const PROPS_FOR = {
  disabled: ['disabled'], enabled: ['disabled'], checked: ['checked'], unchecked: ['checked'], selected: ['selected', 'class'],
  empty: ['value', 'textContent', 'innerHTML'], filled: ['value', 'textContent', 'innerHTML'], required: ['required'], readonly: ['readOnly']
};
const TEXT_PROPS = ['textContent', 'innerText', 'innerHTML', 'value'];
const SHOW_PROPS = ['hidden', 'class', 'className', 'innerHTML', 'textContent'];

export class AppMap {
  /**
   * @param {{ path: string, content: string }[]} files
   * @param {{ name: string, source: object }} meta
   */
  constructor(files, meta = {}) {
    this.name = meta.name || 'source';
    this.source = meta.source || { type: 'local' };
    this.scannedAt = Date.now();
    this.files = new Map(files.map((f) => [f.path, f.content.split('\n')]));
    this.id = crypto.createHash('sha1').update(files.map((f) => `${f.path}:${f.content.length}`).join('|') + this.name).digest('hex').slice(0, 10);
    const rec = extract(files);
    this.rec = rec;

    // Merge loose test ids (seen in helpers, template strings) with the elements found structurally.
    const seen = new Set(rec.elements.filter((e) => e.attrs.testid).map((e) => `${e.file}:${e.line}:${e.attrs.testid}`));
    for (const t of rec.looseTestids) {
      const key = `${t.file}:${t.line}:${t.value}`;
      if (seen.has(key)) continue;
      seen.add(key);
      rec.elements.push({ tag: null, attrs: { testid: t.value, testidAttr: t.attr }, flags: {}, dynamic: t.dynamic || t.value.includes('*'), file: t.file, line: t.line });
    }

    this.functions = new Map();
    for (const f of rec.functions) {
      if (!this.functions.has(f.name)) this.functions.set(f.name, []);
      this.functions.get(f.name).push(f);
    }
    this.fnByFile = new Map();
    for (const f of rec.functions) {
      if (!this.fnByFile.has(f.file)) this.fnByFile.set(f.file, []);
      this.fnByFile.get(f.file).push(f);
    }
    for (const e of rec.elements) e.fn = this.fnAt(e.file, e.line);

    this.strings = new Map();
    for (const s of rec.strings) {
      const k = norm(s.text);
      if (!this.strings.has(k)) this.strings.set(k, []);
      this.strings.get(k).push(s);
    }
    this.idents = new Map();
    for (const s of rec.idents) {
      if (!this.idents.has(s.value)) this.idents.set(s.value, []);
      this.idents.get(s.value).push(s);
    }
  }

  // ---- lookups ------------------------------------------------------------

  fnAt(file, line) {
    const list = this.fnByFile.get(file);
    if (!list) return null;
    let best = null;
    for (const f of list) {
      if (f.line > line) break;
      // A one-line function is the function of its own line only.
      if (!f.oneLine || f.line === line) best = f;
    }
    return best ? best.name : null;
  }

  /** Source elements that correspond to a runtime element (by test id or id). */
  elementsFor(desc) {
    if (!desc) return [];
    const out = [];
    for (const e of this.rec.elements) {
      if (desc.testid && e.attrs.testid && matchPattern(e.attrs.testid, desc.testid)) out.push(e);
      else if (desc.id && e.attrs.id && matchPattern(e.attrs.id, desc.id)) out.push(e);
    }
    return out;
  }

  /** Places where an identifier-like string (a test id, an id) is written. */
  literal(value) {
    return (this.idents.get(value) || []).filter((x) => !x.test);
  }

  /** Assignments that change `props` of the element identified by `desc`. */
  mutationsFor(desc, props) {
    const out = [];
    if (!desc) return out;
    const keys = [desc.testid, desc.id].filter(Boolean);
    if (!keys.length) return out;
    for (const m of this.rec.mutations) {
      if (props && !props.includes(m.prop)) continue;
      let hit = false;
      if (m.selector && keys.some((k) => m.selector.includes(k))) hit = true;
      if (!hit && m.varName) {
        const bound = this.rec.bindings.get(m.file)?.get(m.varName);
        if (bound && keys.some((k) => (bound.attrs.testid && matchPattern(bound.attrs.testid, k)) || (bound.attrs.id && matchPattern(bound.attrs.id, k)))) hit = true;
        if (!hit) {
          const sv = this.rec.selectorVars.find((v) => v.file === m.file && v.varName === m.varName && v.line <= m.line);
          if (sv && keys.some((k) => sv.selector.includes(k))) hit = true;
        }
      }
      if (hit) out.push(m);
    }
    return out;
  }

  /** Function definitions for the calls on a line, preferring the same file. */
  calleesOf(file, line) {
    const src = (this.files.get(file) || [])[line - 1] || '';
    return this.calleesIn(src, file);
  }

  calleesIn(src, file) {
    const out = [];
    const rx = /([A-Za-z_$][\w$]*)\s*\(/g;
    let m;
    const seen = new Set();
    while ((m = rx.exec(src))) {
      const name = m[1];
      if (seen.has(name)) continue;
      seen.add(name);
      const defs = this.functions.get(name);
      if (!defs || defs.length > 3) continue;
      const def = defs.find((d) => d.file === file) || defs[0];
      if (def.file === file && src.includes(`function ${name}`)) continue;
      out.push(def);
    }
    return out;
  }

  /** The lines of a function's body (bounded). */
  bodyOf(def, max = 14) {
    const lines = this.files.get(def.file) || [];
    const out = [];
    let depth = 0;
    let started = false;
    for (let i = def.line - 1; i < lines.length && out.length < max; i++) {
      out.push(i + 1);
      for (const ch of lines[i]) { if (ch === '{') { depth++; started = true; } else if (ch === '}') depth--; }
      if (started && depth <= 0) break;
      if (!started && i > def.line + 1) break;
    }
    return out;
  }

  findString(text) {
    const key = norm(text);
    if (key.length < 3) return [];
    const exact = (this.strings.get(key) || []).filter((s) => !s.test);
    if (exact.length) return exact;
    // Templates and partial matches: "Sorry, we do not deliver to *"
    const out = [];
    for (const [k, list] of this.strings) {
      if (k.length < 8) continue;
      if (k.includes('*')) {
        const rx = new RegExp('^' + k.split('*').map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.+') + '$');
        if (rx.test(key)) out.push(...list.filter((s) => !s.test));
      } else if (key.includes(k) && k.length >= Math.min(24, key.length * 0.6)) out.push(...list.filter((s) => !s.test));
    }
    return out;
  }

  routeFor(method, urlPath) {
    const clean = String(urlPath || '').split('?')[0];
    const segs = clean.split('/').filter(Boolean);
    let best = null;
    for (const r of this.rec.routes) {
      if (r.type !== 'api') continue;
      if (r.method !== 'ANY' && method && r.method !== String(method).toUpperCase()) continue;
      const rs = r.path.split('/').filter(Boolean);
      if (!rs.length || rs.length > segs.length) continue;
      // Match the route against the tail of the request path (apps are often mounted under a prefix).
      const tail = segs.slice(segs.length - rs.length);
      const ok = rs.every((p, i) => p === tail[i] || /^[:{*[]|\(/.test(p) || /^\[?\\?d/.test(p));
      if (ok && (!best || rs.length > best.len)) best = { r, len: rs.length };
    }
    return best ? best.r : null;
  }

  callSites(urlPath) {
    const clean = String(urlPath || '').split('?')[0];
    const out = [];
    for (const c of this.rec.apiCalls) {
      const p = c.path.replace(/^\.?\//, '').split('?')[0];
      if (!p || p === '*') continue;
      const rx = new RegExp(p.split('*').map((x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('[^/]+') + '$');
      if (rx.test(clean)) out.push(c);
    }
    return out;
  }

  /** Map a script URL from a stack trace to a source file (by the longest matching path tail). */
  fileForUrl(url) {
    let p;
    try { p = new URL(url, 'http://x').pathname; } catch { p = String(url); }
    const segs = p.split('/').filter(Boolean);
    let best = null;
    for (const file of this.files.keys()) {
      const fs = file.split('/');
      let n = 0;
      while (n < fs.length && n < segs.length && fs[fs.length - 1 - n] === segs[segs.length - 1 - n]) n++;
      if (n > 0 && (!best || n > best.n)) best = { file, n };
    }
    return best ? best.file : null;
  }

  /** Is this file part of the product, rather than its tests? */
  isSource(file) {
    return !/(?:^|\/)(?:tests?|__tests__|e2e|cypress|specs?|playwright|fixtures?|mocks?|__mocks__)\//.test(file) && !/\.(?:test|spec|cy)\.[cm]?[jt]sx?$/.test(file) && !/(?:^|\/)test_[\w-]+\.py$/.test(file);
  }

  /** Lines where a string is written as a literal: '#kitchen-orders', "chat.postMessage". Cached. */
  findLiteral(value, { anywhere = false } = {}) {
    const v = String(value || '');
    if (v.length < 3 || v.length > 120) return [];
    const key = `${anywhere ? '~' : '='}${v}`;
    if (!this._literals) this._literals = new Map();
    if (this._literals.has(key)) return this._literals.get(key);
    const out = [];
    const quoted = [`'${v}'`, `"${v}"`, `\`${v}\``];
    for (const [file, lines] of this.files) {
      if (!this.isSource(file)) continue;
      for (let i = 0; i < lines.length && out.length < 12; i++) {
        const line = lines[i];
        if (line.length > 1500 || !line.includes(v)) continue;
        if (anywhere ? /['"`]/.test(line) : quoted.some((q) => line.includes(q))) out.push({ file, line: i + 1 });
      }
      if (out.length >= 12) break;
    }
    if (this._literals.size > 2000) this._literals.clear();
    this._literals.set(key, out);
    return out;
  }

  /** The route that answers a request the tester sent. */
  handlerOf(method, urlPath) {
    const base = String(urlPath || '').split('?')[0];
    return this.routeFor(method, base) || this.routeFor(null, base);
  }

  /** The last line of the block a route's handler starts (bounded). */
  blockEnd(file, line, max = 160) {
    const lines = this.files.get(file) || [];
    let depth = 0;
    let started = false;
    for (let i = line - 1; i < lines.length && i < line - 1 + max; i++) {
      for (const ch of lines[i]) { if (ch === '{') { depth++; started = true; } else if (ch === '}') depth--; }
      if (started && depth <= 0) return i + 1;
    }
    return Math.min(lines.length, line - 1 + max);
  }

  /** Lines that put a field of that name into what is returned: `total: subtotal - discount`, "total": ..., total=... */
  keyLines(key, route) {
    const k = String(key || '').replace(/[^\w$]/g, '');
    if (!k || /^\d+$/.test(k)) return [];
    const rx = new RegExp(`(?:^|[\\s{,(\\['"])${k}['"]?\\s*[:=](?!=)|\\.${k}\\s*=(?!=)|\\[['"]${k}['"]\\]\\s*=(?!=)`);
    const out = [];
    const scan = (file, from, to, score) => {
      const lines = this.files.get(file) || [];
      for (let i = Math.max(0, from - 1); i < Math.min(lines.length, to) && out.length < 8; i++) {
        const line = lines[i];
        if (line.length > 600 || /^\s*(?:\/\/|#|\*|\/\*)/.test(line) || !rx.test(line)) continue;
        out.push({ file, line: i + 1, score });
      }
    };
    if (route) {
      scan(route.file, route.line, this.blockEnd(route.file, route.line), 88);              // inside the handler
      if (!out.length) scan(route.file, 1, Infinity, 70);                                    // elsewhere in its file
    }
    if (!out.length) {
      for (const file of this.files.keys()) {
        if (!this.isSource(file) || !/\.(?:[cm]?js|ts|py|rb|go|java|kt|cs|php|rs|ex|exs)$/.test(file) || (route && file === route.file)) continue;
        scan(file, 1, Infinity, 56);
        if (out.length >= 4) break;
      }
    }
    return out;
  }

  /** Where a call to another service is made: by the tail of its address, or by a client library. */
  callLines(x) {
    let p = String((x && x.url) || '');
    try { p = new URL(p).pathname; } catch { /* a path already */ }
    const segs = p.split('/').filter((s) => s && !/^v\d+$/i.test(s) && !/^[\d-]+$/.test(s) && !/^[0-9a-f]{12,}$/i.test(s));
    const out = [];
    const seen = new Set();
    const add = (hit, score) => { const k = `${hit.file}:${hit.line}`; if (!seen.has(k)) { seen.add(k); out.push({ ...hit, score }); } };
    const tail = segs[segs.length - 1];
    if (tail && tail.length >= 4) {
      // "chat.postMessage" is also written chat_postMessage and chat.postMessage( in client libraries.
      for (const form of new Set([tail, tail.replace(/\./g, '_')])) for (const hit of this.findLiteral(form, { anywhere: true }).slice(0, 4)) add(hit, 84);
      for (const [file, lines] of this.files) {
        if (!this.isSource(file) || out.length >= 6) continue;
        for (let i = 0; i < lines.length && out.length < 6; i++) {
          if (lines[i].length < 600 && (lines[i].includes(`${tail}(`) || lines[i].includes(`${tail.replace(/\./g, '_')}(`))) add({ file, line: i + 1 }, 84);
        }
      }
    }
    // Failing that, any call recorded for the same service.
    if (!out.length && x && x.peer) {
      for (const o of this.rec.outbound) if (o.service && String(o.service).toLowerCase().startsWith(String(x.peer).toLowerCase()) && this.isSource(o.file)) add({ file: o.file, line: o.line }, 70);
    }
    // A route in this repo that answers the same path is a stand-in for the other service, not the caller.
    return out.filter((hit) => !this.rec.routes.some((r) => r.file === hit.file && r.line === hit.line)).slice(0, 4);
  }

  excerpt(file, line, before = 2, after = 2) {
    const lines = this.files.get(file);
    if (!lines) return '';
    const from = Math.max(1, line - before);
    const to = Math.min(lines.length, line + after);
    const width = String(to).length;
    const out = [];
    for (let n = from; n <= to; n++) out.push(`${n === line ? '>' : ' '} ${String(n).padStart(width)} | ${lines[n - 1].replace(/\t/g, '  ').slice(0, 160)}`);
    return out.join('\n');
  }

  // ---- used by the engine ---------------------------------------------------

  /** Extra names for a runtime element, from the code around it. */
  aliasOf(desc) {
    const out = new Set();
    const add = (s) => { for (const w of words(s)) if (!GENERIC.has(w) && w.length > 2) out.add(w); };
    for (const e of this.elementsFor(desc)) {
      add(e.fn);
      add(e.varName);
      add(path.posix.basename(e.file).replace(/\.[^.]+$/, ''));
    }
    for (const m of this.mutationsFor(desc)) {
      add(m.fn);
      for (const def of this.calleesIn(m.expr, m.file)) add(def.name);
    }
    return [...out];
  }

  /** Does the source define an element the spoken phrase could mean? */
  lookup(target) {
    const want = (target.tokens || []).map(stemLite);
    if (!want.length) return null;
    for (const e of this.rec.elements) {
      for (const [kind, value] of [['data-testid', e.attrs.testid], ['id', e.attrs.id], ['aria-label', e.attrs.ariaLabel], ['text', e.text]]) {
        if (!value) continue;
        const have = words(value).map(stemLite);
        if (want.every((w) => have.includes(w)) && have.length <= want.length + 2) {
          return { where: `${e.file}:${e.line}`, file: e.file, line: e.line, what: kind === 'text' ? `"${value}"` : `${kind}="${value}"` };
        }
      }
    }
    return null;
  }

  /**
   * For a mismatch: the source lines most likely involved, best first.
   * @returns {{ suspects: object[], claims: object[] }}
   */
  suspects(check, analysis) {
    const v = check.verdict;
    const e = check.expectation;
    const exchanges = (analysis && analysis.wire && analysis.wire.exchanges) || [];
    const exchange = (id) => exchanges.find((x) => x.id === id) || null;
    // A mismatch about what was said points first at where the words are put together; one about
    // whether it arrived points first at where it was sent.
    const aboutWords = e.kind === 'text';
    const found = new Map();
    const add = (file, line, score, why) => {
      if (!file || !line || !this.files.has(file)) return;
      const key = `${file}:${line}`;
      const prev = found.get(key);
      if (!prev || prev.score < score) found.set(key, { file, line, score, why });
    };
    const el = v.element;
    const instead = v.instead;

    // 1. Exceptions: the stack trace names the line.
    const logs = [...((v.related && v.related.console) || []), ...(v.logs || [])];
    for (const l of logs) {
      for (const fr of framesOf(`${l.stack || ''}\n${l.text || ''}`).slice(0, 3)) {
        const file = this.fileForUrl(fr.url);
        if (file) add(file, fr.line, 100, 'an exception was thrown here');
      }
      if (l.source && l.line) { const file = this.fileForUrl(l.source); if (file) add(file, l.line, 100, 'an exception was thrown here'); }
    }

    // 2. Where the element's value or state is set, and what computes it.
    let props = TEXT_PROPS;
    if (e.kind === 'state') props = PROPS_FOR[e.op] || ['disabled', 'checked'];
    else if (e.kind === 'exists') props = SHOW_PROPS;
    const HELPER_FILE = /(?:^|\/)(?:ui|utils?|helpers?|common|shared|format(?:ters?)?|dom|lib)\.[a-z]+$/;
    const follow = (file, line, base) => {
      for (const def of this.calleesOf(file, line)) {
        // Shared helpers and small local wrappers next to the call are rarely where the logic is.
        const local = def.file === file && Math.abs(def.line - line) <= 15;
        const score = HELPER_FILE.test(def.file) ? base - 30 : local ? base - 25 : base;
        add(def.file, def.line, score, `\`${def.name}()\` is called to produce it`);
        for (const n of this.bodyOf(def)) {
          for (const inner of this.calleesOf(def.file, n)) if (inner.name !== def.name) add(inner.file, inner.line, score - 8, `\`${inner.name}()\` is used by \`${def.name}()\``);
        }
      }
    };
    for (const d of [el, e.kind === 'exists' ? instead : null]) {
      if (!d || d.wire) continue;
      for (const m of this.mutationsFor(d, props)) {
        add(m.file, m.line, /(?:^|\/)(?:ui|utils?|helpers?|common|shared|dom|lib)\.[a-z]+$/.test(m.file) ? 48 : 90, `this line sets \`${m.prop}\` on ${labelFor(d)}`);
        follow(m.file, m.line, 78);
      }
      for (const src of this.elementsFor(d)) {
        add(src.file, src.line, 55, `${labelFor(d)} is ${src.tag ? 'defined' : 'created or looked up'} here`);
        if (e.kind !== 'state') follow(src.file, src.line, 72);
      }
      for (const key of [d.testid, d.id].filter(Boolean)) {
        for (const lit of this.literal(key).slice(0, 4)) {
          add(lit.file, lit.line, 58, `${labelFor(d)} is created or looked up here`);
          if (e.kind !== 'state') follow(lit.file, lit.line, 74);
        }
      }
    }

    // 3. Where the message that was actually shown comes from.
    const shown = [];
    // (What a service sent or answered is traced further down, where it is known which it was.)
    if (instead && instead.text && !instead.wire) shown.push(instead.text);
    if ((e.kind === 'exists' || e.kind === 'outcome') && el && el.text && !el.wire) shown.push(el.text);
    for (const text of shown) {
      for (const s of this.findString(text).slice(0, 3)) add(s.file, s.line, 85, `this is where "${text.slice(0, 60)}" is shown`);
    }

    // 4. The failing request: who handles it, where its error text comes from, who sent it.
    const reqs = [...((v.related && v.related.requests) || []), ...(v.requests || [])];
    for (const r of reqs.slice(0, 3)) {
      const urlPath = r.url || '';
      // A call the service made to something else is answered there, not in this repository.
      if (r.dir === 'out') { this.callSuspects(r, add, aboutWords); continue; }
      const route = this.routeFor(r.method, urlPath);
      if (route) add(route.file, route.line, 52, `${r.method || 'GET'} ${urlPath.split('?')[0]} is handled here`);
      let message = null;
      try { const body = JSON.parse(r.resBody || ''); message = body && (body.error || body.message || body.detail); } catch { message = null; }
      if (typeof message === 'string') for (const s of this.findString(message).slice(0, 2)) add(s.file, s.line, 66, `the server answers ${r.status} with this message`);
      // (In a recording of the service alone, the tester sent the request, not the front end.)
      if (!(analysis && analysis.surface === 'wire')) for (const c of this.callSites(urlPath).slice(0, 2)) add(c.file, c.line, 44, 'the request is sent from here');
    }

    // 5. A recorded service: the handler that answered, the line that sets the field, the place
    //    the call is made, and where the words or the destination that were sent come from.
    for (const d of [el, instead]) {
      if (!d || !d.wire) continue;
      const x = exchange(d.wire.x);
      if (d.wire.dir === 'in') {
        const route = x ? this.handlerOf(x.method, x.url) : null;
        if (route) add(route.file, route.line, 60, `${x.method} ${String(x.url).split('?')[0]} is handled here`);
        const key = /^(?:field|item|object|list)$/.test(d.tag || '') ? String(d.path || '').split(/[.[\]]/).filter((p) => p && !/^\d+$/.test(p)).pop() : null;
        if (key) {
          for (const hit of this.keyLines(key, route).slice(0, 3)) {
            add(hit.file, hit.line, hit.score, `this line sets \`${key}\` in what is returned`);
            follow(hit.file, hit.line, hit.score - 10);
          }
        }
        // The words of an error: where they are written.
        if (d.text && (d.wire.part === 'status' || /error|message|detail/i.test(String(d.path || '')))) {
          for (const s of this.findString(d.text).slice(0, 2)) add(s.file, s.line, 86, `this is where "${String(d.text).slice(0, 60)}" comes from`);
        }
      } else {
        if (x) this.callSuspects(x, add, aboutWords);
        // What was sent: the text, and where it was sent to.
        if (d.text && d.text.length >= 3 && /^(?:message|field)$/.test(d.tag || '')) {
          const hits = this.findString(d.text).slice(0, 2);
          for (const s of hits) { add(s.file, s.line, aboutWords ? 95 : 80, `this is where "${String(d.text).slice(0, 50)}" is put together`); follow(s.file, s.line, aboutWords ? 82 : 66); }
          if (!hits.length) for (const hit of this.findLiteral(d.text).slice(0, 2)) add(hit.file, hit.line, aboutWords ? 95 : 80, `"${String(d.text).slice(0, 50)}" is written here`);
        }
        if (d.to) for (const hit of this.findLiteral(d.to).slice(0, 2)) add(hit.file, hit.line, aboutWords ? 62 : 92, `"${d.to}" is where it is sent, and it is written here`);
      }
    }

    const ranked = [...found.values()].sort((a, b) => b.score - a.score || a.file.localeCompare(b.file) || a.line - b.line);
    // Keep one line per function-sized neighbourhood so the list is not five lines of one block.
    const kept = [];
    for (const s of ranked) {
      const near = kept.find((k) => k.file === s.file && Math.abs(k.line - s.line) <= 2);
      if (near) {
        // Two reasons pointing at the same few lines make one stronger suspect.
        if (s.why !== near.why && !near.also) near.also = `line ${s.line}: ${s.why}`;
        continue;
      }
      if (kept.length < 5) kept.push({ ...s });
    }
    const suspects = kept.map((s) => ({
      file: s.file, line: s.line, why: s.also ? `${s.why}; ${s.also}` : s.why, fn: this.fnAt(s.file, s.line) || undefined,
      excerpt: this.excerpt(s.file, s.line), lang: path.posix.extname(s.file).slice(1)
    }));

    return { suspects, claims: this.claims(kept, el) };
  }

  /** For a call to another service: where it is made, and where what it was sent is written. */
  callSuspects(x, add, aboutWords = false) {
    const tail = (() => { try { return new URL(x.url).pathname.split('/').filter(Boolean).pop(); } catch { return String(x.url || '').split('?')[0].split('/').filter(Boolean).pop(); } })();
    for (const hit of this.callLines(x)) add(hit.file, hit.line, hit.score, `the call to ${x.peer || 'the other service'}${tail ? ` (${tail})` : ''} is made here`);
    // When it was refused, what was sent is the first thing to look at: a channel, an id, an amount.
    if (!(x.soft || x.error || x.status >= 400) || !x.reqBody) return;
    let sent = null;
    try { sent = JSON.parse(x.reqBody); } catch { sent = null; }
    if (!sent || typeof sent !== 'object') return;
    for (const [k, val] of Object.entries(sent).slice(0, 12)) {
      if (typeof val !== 'string' || val.length < 3 || val.length > 80 || val === '•••') continue;
      for (const hit of this.findLiteral(val).slice(0, 2)) add(hit.file, hit.line, aboutWords ? 62 : 92, `\`${k}\` was sent as "${val}", which is written here`);
    }
  }

  /** What the code itself says should happen near the suspect lines: comments and constraints. */
  claims(suspects, el) {
    const out = [];
    const seen = new Set();
    const push = (text, file, line) => {
      const key = `${file}:${line}`;
      if (seen.has(key) || out.length >= 4) return;
      seen.add(key);
      out.push({ text, file, line });
    };
    for (const s of suspects.filter((x) => x.score >= 70).slice(0, 3)) {
      const lines = this.files.get(s.file) || [];
      // A comment directly above the line, or above the function that contains it.
      const starts = [s.line];
      const fnName = this.fnAt(s.file, s.line);
      const def = fnName && (this.fnByFile.get(s.file) || []).filter((f) => f.name === fnName && f.line <= s.line).pop();
      if (def && s.line - def.line <= 12) starts.push(def.line);
      for (const start of starts) {
        const comment = [];
        let first = start - 1;
        for (let i = start - 2; i >= 0 && i >= start - 9; i--) {
          const m = /^\s*(?:\/\/|#|\*|\/\*+|<!--)\s?(.*?)(?:\*\/|-->)?\s*$/.exec(lines[i]);
          if (!m) break;
          const said = m[1].trim();
          if (/^\s*\*\/\s*$/.test(lines[i]) || said === '/') continue;       // the end of a block comment
          if (!said) break;
          // "@param", "@returns": about the signature, not about what should happen.
          if (/^@\w+/.test(said)) { comment.length = 0; continue; }
          comment.unshift(said);
          first = i + 1;
        }
        const text = comment.join(' ');
        if (text.length >= 16 && !/eslint|prettier|@ts-|todo/i.test(text)) push(`"${text}"`, s.file, first);
      }
    }
    // Form constraints declared in the same file as the element.
    if (el) {
      const files = new Set(suspects.map((s) => s.file));
      for (const src of this.rec.elements) {
        if (!files.has(src.file)) continue;
        const flags = Object.entries(src.flags).filter(([k]) => /^(?:required|pattern|minlength|maxlength|min|max)$/.test(k));
        if (!flags.length) continue;
        const who = src.attrs.id || src.attrs.name || src.attrs.testid || src.tag || 'field';
        push(`\`${who === '*' ? 'each field' : who}\` is declared ${flags.map(([k, val]) => (val === true || val === '' ? k : `${k}=${String(val).replace(/^['"]|['"]$/g, '')}`)).join(', ')}`, src.file, src.line);
      }
    }
    return out;
  }

  /** Words this app uses, most characteristic first: a ready-made dictation dictionary. */
  vocabulary(limit = 60) {
    const count = new Map();
    const bump = (s, w) => { for (const t of words(s)) if (t.length > 2 && !/^\d+$/.test(t) && !GENERIC.has(t) && !STOP.has(t)) count.set(t, (count.get(t) || 0) + w); };
    for (const e of this.rec.elements) { bump(e.attrs.testid, 3); bump(e.attrs.id, 2); bump(e.attrs.ariaLabel, 2); bump(e.attrs.placeholder, 1); bump(e.text, 2); }
    for (const [text, where] of this.strings) if (text.length <= 40 && where.some((s) => !s.test)) bump(text, 1);
    for (const x of this.rec.routes) if (this.isSource(x.file)) bump(String(x.path).replace(/[:{}*]/g, ' '), 2);
    for (const o of this.rec.outbound) if (this.isSource(o.file)) { bump(o.service, 3); bump(o.noun, 1); bump(o.tail, 1); }
    return [...count.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, limit).map(([w]) => w);
  }

  /** The other services this code talks to, and where. */
  integrations() {
    const groups = new Map();
    for (const o of this.rec.outbound) {
      if (!this.isSource(o.file)) continue;
      // A base URL held in a variable names the service after the variable: chatUrl -> "chat service".
      const fromBase = o.base ? words(String(o.base).split('.').pop()).filter((w) => !/^(?:url|uri|base|host|endpoint|api|origin|addr|address|server|config|env|process|opts|options|settings)$/.test(w)).join(' ') : '';
      const name = o.service || (/chat\.|reactions\./.test(o.tail || '') ? 'Slack-style chat' : fromBase ? `${fromBase} service` : 'another service');
      const key = `${name}|${o.noun}`;
      if (!groups.has(key)) groups.set(key, { service: name, noun: o.noun, how: o.how, base: o.base, tail: o.tail, url: o.url, where: [] });
      const g = groups.get(key);
      if (g.where.length < 4) g.where.push({ file: o.file, line: o.line, fn: o.fn });
    }
    return [...groups.values()].slice(0, 24);
  }

  /** Configuration the service reads, and which of it says where another service lives. */
  environment() {
    const seen = new Map();
    for (const e of this.rec.env) {
      if (!this.isSource(e.file) || seen.has(e.name)) continue;
      seen.set(e.name, { name: e.name, file: e.file, line: e.line, address: /(?:^|_)(?:URL|URI|HOST|ENDPOINT|BASE|WEBHOOK|ORIGIN|SERVER|ADDR|ADDRESS)(?:_|$)/.test(e.name) && !/^(?:DATABASE|DB|REDIS|MONGO|POSTGRES|MYSQL|PUBLIC|APP|BASE|SITE|FRONTEND|CLIENT|NEXT_PUBLIC)_?/.test(e.name) || undefined });
    }
    return [...seen.values()].slice(0, 60);
  }

  summary() {
    const r = this.rec;
    return {
      id: this.id,
      name: this.name,
      source: this.source,
      scannedAt: this.scannedAt,
      stack: r.stack,
      stats: {
        files: this.files.size, elements: r.elements.length, testids: r.elements.filter((e) => e.attrs.testid).length,
        routes: r.routes.length, requests: r.apiCalls.length, functions: r.functions.length, strings: this.strings.size,
        stateChanges: r.mutations.length, assertions: r.assertions.length,
        endpoints: r.routes.filter((x) => x.type === 'api' && this.isSource(x.file)).length,
        handlers: r.routes.filter((x) => x.type === 'event').length,
        integrations: this.integrations().length, env: this.environment().length, logs: r.logs.length
      },
      routes: r.routes.filter((x) => this.isSource(x.file)).slice(0, 80).map((x) => ({ type: x.type, method: x.method, path: x.path, file: x.file, line: x.line, fn: x.fn || undefined })),
      integrations: this.integrations(),
      env: this.environment(),
      elements: r.elements.filter((e) => e.attrs.testid || e.attrs.id || e.attrs.ariaLabel).slice(0, 200).map((e) => ({
        tag: e.tag, testid: e.attrs.testid, id: e.attrs.id, label: e.attrs.ariaLabel || e.text, file: e.file, line: e.line, fn: e.fn,
        flags: Object.keys(e.flags)
      })),
      requests: r.apiCalls.slice(0, 60).map((x) => ({ method: x.method, path: x.path, file: x.file, line: x.line })),
      vocabulary: this.vocabulary()
    };
  }
}

function matchPattern(pattern, value) {
  if (pattern === value) return true;
  if (!pattern.includes('*')) return false;
  if (pattern.replace(/\*/g, '').length < 2) return false;
  const rx = new RegExp('^' + pattern.split('*').map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.+') + '$');
  return rx.test(value);
}

function labelFor(d) {
  if (d.testid) return `\`${d.testid}\``;
  if (d.id) return `\`#${d.id}\``;
  return d.label || 'the element';
}

/** "at fn (http://host/path/file.js:12:5)" and "fn@http://host/file.js:12:5" */
function framesOf(stack) {
  const out = [];
  const text = String(stack || '');
  // JavaScript (browser and Node), Go, Ruby, PHP, Rust, C#: path/to/file.ext:line
  const rx = /((?:https?:\/\/|file:\/\/|[A-Za-z]:\\|\.{0,2}\/)?[^\s()'"<>:]+?\.(?:[cm]?js|jsx|tsx?|vue|svelte|go|rb|php|rs|cs|ex|exs|kt|scala)(?:\?[^\s:()]*)?):(\d+)(?::\d+)?/g;
  let m;
  while ((m = rx.exec(text))) out.push({ url: m[1], line: Number(m[2]) });
  // Python: File "/app/orders.py", line 42, in create
  const py = /File "([^"]+\.py)", line (\d+)/g;
  while ((m = py.exec(text))) out.push({ url: m[1], line: Number(m[2]) });
  // PHP: #0 /var/www/app/Orders.php(42): App\Orders->place()
  const php = /([^\s()'"]+\.php)\((\d+)\)/g;
  while ((m = php.exec(text))) out.push({ url: m[1], line: Number(m[2]) });
  // Java and Kotlin: at com.shop.OrderService.place(OrderService.java:42)
  const jv = /\(([\w$]+\.(?:java|kt)):(\d+)\)/g;
  while ((m = jv.exec(text))) out.push({ url: m[1], line: Number(m[2]) });
  // The innermost frame of the project comes first; library frames lead nowhere in this repository.
  return out.filter((f) => !/node_modules|site-packages|\/usr\/lib|node:internal|<anonymous>|\/gems\//.test(f.url));
}
