// Static extraction: read source files and pull out the things a tester talks about and a
// developer needs to find - elements, the text users see, routes, requests, and the functions
// that set values on the page.
//
// It is deliberately lexical (regular expressions and small scanners, no parser), so it works
// across frameworks and languages and never fails on syntax it has not seen. The price is
// approximation, which is acceptable: X-ray results are hints attached to verdicts, never verdicts.

import path from 'node:path';
import { serviceOf, describeCall } from '../../engine/services.js';

const TEST_ATTRS = ['data-testid', 'data-test-id', 'data-test', 'data-cy', 'data-qa', 'data-e2e'];
const MARKUP_EXT = new Set(['.html', '.htm', '.vue', '.svelte', '.jsx', '.tsx', '.astro', '.ejs', '.hbs', '.handlebars', '.mustache',
  '.erb', '.php', '.twig', '.jinja', '.jinja2', '.j2', '.njk', '.liquid', '.cshtml', '.razor', '.js', '.mjs', '.ts']);
const SCRIPT_EXT = new Set(['.js', '.mjs', '.cjs', '.ts', '.jsx', '.tsx', '.vue', '.svelte', '.astro']);
const KEYWORDS = new Set(['if', 'for', 'while', 'switch', 'catch', 'function', 'return', 'typeof', 'new', 'await', 'async', 'else', 'do',
  'try', 'throw', 'delete', 'void', 'in', 'of', 'instanceof', 'super', 'import', 'export', 'require', 'String', 'Number', 'Boolean',
  'Array', 'Object', 'Math', 'JSON', 'Date', 'Promise', 'parseInt', 'parseFloat', 'isNaN', 'Symbol', 'Map', 'Set', 'RegExp', 'Error',
  'console', 'document', 'window', 'setTimeout', 'clearTimeout', 'setInterval', 'fetch', 'h', 'map', 'filter', 'reduce', 'find',
  'forEach', 'some', 'every', 'includes', 'push', 'join', 'slice', 'replace', 'trim', 'test', 'exec', 'then', 'catch', 'get', 'set',
  'has', 'add', 'querySelector', 'querySelectorAll', 'getElementById', 'addEventListener', 'append', 'remove', 'toString', 'call',
  'apply', 'bind', 'keys', 'values', 'entries', 'min', 'max', 'round', 'floor', 'ceil', 'abs', 'log', 'error', 'warn', 'json',
  'text', 'closest', 'setAttribute', 'removeAttribute', 'replaceChildren', 'createElement', 'preventDefault', 'stopPropagation',
  'toLowerCase', 'toUpperCase', 'startsWith', 'endsWith', 'split', 'concat', 'indexOf', 'toFixed', 'toLocaleString', 'print', 'len',
  'str', 'int', 'range', 'dict', 'list', 'super', 'self', 'def', 'class', 'and', 'or', 'not', 'elif', 'with', 'assert', 'lambda']);

const isTestFile = (p) => /(?:^|\/)(?:tests?|__tests__|e2e|cypress|specs?|playwright)\//.test(p) || /\.(?:test|spec|cy)\.[cm]?[jt]sx?$/.test(p) || /(?:^|\/)test_[\w-]+\.py$/.test(p);

/** Line number (1-based) of a character offset. */
function lineIndex(content) {
  const starts = [0];
  for (let i = 0; i < content.length; i++) if (content.charCodeAt(i) === 10) starts.push(i + 1);
  return (offset) => {
    let lo = 0;
    let hi = starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (starts[mid] <= offset) lo = mid; else hi = mid - 1;
    }
    return lo + 1;
  };
}

/** Find the end of a bracketed region starting at `open` (index of the opening bracket). */
function matchBracket(src, open, limit = 4000) {
  const pairs = { '{': '}', '(': ')', '[': ']' };
  const close = pairs[src[open]];
  let depth = 0;
  let quote = null;
  const end = Math.min(src.length, open + limit);
  for (let i = open; i < end; i++) {
    const ch = src[i];
    if (quote) {
      if (ch === '\\') { i++; continue; }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') { quote = ch; continue; }
    if (ch === src[open]) depth++;
    else if (ch === close) { depth--; if (depth === 0) return i; }
  }
  return -1;
}

const dynamic = (value) => String(value).replace(/\$\{[^}]*\}/g, '*').replace(/\{\{[^}]*\}\}/g, '*').replace(/<%=?[^%]*%>/g, '*').replace(/\*+/g, '*');

const ATTR_KEY = {
  'data-testid': 'testid', 'data-test-id': 'testid', 'data-test': 'testid', 'data-cy': 'testid', 'data-qa': 'testid', 'data-e2e': 'testid',
  testid: 'testid', testId: 'testid', dataTestId: 'testid', 'data-testId': 'testid',
  id: 'id', name: 'name', 'aria-label': 'ariaLabel', ariaLabel: 'ariaLabel', placeholder: 'placeholder', role: 'role',
  class: 'cls', className: 'cls', for: 'htmlFor', htmlFor: 'htmlFor', type: 'type', href: 'href', to: 'href', title: 'title', alt: 'alt', value: 'value'
};
const FLAG_KEY = new Set(['required', 'disabled', 'readonly', 'readOnly', 'minlength', 'minLength', 'maxlength', 'maxLength', 'pattern', 'min', 'max', 'novalidate', 'noValidate', 'checked', 'hidden']);

