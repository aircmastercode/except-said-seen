// The app map: what a codebase says about the app, indexed so a mismatch seen at runtime
// can be traced back to the lines most likely responsible.
//
// Said vs Seen gets a third column here - Coded:
//   aliasOf(element)   names the source uses for an element (function, file, variable)
//   lookup(target)     does the source define something by that name, even if it never rendered?
//   suspects(check)    for a mismatch: where the element gets its value or state, where the
//                      wrong message comes from, where the failing request is handled, and
//                      where an exception was thrown - each with a code excerpt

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
    for (const f of list) { if (f.line <= line) best = f; else break; }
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
  suspects(check) {
    const v = check.verdict;
    const e = check.expectation;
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
      if (!d) continue;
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
    if (instead && instead.text) shown.push(instead.text);
    if ((e.kind === 'exists' || e.kind === 'outcome') && el && el.text) shown.push(el.text);
    for (const text of shown) {
      for (const s of this.findString(text).slice(0, 3)) add(s.file, s.line, 85, `this is where "${text.slice(0, 60)}" is shown`);
    }

    // 4. The failing request: who handles it, where its error text comes from, who sent it.
    const reqs = [...((v.related && v.related.requests) || []), ...(v.requests || [])];
    for (const r of reqs.slice(0, 3)) {
      const urlPath = r.url || '';
      const route = this.routeFor(r.method, urlPath);
      if (route) add(route.file, route.line, 52, `${r.method || 'GET'} ${urlPath.split('?')[0]} is handled here`);
      let message = null;
      try { const body = JSON.parse(r.resBody || ''); message = body && (body.error || body.message || body.detail); } catch { message = null; }
      if (typeof message === 'string') for (const s of this.findString(message).slice(0, 2)) add(s.file, s.line, 66, `the server answers ${r.status} with this message`);
      for (const c of this.callSites(urlPath).slice(0, 2)) add(c.file, c.line, 44, 'the request is sent from here');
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
        for (let i = start - 2; i >= 0 && i >= start - 5; i--) {
          const m = /^\s*(?:\/\/|#|\*|\/\*+|<!--)\s?(.*?)(?:\*\/|-->)?\s*$/.exec(lines[i]);
          if (!m || !m[1].trim()) break;
          comment.unshift(m[1].trim());
        }
        const text = comment.join(' ');
        if (text.length >= 16 && !/eslint|prettier|@ts-|todo/i.test(text)) push(`"${text}"`, s.file, start - comment.length);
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
    for (const [text] of this.strings) if (text.length <= 40) bump(text, 1);
    return [...count.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, limit).map(([w]) => w);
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
        stateChanges: r.mutations.length, assertions: r.assertions.length
      },
      routes: r.routes.slice(0, 60).map((x) => ({ type: x.type, method: x.method, path: x.path, file: x.file, line: x.line })),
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
  const rx = /((?:https?:\/\/|\/)[^\s()'"<>]+?\.(?:m?js|jsx|tsx?|vue|svelte)(?:\?[^\s:()]*)?):(\d+)(?::\d+)?/g;
  let m;
  while ((m = rx.exec(String(stack || '')))) out.push({ url: m[1], line: Number(m[2]) });
  return out;
}