function makeElement(tag, raw, file, line) {
  const attrs = {};
  const flags = {};
  let dyn = false;
  for (const [key, value] of raw) {
    if (FLAG_KEY.has(key)) { flags[key.toLowerCase()] = value === undefined || value === '' ? true : value; continue; }
    const k = ATTR_KEY[key];
    if (!k || value === undefined || value === true) continue;
    let v = String(value).trim();
    if (!v || v.length > 160) continue;
    if (/[$*{<]/.test(v)) { v = dynamic(v); dyn = true; }
    if (k === 'testid' && !attrs.testidAttr) attrs.testidAttr = TEST_ATTRS.includes(key) ? key : 'data-testid';
    attrs[k] = v;
  }
  return { tag, attrs, flags, dynamic: dyn, file, line };
}

const interesting = (el) => Boolean(el.attrs.testid || el.attrs.id || el.attrs.ariaLabel || el.attrs.placeholder || el.attrs.name || el.attrs.htmlFor ||
  (el.text && /^(?:button|a|label|h[1-6]|option|legend|summary|th)$/.test(el.tag || '')) || Object.keys(el.flags).length);

/** <tag attr="..."> in markup and JSX. */
function scanTags(content, file, toLine, out) {
  const rx = /<([A-Za-z][\w.-]*)(?=[\s/>])/g;
  let m;
  while ((m = rx.exec(content))) {
    const start = m.index;
    // Walk to the closing ">" of this tag, respecting quotes and JSX braces.
    let i = start + m[0].length;
    let quote = null;
    let depth = 0;
    let end = -1;
    const limit = Math.min(content.length, start + 2500);
    for (; i < limit; i++) {
      const ch = content[i];
      if (quote) { if (ch === quote) quote = null; continue; }
      if (ch === '"' || ch === "'" || ch === '`') { quote = ch; continue; }
      if (ch === '{') depth++;
      else if (ch === '}') depth = Math.max(0, depth - 1);
      else if (ch === '>' && depth === 0) { if (content[i - 1] === '=') continue; end = i; break; }
      else if (ch === '<' && depth === 0) break;
    }
    if (end === -1) continue;
    const body = content.slice(start + m[0].length, end);
    if (!/[=\s]/.test(body) && body.trim() && body.trim() !== '/') continue;
    const raw = [];
    const arx = /([:@#]?[A-Za-z_][\w:.-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|\{\s*`([^`]*)`\s*\}|\{\s*"([^"]*)"\s*\}|\{\s*'([^']*)'\s*\}|\{([^{}]*(?:\{[^{}]*\}[^{}]*)*)\}|([^\s"'<>=`]+)))?/g;
    let a;
    while ((a = arx.exec(body))) {
      let key = a[1].replace(/^[:@#]/, '').replace(/^v-bind:/, '');
      if (key.startsWith('bind:') || key.startsWith('on')) continue;
      const literal = a[2] ?? a[3] ?? a[4] ?? a[5] ?? a[6] ?? a[8];
      const expr = a[7];
      if (literal !== undefined) raw.push([key, literal]);
      else if (expr !== undefined) raw.push([key, FLAG_KEY.has(key) ? expr.trim() : (/^['"`]/.test(expr.trim()) ? expr.trim().slice(1, -1) : '*')]);
      else raw.push([key, undefined]);
    }
    const tag = m[1].toLowerCase();
    const el = makeElement(tag, raw, file, toLine(start));
    // Static text directly inside the tag.
    const after = content.slice(end + 1, end + 160);
    const text = /^\s*([^<>{}\n]{1,120}?)\s*(?:<|\{|$)/.exec(after);
    if (text && /[A-Za-z]/.test(text[1])) el.text = text[1].trim();
    if (interesting(el)) out.push(el);
  }
}

/** h('button', { 'data-testid': 'x' }, 'Label') and friends. */
function scanHyperscript(content, file, toLine, out, bindings) {
  const rx = /(?:\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*)?(?:\bh|\bcreateElement|React\.createElement|\b_?jsxs?|\bel)\(\s*(['"])([a-z][a-z0-9-]*)\2\s*,\s*\{/g;
  let m;
  while ((m = rx.exec(content))) {
    const open = m.index + m[0].length - 1;
    const close = matchBracket(content, open);
    if (close === -1) continue;
    const obj = content.slice(open + 1, close);
    const raw = [];
    const prx = /(?:(['"])([\w:-]+)\1|([A-Za-z_$][\w$]*))\s*:\s*(?:(['"])((?:\\.|(?!\4)[^\\])*)\4|`((?:\\.|[^`\\])*)`|(true|false)\b|([^,}\n]+))/g;
    let p;
    while ((p = prx.exec(obj))) {
      const key = p[2] || p[3];
      const value = p[5] ?? p[6] ?? (p[7] !== undefined ? (p[7] === 'true' ? true : undefined) : (FLAG_KEY.has(key) ? p[8].trim() : (ATTR_KEY[key] ? '*' : undefined)));
      if (p[7] === 'true' || FLAG_KEY.has(key)) raw.push([key, p[7] === 'true' ? '' : value]);
      else raw.push([key, value]);
    }
    // Shorthand properties: { id, name: id }
    const short = /(?:^|,)\s*(id|name|placeholder|role|type)\s*(?=,|$)/g;
    let s;
    while ((s = short.exec(obj))) raw.push([s[1], '*']);
    const line = toLine(m.index);
    const el = makeElement(m[3], raw, file, line);
    const child = /^\s*,\s*(['"])((?:\\.|(?!\1)[^\\\n]){1,120})\1/.exec(content.slice(close + 1, close + 200));
    if (child && /[A-Za-z]/.test(child[2])) el.text = child[2];
    if (m[1]) { el.varName = m[1]; bindings.set(m[1], el); }
    if (el.attrs.testid === '*') delete el.attrs.testid;
    if (interesting(el)) out.push(el);
  }
}

const UI_TEXT = (s) => s.length >= 3 && s.length <= 160 && /[A-Za-z]{2}/.test(s) && (/\s/.test(s.trim()) || /^[A-Z][a-z]{2,}[!?.…]?$/.test(s)) &&
  !/^[./#@~]|^https?:|^\s*$|[{}<>;]|=>|^\w+\/[\w/]+$|^[\w-]+(?:\.[\w-]+)+$|^\s*(?:import|export|return|const|let|var|function)\b/.test(s) &&
  !/^(?:use strict|utf-?8|text\/|application\/|content-type|no-store|keep-alive)/i.test(s);

/** One pass over the lines of a file for everything that is line-local. */
function scanLines(lines, file, ext, rec, ctx = {}) {
  const script = SCRIPT_EXT.has(ext);
  const test = isTestFile(file);
  let fn = null;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.length > 1500) continue;
    const no = i + 1;

    // Function and class declarations (for "which function is this in" and for following calls).
    let d = /^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)\s*\(/.exec(line) ||
      /^\s*(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?(?:function\b|\([^)]*\)\s*(?::\s*[\w<>[\]| ]+)?\s*=>|[A-Za-z_$][\w$]*\s*=>)/.exec(line) ||
      /^\s*(?:export\s+)?(?:default\s+)?(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)/.exec(line) ||
      /^\s*(?:async\s+)?def\s+([A-Za-z_]\w*)\s*\(/.exec(line) ||
      /^\s*(?:public|private|protected|static|async|\s)*([A-Za-z_$][\w$]*)\s*\([^)]*\)\s*(?::\s*[\w<>[\]| ]+)?\s*\{\s*$/.exec(line);
    if (d && !KEYWORDS.has(d[1])) {
      // `const pct = (n) => n / 100;` begins and ends here: the lines after it are not inside it.
      const oneLine = /=>/.test(line) && /[;)\]]\s*$/.test(line) && !/\{\s*$/.test(line) && (line.split('{').length === line.split('}').length);
      if (!oneLine) fn = d[1];
      rec.functions.push({ name: d[1], file, line: no, indent: line.search(/\S/), oneLine: oneLine || undefined });
    } else {
      // `return async function handle(req, res) {`, `handler: async (req, res) => {`
      const inner = /\b(?:return|=|:|\()\s*(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)\s*\(/.exec(line);
      if (inner && !KEYWORDS.has(inner[1]) && /\{\s*$/.test(line)) { fn = inner[1]; rec.functions.push({ name: inner[1], file, line: no, indent: line.search(/\S/) }); }
    }

    // Test ids written anywhere (object literals, template strings, helper calls).
    const trx = /(data-testid|data-test-id|data-test|data-cy|data-qa|data-e2e)['"]?\s*[:=]\s*\{?\s*(['"`])((?:(?!\2).){1,120})\2/g;
    let t;
    // Selectors inside test files point at elements; they do not define them.
    while (!test && (t = trx.exec(line))) rec.looseTestids.push({ attr: t[1], value: dynamic(t[3]), dynamic: /\$\{|\{\{/.test(t[3]), file, line: no, fn });

    // String literals: UI text, and identifier-like strings (test ids passed through helpers).
    const srx = /(['"`])((?:\\.|(?!\1)[^\\\n])*)\1/g;
    let s;
    while ((s = srx.exec(line))) {
      const value = s[2];
      if (/^[A-Za-z][\w:-]{1,60}$/.test(value) && /[-_]/.test(value)) rec.idents.push({ value, file, line: no, fn, test });
      const text = s[1] === '`' ? dynamic(value) : value.replace(/\\(['"`])/g, '$1');
      if (UI_TEXT(text)) rec.strings.push({ text, file, line: no, fn, test });
    }
    // Text between tags on one line: >Add to cart<
    const mrx = />\s*([^<>{}=;]{3,120}?)\s*</g;
    let mt;
    while ((mt = mrx.exec(line))) if (UI_TEXT(mt[1]) && !/[()]/.test(mt[1])) rec.strings.push({ text: mt[1].trim(), file, line: no, fn, test });

    if (test) {
      if (/\b(?:expect|assert\w*|should)\s*\(|\.should\(|\.to(?:Be|Have|Equal|Contain|Match)\w*\(/.test(line)) rec.assertions.push({ text: line.trim().slice(0, 220), file, line: no });
      continue;
    }

    // Requests made by the client.
    let c = /\bfetch\(\s*(?:[\w$.]+\()?\s*(['"`])([^'"`]+)\1/.exec(line) || /\b(?:axios|http|api|client|request|ky|\$)\.(get|post|put|patch|delete|ajax)\(\s*(?:[\w$.]+\()?\s*(['"`])([^'"`]+)\2/i.exec(line);
    if (c) {
      const pathPart = dynamic(c[3] ?? c[2]);
      let method = c[3] !== undefined && c[1] && /^(?:get|post|put|patch|delete)$/i.test(c[1]) ? c[1].toUpperCase() : null;
      if (!method) {
        // Options may follow on the next lines, but only until this statement ends.
        let near = '';
        for (let k = i; k < Math.min(lines.length, i + 8); k++) {
          near += ' ' + lines[k];
          if (/;\s*$/.test(lines[k]) || (k > i && /^\s*$/.test(lines[k]))) break;
        }
        const mm = /method\s*:\s*['"](GET|POST|PUT|PATCH|DELETE)['"]/i.exec(near);
        method = mm ? mm[1].toUpperCase() : 'GET';
      }
      if (/[/\w]/.test(pathPart)) rec.apiCalls.push({ method, path: pathPart, file, line: no, fn });
    }

    // Routes served. A formatter often puts the path on a line of its own:
    //   router.get(
    //     '/articles/feed',
    let routeLine = line;
    if (/[.@:]\w+\(\s*$/.test(line) && /(?:get|post|put|patch|delete|all|route|mapping|handlefunc|handle)\(\s*$/i.test(line)) {
      const next = (lines[i + 1] || '').trim();
      routeLine = `${line.replace(/\s+$/, '')}${next}${/['"`]/.test(next) ? '' : (lines[i + 2] || '').trim()}`;
    }
    let r = /\b(?:\w*app|\w*router|\w*routes?|server|api|r|bp|blueprint|fastify|hono|srv|instance|web|restify)\.(get|post|put|patch|delete|all|route)\(\s*(['"`])(\/[^'"`]*)\2/i.exec(routeLine) ||
      /@(?:app|router|bp|api|blueprint)\.(get|post|put|patch|delete|route)\(\s*(['"])(\/[^'"]*)\2/i.exec(routeLine) ||
      /@(Get|Post|Put|Patch|Delete|Request)Mapping\(\s*(?:value\s*=\s*|path\s*=\s*)?(")(\/[^"]*)"/.exec(routeLine) ||
      /\bRoute::(get|post|put|patch|delete)\(\s*(['"])(\/?[^'"]*)\2/.exec(routeLine);
    if (r) {
      const verb = r[1].toLowerCase().replace('request', 'all').replace('route', 'all');
      // A GET that renders a template or sends a file is a page; any other route a server declares is an endpoint.
      const body = handlerBody(lines, i, ext);
      const page = verb === 'get' && !/^\/api\b|\/api\//.test(r[3]) && /\b(?:res\.render|render_template|TemplateResponse|HTMLResponse|sendFile|send_file|render\(|view\(|\.html\b)/.test(body);
      rec.routes.push({ type: page ? 'page' : 'api', method: verb === 'all' ? 'ANY' : verb.toUpperCase(), path: r[3], file, line: no, fn });
    } else {
      // Hand-rolled routing: `route === '/api/orders' && req.method === 'POST'`
      const verb = /={2,3}\s*['"](GET|POST|PUT|PATCH|DELETE)['"]|['"](GET|POST|PUT|PATCH|DELETE)['"]\s*={2,3}/.exec(line);
      const method = verb ? (verb[1] || verb[2]) : null;
      const h = /\b(?:pathname|route|path|url|uri|endpoint|reqPath|urlPath|pathName)\s*={2,3}\s*(['"`])(\/[^'"`]*)\1/.exec(line) ||
        (method ? /\b[A-Za-z_$][\w$.]*\s*={2,3}\s*(['"`])(\/[\w\-./:{}]*)\1/.exec(line) : null) ||
        /^\s*case\s+(['"`])(\/[\w\-./:{}]+)\1\s*:/.exec(line);
      if (h) {
        rec.routes.push({ type: /\/api\b/.test(h[2]) || method || /^\s*case\b/.test(line) ? 'api' : 'page', method: method || 'ANY', path: h[2], file, line: no, fn });
      } else {
        const hx = /\/\^((?:\\\/|[\w.-])+(?:\\\/)?[^/]*?)\$?\/[a-z]*\.(?:exec|test)\(\s*([A-Za-z_$][\w$.]*)/.exec(line);
        if (hx && (method || /^(?:route|pathname|path|url|uri|endpoint|p)$/.test(hx[2]))) {
          rec.routes.push({ type: /api/.test(hx[1]) || method ? 'api' : 'page', method: method || 'ANY', path: hx[1].replace(/\\([/.])/g, '$1').replace(/\([^)]*\)/g, ':id'), file, line: no, fn });
        }
      }
    }
    const rr = /<Route\b[^>]*\bpath\s*=\s*(['"])([^'"]+)\1/.exec(line);
    if (rr) rec.routes.push({ type: 'page', method: 'GET', path: rr[2].startsWith('/') ? rr[2] : '/' + rr[2], file, line: no, fn });
    if (!r) backendRoutes(routeLine, lines, i, file, no, fn, ext, rec);
    outbound(line, file, no, fn, rec, ctx);

    // Configuration the service reads from its environment.
    const erx = /\bprocess\.env\.([A-Z][A-Z0-9_]{2,})|\bprocess\.env\[\s*['"]([A-Z][A-Z0-9_]{2,})['"]\s*\]|\bos\.environ(?:\.get)?[\[(]\s*['"]([A-Z][A-Z0-9_]{2,})['"]|\bos\.getenv\(\s*['"]([A-Z][A-Z0-9_]{2,})['"]|\bos\.Getenv\(\s*"([A-Z][A-Z0-9_]{2,})"|\bENV(?:\.fetch)?[\[(]\s*['"]([A-Z][A-Z0-9_]{2,})['"]|\bSystem\.getenv\(\s*"([A-Z][A-Z0-9_]{2,})"|\benv\(\s*['"]([A-Z][A-Z0-9_]{2,})['"]|\bEnvironment\.GetEnvironmentVariable\(\s*"([A-Z][A-Z0-9_]{2,})"|\bimport\.meta\.env\.([A-Z][A-Z0-9_]{2,})/g;
    let ev;
    while ((ev = erx.exec(line))) rec.env.push({ name: ev.slice(1).find(Boolean), file, line: no, fn });

    // What the service writes to its log.
    const lg = /\b(?:console\.(error|warn|log|info)|(?:logger|log|logging|LOG|Log|app\.logger|slog)\.(error|exception|critical|fatal|warn|warning|info|debug|Error|Errorf|Fatal|Fatalf|Printf|Println|Warn|Info|Infof)|log)\(\s*f?(['"`])((?:\\.|(?!\3)[^\\\n]){3,160})\3/.exec(line);
    if (lg) {
      const text = dynamic(lg[4]).replace(/\{[^}]*\}|%[sdvqf]/g, '*').replace(/\*+/g, '*');
      const how = `${lg[1] || lg[2] || ''} ${text}`;
      rec.logs.push({ level: /\b(?:error|exception|critical|fatal)\b|^\s*(?:ERROR|FATAL)\b/i.test(how) ? 'error' : /\bwarn/i.test(how) ? 'warn' : 'log', text, file, line: no, fn });
    }

    if (!script) continue;

    // Assignments that change what an element shows or how it behaves.
    const mu = /((?:[A-Za-z_$][\w$]*\.)*[A-Za-z_$][\w$]*|\)|\])\.(disabled|checked|hidden|textContent|innerText|innerHTML|value|className|selected|readOnly|required)\s*=(?!=)\s*(.+?);?\s*$/.exec(line);
    if (mu) {
      const base = /[A-Za-z_$]/.test(mu[1][0]) ? mu[1].split('.').pop() : null;
      const selector = /(?:querySelector|getElementById|closest|\$)\(\s*(['"`])(.+?)\1\s*\)/.exec(line.slice(0, mu.index + mu[1].length + 1));
      rec.mutations.push({ varName: base, prop: mu[2], expr: mu[3].trim().slice(0, 160), selector: selector ? selector[2] : null, file, line: no, fn });
    }
    const cl = /((?:[A-Za-z_$][\w$]*\.)*[A-Za-z_$][\w$]*)\.(?:classList\.(?:add|remove|toggle)|setAttribute|removeAttribute|toggleAttribute)\(\s*(['"])([\w-]+)\2/.exec(line);
    if (cl) rec.mutations.push({ varName: cl[1].split('.').pop(), prop: /^(?:hidden|disabled|checked|open)$/.test(cl[3]) ? cl[3] : 'class', expr: line.trim().slice(0, 160), selector: null, file, line: no, fn });

    // Variables bound to an element found by selector.
    const b = /\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*[^;]*?(?:querySelector|getElementById|closest)\(\s*(['"`])(.+?)\2\s*\)/.exec(line);
    if (b) rec.selectorVars.push({ varName: b[1], selector: b[3], file, line: no });

    // Selectors referenced from code.
    const qrx = /(?:querySelector(?:All)?|getElementById|closest|getByTestId|getByRole|getByText|getByLabel(?:Text)?|getByPlaceholder(?:Text)?|locator|cy\.get|\$)\(\s*(['"`])(.+?)\1/g;
    let q;
    while ((q = qrx.exec(line))) rec.refs.push({ selector: q[2], file, line: no, fn });
  }
}

const HTTP_VERB = /^(?:get|post|put|patch|delete|head|options)$/i;

/** The lines of the handler a route declaration introduces: its own, not the next route's. */
function handlerBody(lines, i, ext) {
  const out = [lines[i]];
  if (ext === '.py' || ext === '.rb') {
    // A decorator, then a function whose body is indented under it.
    const indent = lines[i].search(/\S/);
    let seenDef = false;
    for (let k = i + 1; k < lines.length && k < i + 16; k++) {
      const line = lines[k];
      if (!line.trim()) continue;
      const at = line.search(/\S/);
      if (at <= indent) {
        if (!seenDef && /^\s*(?:@|(?:async\s+)?def\b)/.test(line)) { if (/def\b/.test(line)) seenDef = true; out.push(line); continue; }
        break;
      }
      out.push(line);
    }
    return out.join(' ');
  }
  // A call: everything up to the bracket that closes it.
  let depth = 0;
  let opened = false;
  for (let k = i; k < lines.length && k < i + 16; k++) {
    if (k > i) out.push(lines[k]);
    for (const ch of lines[k]) { if (ch === '(') { depth++; opened = true; } else if (ch === ')') depth--; }
    if (opened && depth <= 0) break;
  }
  return out.join(' ');
}

/**
 * Routes as backends in other languages and frameworks declare them, and the handlers of chat
 * bots, which are routes too: an event, a slash command or a button is something that arrives.
 */
function backendRoutes(line, lines, i, file, no, fn, ext, rec) {
  const push = (method, p, type = 'api') => rec.routes.push({ type, method: method.toUpperCase(), path: p, file, line: no, fn });
  let m;
  // Go: http.HandleFunc("/orders", h), mux.Handle("GET /orders", h), r.GET("/orders", h) (gin, echo, chi, fiber)
  if (ext === '.go') {
    if ((m = /\b\w+\.(?:HandleFunc|Handle)\(\s*"(?:(GET|POST|PUT|PATCH|DELETE) )?(\/[^"]*)"/.exec(line))) return push(m[1] || 'ANY', m[2]);
    if ((m = /\b\w+\.(GET|POST|PUT|PATCH|DELETE|Get|Post|Put|Patch|Delete)\(\s*"(\/[^"]*)"/.exec(line))) return push(m[1], m[2]);
  }
  // Django: path('orders/<int:pk>/', views.order), re_path(r'^orders/$', ...)
  if (ext === '.py' && (m = /\b(?:path|re_path|url)\(\s*r?(['"])\^?([^'"]*?)\$?\1\s*,/.exec(line)) && !/^https?:/.test(m[2])) {
    return push('ANY', '/' + m[2].replace(/\(\?P<(\w+)>[^)]*\)/g, ':$1').replace(/<(?:\w+:)?(\w+)>/g, ':$1'));
  }
  // Rails: get '/orders', to: 'orders#index'; resources :orders
  if (ext === '.rb') {
    if ((m = /^\s*(get|post|put|patch|delete|match)\s+(['"])(\/?[^'"]+)\2/.exec(line))) return push(m[1] === 'match' ? 'ANY' : m[1], m[3].startsWith('/') ? m[3] : '/' + m[3]);
    if ((m = /^\s*resources?\s+:(\w+)/.exec(line))) return push('ANY', '/' + m[1]);
  }
  // NestJS: @Get(':id') under @Controller('orders'); ASP.NET: [HttpGet("orders/{id}")], app.MapGet("/orders", ...)
  if ((m = /@(Get|Post|Put|Patch|Delete|All)\(\s*(?:(['"`])([^'"`]*)\2)?\s*\)/.exec(line))) {
    let base = '';
    for (let k = i - 1; k >= 0 && k > i - 400; k--) {
      const c = /@Controller\(\s*(?:(['"`])([^'"`]*)\1)?/.exec(lines[k]);
      if (c) { base = c[2] || ''; break; }
    }
    return push(m[1] === 'All' ? 'ANY' : m[1], ('/' + [base, m[3] || ''].filter(Boolean).join('/')).replace(/\/+/g, '/'));
  }
  if ((m = /\[Http(Get|Post|Put|Patch|Delete)(?:\(\s*"([^"]*)"\s*\))?\]/.exec(line))) return push(m[1], '/' + (m[2] || '').replace(/^\//, ''));
  if ((m = /\.Map(Get|Post|Put|Patch|Delete)\(\s*"(\/[^"]*)"/.exec(line))) return push(m[1], m[2]);
  // Fastify / Hapi: fastify.route({ method: 'POST', url: '/orders' })
  if ((m = /\b(?:url|path)\s*:\s*(['"])(\/[^'"]*)\1/.exec(line)) && /\broute\(|\bmethod\s*:/.test(lines.slice(Math.max(0, i - 3), i + 4).join(' '))) {
    const mm = /method\s*:\s*\[?\s*['"](GET|POST|PUT|PATCH|DELETE)['"]/i.exec(lines.slice(Math.max(0, i - 3), i + 4).join(' '));
    return push(mm ? mm[1] : 'ANY', m[2]);
  }
  // Chat bots (Slack Bolt, Telegraf, discord.js and friends): what arrives is an event, a command or an action.
  if ((m = /(?:^|[\s.@])(?:app|bot|slack|bolt|client|controller|robot)\.(command|event|action|shortcut|view|message|options|on|hears|listen)\(\s*(?:(['"`])([^'"`]{1,80})\2|(\/[^/\n]{1,60}\/[a-z]*))/.exec(line))) {
    const kind = { command: 'COMMAND', event: 'EVENT', on: 'EVENT', action: 'ACTION', shortcut: 'SHORTCUT', view: 'VIEW', message: 'MESSAGE', hears: 'MESSAGE', listen: 'MESSAGE', options: 'OPTIONS' }[m[1]];
    if (!(m[1] === 'on' && /^(?:error|ready|close|connect|listening|end|data|finish)$/.test(m[3] || ''))) return push(kind, m[3] || m[4], 'event');
  }
  return null;
}

// Client libraries of well-known services: the call says which service it is.
const SDK_CALLS = [
  [/\bchat[._]postMessage\(|\bchat_postMessage\(|\bchat\.postEphemeral\(|\bPostMessage\(|\bslack\w*\.(?:send|post|notify)\w*\(/, 'Slack', 'message'],
  [/\breactions[._]add\(|\breactions_add\(/, 'Slack', 'reaction'],
  [/\bviews[._](?:open|push|update|publish)\(|\bviews_(?:open|push|update|publish)\(/, 'Slack', 'modal'],
  [/\bstripe\.(?:charges|paymentIntents|refunds|customers|subscriptions|checkout\.sessions)\.\w+\(|\bstripe\.(?:Charge|PaymentIntent|Refund|Customer|Subscription)\.\w+\(/, 'Stripe', 'payment'],
  [/\brazorpay\.(?:orders|payments|refunds)\.\w+\(|\bclient\.(?:order|payment|refund)\.create\(/, 'Razorpay', 'payment'],
  [/\btwilio\w*\.messages\.create\(|\bclient\.messages\.create\(/, 'Twilio', 'SMS'],
  [/\bsgMail\.send\(|\bsendgrid\.\w*send\w*\(|\bSendGridAPIClient\(/, 'SendGrid', 'email'],
  [/\bresend\.emails\.send\(/, 'Resend', 'email'],
  [/\b(?:transporter|transport|mailer|smtp)\.sendMail\(|\bsend_mail\(|\bsmtplib\.SMTP|\bActionMailer|\.deliver_(?:now|later)\b/, 'Email', 'email'],
  [/\bsendMessage\(|\bbot\.telegram\.\w+\(|\bctx\.reply\(/, 'Telegram', 'message'],
  [/\bopenai\.(?:chat\.completions|responses|completions)\.create\(|\bclient\.chat\.completions\.create\(/, 'OpenAI', 'completion'],
  [/\banthropic\.messages\.create\(/, 'Anthropic', 'completion'],
  [/\boctokit\.\w+\.\w+\(|\bgithub\.rest\.\w+\.\w+\(/, 'GitHub', 'call'],
  [/\b(?:sns|sqs|ses|s3)\.(?:publish|sendMessage|sendEmail|putObject|send)\(|\bboto3\.client\(/, 'AWS', 'call']
];
const HTTP_CLIENT = /\b(?:fetch\w*|axios(?:\.\w+)?|got(?:\.\w+)?|ky(?:\.\w+)?|superagent\.\w+|requests\.(?:get|post|put|patch|delete|request)|httpx\.(?:get|post|put|patch|delete|request)|session\.(?:get|post|put|patch|delete)|aiohttp\.\w+|urllib\.request\.\w+|http\.(?:Get|Post|NewRequest|PostForm)|client\.(?:Do|Get|Post)|HttpClient\.\w+|RestTemplate\.\w+|WebClient\.\w+|Net::HTTP\.\w+|HTTParty\.\w+|Faraday\.\w+|curl_init|Http::\w+|Guzzle\w*)\s*\(/;

/** Calls a service makes to something else: by client library, by URL, or by a path under a configured base URL. */
function outbound(line, file, no, fn, rec, ctx = {}) {
  if (line.length > 600 || /\bnew URL\(|\bURL\(|^\s*(?:\/\/|#|\*)/.test(line)) return;
  // In a Slack app the handler's own say() and respond() are how it answers.
  if (ctx.slack && /(?:^|[\s(=])(?:await\s+)?(?:say|respond)\(/.test(line) && !/\b(?:def|function|async def)\s+\w*\(/.test(line)) {
    rec.outbound.push({ service: 'Slack', noun: 'message', how: 'sdk', file, line: no, fn });
    return;
  }
  for (const [rx, service, noun] of SDK_CALLS) {
    if (rx.test(line)) { rec.outbound.push({ service, noun, how: 'sdk', file, line: no, fn }); return; }
  }
  // A full address: https://slack.com/api/chat.postMessage
  const full = /(['"`])(https?:\/\/([a-z0-9.-]+\.[a-z]{2,})(?::\d+)?(\/[^'"`\s]*)?)\1/i.exec(line);
  if (full && !/^(?:localhost|127\.|example\.|www\.w3\.org|schemas?\.|json-schema\.org|fonts\.|cdn\.|unpkg\.com|github\.com\/[\w-]+\/[\w-]+$)/.test(full[3]) && !/\.(?:png|jpe?g|svg|gif|css|woff2?|ico)(?:\?|$)/.test(full[4] || '')) {
    const known = serviceOf(full[3]);
    if (known || HTTP_CLIENT.test(line) || /url|endpoint|base|host|api|webhook/i.test(line.slice(0, full.index))) {
      const info = describeCall({ host: full[3], path: (full[4] || '/').replace(/\$\{[^}]*\}/g, 'x') });
      rec.outbound.push({ service: known ? known.name : info.peer, noun: info.noun || 'call', how: 'url', url: dynamic(full[2]), file, line: no, fn });
      return;
    }
  }
  // A path under a base URL held in a variable: fetch(`${chatUrl}/chat.postMessage`), requests.post(BASE + "/charges")
  const rel = /(?:\$\{\s*([\w.]+)\s*\}|\b([A-Za-z_][\w.]*)\s*\+\s*['"`]|f['"][^'"]*\{\s*([\w.]+)\s*\})(\/[A-Za-z0-9_./:{}$-]{2,80})/.exec(line);
  if (rel && HTTP_CLIENT.test(line)) {
    const base = rel[1] || rel[2] || rel[3];
    const info = describeCall({ host: '', path: rel[4] });
    rec.outbound.push({ service: null, noun: info.noun || 'call', how: 'base', base, tail: rel[4].replace(/\$\{[^}]*\}|\{[^}]*\}/g, '*'), file, line: no, fn });
    return;
  }
  // A path of a kind that is only ever sent somewhere: post(chatUrl, '/chat.postMessage', ...)
  const lit = /(['"`])(\/[A-Za-z0-9_./:-]{3,80})\1/.exec(line);
  if (lit && !/={2,3}\s*['"`]\/|['"`]\s*={2,3}|\.(?:get|post|put|patch|delete|all|route|use)\(\s*['"`]\/|^\s*case\b|\.(?:exec|test)\(/i.test(line)) {
    const info = describeCall({ host: '', path: lit[2] });
    if (info.noun && info.noun !== 'webhook' && /\w\(/.test(line.slice(0, lit.index))) {
      rec.outbound.push({ service: /chat\.|reactions\./.test(lit[2]) ? 'Slack-style chat' : null, noun: info.noun, how: 'path', tail: lit[2], file, line: no, fn });
    }
  }
}

function detectStack(files) {
  const stack = new Set();
  const dep = (name, label) => { if (name) stack.add(label); };
  for (const f of files) {
    const base = path.posix.basename(f.path);
    if (base === 'package.json') {
      let pkg = null;
      try { pkg = JSON.parse(f.content); } catch { pkg = null; }
      const deps = pkg ? { ...pkg.dependencies, ...pkg.devDependencies } : {};
      dep(deps.next, 'Next.js'); dep(deps.react, 'React'); dep(deps.vue, 'Vue'); dep(deps.nuxt, 'Nuxt'); dep(deps.svelte, 'Svelte');
      dep(deps['@sveltejs/kit'], 'SvelteKit'); dep(deps['@angular/core'], 'Angular'); dep(deps.express, 'Express'); dep(deps.fastify, 'Fastify');
      dep(deps.koa, 'Koa'); dep(deps.hono, 'Hono'); dep(deps['solid-js'], 'Solid'); dep(deps.astro, 'Astro'); dep(deps.vite, 'Vite');
      dep(deps['@playwright/test'], 'Playwright'); dep(deps.cypress, 'Cypress'); dep(deps.jest, 'Jest'); dep(deps.vitest, 'Vitest');
      dep(deps.tailwindcss, 'Tailwind'); dep(deps.typescript, 'TypeScript'); dep(deps['react-router-dom'] || deps['react-router'], 'React Router');
      dep(deps['@nestjs/core'], 'NestJS'); dep(deps['@slack/bolt'], 'Slack Bolt'); dep(deps['@slack/web-api'], 'Slack Web API'); dep(deps.telegraf, 'Telegraf');
      dep(deps['discord.js'], 'discord.js'); dep(deps.stripe, 'Stripe'); dep(deps.twilio, 'Twilio'); dep(deps['@sendgrid/mail'], 'SendGrid');
      dep(deps.nodemailer, 'Nodemailer'); dep(deps.prisma || deps['@prisma/client'], 'Prisma'); dep(deps.mongoose, 'Mongoose'); dep(deps.bullmq || deps.bull, 'BullMQ');
      dep(deps['@hapi/hapi'], 'Hapi'); dep(deps.graphql || deps['@apollo/server'], 'GraphQL');
    } else if (base === 'requirements.txt' || base === 'pyproject.toml') {
      if (/\bflask\b/i.test(f.content)) stack.add('Flask');
      if (/\bdjango\b/i.test(f.content)) stack.add('Django');
      if (/\bfastapi\b/i.test(f.content)) stack.add('FastAPI');
      if (/\bslack[-_]bolt\b/i.test(f.content)) stack.add('Slack Bolt');
      if (/\bslack[-_]sdk\b/i.test(f.content)) stack.add('Slack SDK');
      if (/\bcelery\b/i.test(f.content)) stack.add('Celery');
      if (/\bstripe\b/i.test(f.content)) stack.add('Stripe');
    } else if (base === 'Gemfile' && /\brails\b/.test(f.content)) stack.add('Rails');
    else if (base === 'composer.json' && /laravel/.test(f.content)) stack.add('Laravel');
    else if (base === 'go.mod') {
      stack.add('Go');
      if (/gin-gonic\/gin/.test(f.content)) stack.add('Gin');
      if (/labstack\/echo/.test(f.content)) stack.add('Echo');
      if (/go-chi\/chi/.test(f.content)) stack.add('chi');
      if (/gofiber\/fiber/.test(f.content)) stack.add('Fiber');
      if (/slack-go\/slack/.test(f.content)) stack.add('slack-go');
    }
    else if (base === 'pom.xml' || base === 'build.gradle') { if (/spring/i.test(f.content)) stack.add('Spring'); }
  }
  if (!stack.size) {
    const ext = new Set(files.map((f) => path.posix.extname(f.path).toLowerCase()));
    if (ext.has('.ts') || ext.has('.tsx')) stack.add('TypeScript');
    else if (ext.has('.js') || ext.has('.mjs') || ext.has('.jsx')) stack.add('JavaScript');
    if (ext.has('.py')) stack.add('Python');
    if (ext.has('.rb')) stack.add('Ruby');
    if (ext.has('.php')) stack.add('PHP');
    if (ext.has('.go')) stack.add('Go');
    if (ext.has('.java') || ext.has('.kt')) stack.add('JVM');
  }
  return [...stack];
}

/** File-system routing conventions. */
function fileRoutes(files, routes) {
  for (const f of files) {
    const p = f.path;
    let m;
    if ((m = /(?:^|\/)(?:src\/)?app\/(.*?)\/?page\.(?:jsx?|tsx?)$/.exec(p))) routes.push({ type: 'page', method: 'GET', path: '/' + m[1].replace(/\([^)]*\)\/?/g, '').replace(/\[([^\]]+)\]/g, ':$1'), file: p, line: 1 });
    else if ((m = /(?:^|\/)(?:src\/)?app\/(.*?)\/?route\.(?:js|ts)$/.exec(p))) routes.push({ type: 'api', method: 'ANY', path: '/' + m[1].replace(/\[([^\]]+)\]/g, ':$1'), file: p, line: 1 });
    else if ((m = /(?:^|\/)(?:src\/)?pages\/(api\/.*?)\.(?:js|ts)$/.exec(p))) routes.push({ type: 'api', method: 'ANY', path: '/' + m[1].replace(/\[([^\]]+)\]/g, ':$1'), file: p, line: 1 });
    else if ((m = /(?:^|\/)(?:src\/)?pages\/(.*?)\.(?:jsx|tsx|vue)$/.exec(p)) && !/^_/.test(path.posix.basename(m[1]))) routes.push({ type: 'page', method: 'GET', path: '/' + m[1].replace(/(?:^|\/)index$/, '').replace(/\[([^\]]+)\]/g, ':$1'), file: p, line: 1 });
    else if ((m = /(?:^|\/)src\/routes\/(.*?)\/?\+page\.svelte$/.exec(p))) routes.push({ type: 'page', method: 'GET', path: '/' + m[1].replace(/\[([^\]]+)\]/g, ':$1'), file: p, line: 1 });
  }
}

/**
 * A router is often declared with a prefix, or mounted under one somewhere else:
 *   router = APIRouter(prefix="/items")             (FastAPI, same file)
 *   bp = Blueprint('orders', __name__, url_prefix='/orders')   (Flask, same file)
 *   app.use('/api/users', usersRouter)              (Express, another file)
 *   api.include_router(items.router, prefix="/items")          (FastAPI, another file)
 * Without it "/{id}" in items.py and "/{id}" in users.py look the same.
 */
function applyPrefixes(files, routes) {
  const own = new Map();       // file -> prefix declared in that file
  const mounts = [];           // { name, prefix }: something mounted under a prefix, by name
  for (const f of files) {
    if (isTestFile(f.path) || f.content.length > 300000) continue;
    const same = /\b(?:APIRouter|Blueprint)\([^)]*?\b(?:prefix|url_prefix)\s*=\s*(['"])(\/[^'"]*)\1/.exec(f.content);
    if (same) own.set(f.path, same[2]);
    const rx = /\.(?:use|include_router|register_blueprint|route|mount)\(\s*(?:(['"`])(\/[^'"`]*)\1\s*,\s*([A-Za-z_$][\w$.]*)|([A-Za-z_$][\w$.]*)\s*,[^)]*?\b(?:prefix|url_prefix)\s*=\s*(['"])(\/[^'"]*)\5)/g;
    let m;
    while ((m = rx.exec(f.content))) {
      const name = (m[3] || m[4] || '').split('.').filter((p) => !/^(?:router|routes|bp|blueprint|app|api)$/i.test(p)).pop() || (m[3] || m[4] || '').split('.')[0];
      const prefix = m[2] || m[6];
      if (name && prefix && prefix !== '/') mounts.push({ name: name.replace(/(?:Router|Routes|Controller|Blueprint|_router|_routes|_bp|_blueprint)$/i, '').toLowerCase(), prefix });
    }
  }
  const join = (a, b) => `${a.replace(/\/+$/, '')}/${b.replace(/^\/+/, '')}`.replace(/\/+$/, '') || '/';
  for (const r of routes) {
    if (r.type === 'event' || r.prefixed) continue;
    let prefix = own.get(r.file) || '';
    // Mounted elsewhere under a name that matches this file: users.py, users.routes.ts, userRouter.js.
    const base = path.posix.basename(r.file).replace(/\.[^.]+$/, '').replace(/[._-]?(?:router|routes|controller|blueprint|api|views|handlers?)$/i, '').toLowerCase();
    const dir = path.posix.basename(path.posix.dirname(r.file)).toLowerCase();
    const mount = mounts.find((x) => x.name && (x.name === base || x.name === `${base}s` || `${x.name}s` === base || (/^(?:index|main|router|routes)$/.test(base) && x.name === dir)));
    if (mount) prefix = join(mount.prefix, prefix);
    if (prefix && !r.path.startsWith(prefix)) { r.path = join(prefix, r.path); r.prefixed = true; }
  }
}

/**
 * @param {{ path: string, content: string }[]} files
 * @returns raw records, each tagged with file and line
 */
export function extract(files) {
  const rec = {
    elements: [], looseTestids: [], idents: [], strings: [], functions: [], mutations: [], selectorVars: [], refs: [],
    apiCalls: [], routes: [], assertions: [], bindings: new Map(), stack: detectStack(files),
    outbound: [], env: [], logs: []
  };
  for (const f of files) {
    const ext = path.posix.extname(f.path).toLowerCase();
    if (!ext || path.posix.basename(f.path) === 'package.json') continue;
    const lines = f.content.split('\n');
    const toLine = lineIndex(f.content);
    const fileBindings = new Map();
    if (!isTestFile(f.path)) {
      if (MARKUP_EXT.has(ext)) scanTags(f.content, f.path, toLine, rec.elements);
      if (SCRIPT_EXT.has(ext)) scanHyperscript(f.content, f.path, toLine, rec.elements, fileBindings);
    }
    rec.bindings.set(f.path, fileBindings);
    scanLines(lines, f.path, ext, rec, { slack: /slack[-_]bolt|@slack\/bolt|slack[-_]sdk|@slack\/web-api|slack-go\/slack|slackclient/.test(f.content) });
  }
  fileRoutes(files, rec.routes);
  applyPrefixes(files, rec.routes);
  return rec;
}
