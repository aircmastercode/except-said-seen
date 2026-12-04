// A recording as a Playwright test: the recorded steps, with each spoken expectation
// turned into an assertion placed right after the step it was said about.
//
// The test fails wherever "said" did not match "seen", so it is a ready-made regression
// test: it goes green when the bug is fixed.

import { truncate } from './text.js';

const q = (s) => `'${String(s).replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/\r?\n/g, '\\n')}'`;
const rxEscape = (s) => String(s).replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
const rxText = (s) => rxEscape(String(s).trim()).replace(/\s+/g, '\\s+');
const oneLine = (s) => String(s ?? '').replace(/\s+/g, ' ').replace(/\*\//g, '* /').trim();

/** A Playwright locator expression for a recorded element, most robust first. */
export function locatorOf(d) {
  if (!d) return null;
  const loc = d.loc || {};
  let expr = null;
  if (loc.testid) expr = `page.getByTestId(${q(loc.testid)})`;
  else if (loc.role && loc.name) expr = `page.getByRole(${q(loc.role)}, { name: ${q(loc.name)}, exact: true })`;
  else if (loc.label) expr = `page.getByLabel(${q(loc.label)}, { exact: true })`;
  else if (loc.placeholder) expr = `page.getByPlaceholder(${q(loc.placeholder)}, { exact: true })`;
  else if (d.sel) expr = `page.locator(${q(d.sel)})`;
  else if (loc.text) expr = `page.getByText(${q(loc.text)}, { exact: true })`;
  if (expr && typeof loc.nth === 'number') expr += `.nth(${loc.nth})`;
  return expr;
}

/** /2,?998(?:\.0+)?/ with guards so "2" does not match inside "12" or "2.5". */
function numberRegex(v) {
  const abs = Math.abs(v);
  const [int, frac] = String(abs).split('.');
  const intRx = int.split('').join(',?');
  const fracRx = frac ? `\\.${frac}0*` : '(?:\\.0+)?';
  return `/(?<![\\d.,])${v < 0 ? '-' : ''}${intRx}${fracRx}(?![\\d]|[.,]\\d)/`;
}

const KIND_SELECTOR = {
  __proto__: null,
  error: `[role="alert"], [aria-invalid="true"], [class*="error" i], [class*="danger" i], [class*="invalid" i]`,
  success: `[class*="success" i]`,
  toast: `[role="status"], [role="alert"], [class*="toast" i], [class*="snackbar" i], [class*="notification" i]`,
  dialog: `[role="dialog"], [role="alertdialog"], dialog[open], [class*="modal" i]`,
  popup: `[role="dialog"], [role="tooltip"], [role="menu"], [class*="popup" i], [class*="popover" i]`,
  spinner: `[role="progressbar"], [aria-busy="true"], [class*="spinner" i], [class*="loader" i], [class*="loading" i]`,
  tooltip: `[role="tooltip"], [class*="tooltip" i]`,
  menu: `[role="menu"], [role="listbox"], [class*="dropdown" i], [class*="menu" i]`
};

const STATE_CLASS = /^(?:active|selected|hover|focus|focused|open|current|disabled|first|last|odd|even|is-.+|has-.+)$/;
const cssIdent = (s) => String(s).replace(/([^a-zA-Z0-9_-])/g, '\\$1');

/** One locator that matches every member of a counted group. */
function groupLocator(members, container) {
  if (!members || !members.length) return null;
  const attr = members[0].testidAttr || 'data-testid';
  const tids = members.map((m) => m.testid).filter(Boolean);
  const tag = members.every((m) => m.tag === members[0].tag) ? members[0].tag : '';
  const sets = members.map((m) => String(m.cls || '').split(/\s+/).filter((c) => c && !STATE_CLASS.test(c) && /^[A-Za-z_][\w-]*$/.test(c)));
  const classes = sets[0].filter((c) => sets.every((s) => s.includes(c))).slice(0, 2).map((c) => '.' + cssIdent(c)).join('');
  let byId = '';
  if (tids.length === members.length) {
    if (new Set(tids).size === 1) {
      // An id shared by several elements names the family. On a single element it may name
      // only that one, so the class is the better description of "things like this".
      if (members.length > 1 || !classes) byId = `[${attr}="${tids[0]}"]`;
    } else {
      let prefix = tids[0];
      for (const t of tids) while (!t.startsWith(prefix)) prefix = prefix.slice(0, -1);
      if (prefix.length >= 3) byId = `[${attr}^="${prefix}"]`;
    }
  }
  // Tag and class narrow an id prefix: "product-" alone would also match "product-grid".
  let sel = null;
  if (byId) sel = `${tag}${classes}${byId}`;
  else if (classes) sel = `${tag}${classes}`;
  else if (tag && /^(?:li|tr|article|option)$/.test(tag)) sel = tag;
  if (!sel) return null;
  const scope = container ? locatorOf(container) : null;
  return scope ? `${scope}.locator(${q(sel)})` : `page.locator(${q(sel)})`;
}

const NUM_MATCHER = { __proto__: null, gt: 'toBeGreaterThan', gte: 'toBeGreaterThanOrEqual', lt: 'toBeLessThan', lte: 'toBeLessThanOrEqual' };

/**
 * A state is asserted on whatever carried it in the recording: the checked property, an ARIA
 * attribute, the open property of a <details>, or a class such as "active".
 */
function stateMatcher(A, to, toOnly) {
  if (!A.how || A.holds === undefined) return null;
  const yes = A.holds;
  switch (A.how) {
    case 'checked': return yes ? `toBeChecked(${toOnly})` : `not.toBeChecked(${toOnly})`;
    case 'disabled': return yes ? `toBeEnabled(${toOnly})` : `toBeDisabled(${toOnly})`;
    case 'aria-selected': case 'aria-pressed': case 'aria-expanded':
      return `${yes ? '' : 'not.'}toHaveAttribute('${A.how}', 'true'${to})`;
    case 'aria-current': return `${yes ? '' : 'not.'}toHaveAttribute('aria-current', /^(?!false$).+/${to})`;
    case 'open': return `toHaveJSProperty('open', ${yes}${to})`;
    case 'class': {
      if (!A.cls || !/^[a-z0-9]+$/i.test(A.cls)) return null;
      const present = yes === (A.positive !== false);
      return `${present ? '' : 'not.'}toHaveClass(/(?:^|[\\s_-])${A.cls}(?:$|[\\s_-])/${to})`;
    }
    default: return null;
  }
}

/**
 * Code for one check.
 * @returns {{ before: string[], after: string[] }}  lines to put before / after the trigger step
 */
function genCheck(c, it, n, need) {
  const v = c.verdict;
  const A = v.assertion;
  const said = truncate(oneLine(it.utterance.text), 140);
  const msg = q(`Said: "${said}"`);
  const failing = c.status === 'mismatch';
  const to = failing ? ', { timeout: 2500 }' : '';
  const toOnly = failing ? '{ timeout: 2500 }' : '';
  const head = [
    `// Said: "${oneLine(it.utterance.text)}"`,
    `//   expected: ${oneLine(v.expected)}`,
    `//   when recorded: ${oneLine(v.seen)}  [${c.status === 'mismatch' ? 'MISMATCH' : c.status}]`
  ];
  const out = { before: [], after: [...head] };
  const skip = (why) => { out.after.push(`//   (not asserted: ${why})`); return out; };

  if (c.status === 'unverified' || c.status === 'pending') return skip('EXPECT could not verify this when it was recorded');
  if (!A) return skip('no assertion could be derived');
  // What the backend did (seen through EXPECT's relay) is out of a browser's sight.
  const behind = A.wire || A.type === 'sent' || A.type === 'format' || A.type === 'field' || (A.el && A.el.wire) || (A.container && A.container.wire) ||
    (A.type === 'network' && (v.requests || []).some((r) => r.dir === 'out')) || (v.element && v.element.wire);
  if (behind) return skip('this is about what the backend did, which a browser test cannot see; re-run the recording in EXPECT to check it');

  switch (A.type) {
    case 'text': {
      const whole = locatorOf(A.el);
      if (!whole) return skip('no stable locator was recorded for this element');
      // A dropdown shows the label of the chosen option; its value is what it submits.
      const L = A.select ? `${whole}.locator('option:checked')` : whole;
      const isField = A.field && !A.select;
      const fn = isField ? 'toHaveValue' : 'toHaveText';
      if (A.mode === 'number') {
        if (!A.op || A.op === 'eq') out.after.push(`await soft(${L}, ${msg}).${fn}(${numberRegex(A.value)}${to});`);
        else if (A.op === 'ne') out.after.push(`await soft(${L}, ${msg}).not.${fn}(${numberRegex(A.value)}${to});`);
        else {
          need.num = true;
          const read = `num(await ${L}.${isField ? 'inputValue' : 'innerText'}())`;
          if (A.op === 'between') {
            out.after.push(`soft(${read}, ${msg}).toBeGreaterThanOrEqual(${Math.min(A.value, A.value2)});`);
            out.after.push(`soft(${read}, ${msg}).toBeLessThanOrEqual(${Math.max(A.value, A.value2)});`);
          } else if (A.op === 'approx') {
            out.after.push(`soft(Math.abs(${read} - ${A.value}), ${msg}).toBeLessThanOrEqual(${Math.max(Math.abs(A.value) * 0.05, 0.5)});`);
          } else out.after.push(`soft(${read}, ${msg}).${NUM_MATCHER[A.op]}(${A.value});`);
        }
        return out;
      }
      const t = rxText(A.value);
      switch (A.mode) {
        case 'contains':
          out.after.push(isField ? `await soft(${L}, ${msg}).toHaveValue(/${t}/i${to});` : `await soft(${L}, ${msg}).toContainText(${q(A.value)}, { ignoreCase: true${failing ? ', timeout: 2500' : ''} });`);
          break;
        case 'notContains':
          out.after.push(isField ? `await soft(${L}, ${msg}).not.toHaveValue(/${t}/i${to});` : `await soft(${L}, ${msg}).not.toContainText(${q(A.value)}, { ignoreCase: true${failing ? ', timeout: 2500' : ''} });`);
          break;
        case 'ne': out.after.push(`await soft(${L}, ${msg}).not.${fn}(/^\\s*${t}\\s*$/i${to});`); break;
        case 'startsWith': out.after.push(`await soft(${L}, ${msg}).${fn}(/^\\s*${t}/i${to});`); break;
        case 'endsWith': out.after.push(`await soft(${L}, ${msg}).${fn}(/${t}\\s*$/i${to});`); break;
        default: out.after.push(`await soft(${L}, ${msg}).${fn}(/^\\s*${t}\\s*$/i${to});`);
      }
      return out;
    }
    case 'state': {
      const L = locatorOf(A.el);
      if (!L) return skip('no stable locator was recorded for this element');
      const m = stateMatcher(A, to, toOnly) || {
        disabled: `toBeDisabled(${toOnly})`, enabled: `toBeEnabled(${toOnly})`, checked: `toBeChecked(${toOnly})`,
        unchecked: `not.toBeChecked(${toOnly})`, focused: `toBeFocused(${toOnly})`, blurred: `not.toBeFocused(${toOnly})`,
        empty: A.field ? `toHaveValue(''${to})` : `toHaveText(/^\\s*$/${to})`,
        filled: A.field ? `not.toHaveValue(''${to})` : `not.toHaveText(/^\\s*$/${to})`,
        required: `toHaveJSProperty('required', true${to})`, optional: `toHaveJSProperty('required', false${to})`,
        readonly: `not.toBeEditable(${toOnly})`, editable: `toBeEditable(${toOnly})`,
        invalid: `toHaveAttribute('aria-invalid', 'true'${to})`, valid: `not.toHaveAttribute('aria-invalid', 'true'${to})`,
        selected: `toHaveAttribute('aria-selected', 'true'${to})`, unselected: `not.toHaveAttribute('aria-selected', 'true'${to})`,
        busy: `toHaveAttribute('aria-busy', 'true'${to})`, idle: `not.toHaveAttribute('aria-busy', 'true'${to})`
      }[A.op];
      if (!m) return skip(`no Playwright matcher for "${A.op}"`);
      out.after.push(`await soft(${L}, ${msg}).${m};`);
      return out;
    }
    case 'visible': {
      const L = locatorOf(A.el);
      if (!L) return skip('no stable locator was recorded for this element');
      out.after.push(`await soft(${L}, ${msg}).toBeVisible(${toOnly});`);
      if (A.text) out.after.push(`await soft(${L}, ${msg}).toContainText(${q(A.text)}, { ignoreCase: true${failing ? ', timeout: 2500' : ''} });`);
      return out;
    }
    case 'hidden': {
      const L = locatorOf(A.el);
      if (!L) return skip('no stable locator was recorded for this element');
      out.after.push(`await soft(${L}, ${msg}).toBeHidden(${toOnly});`);
      return out;
    }
    case 'textShown':
      out.after.push(`await soft(page.getByText(${q(A.text)}).first(), ${msg}).toBeVisible(${toOnly});`);
      return out;
    case 'textGone':
      out.after.push(`await soft(page.getByText(${q(A.text)}), ${msg}).toHaveCount(0${to});`);
      return out;
    case 'kind': {
      const generic = `page.locator(${q(KIND_SELECTOR[A.kindOf] || '[role="alert"]')})${A.text ? `.filter({ hasText: ${q(A.text)} })` : '.filter({ hasText: /\\S/ })'}`;
      if (A.present) {
        const L = c.status === 'match' ? locatorOf(A.el) : null;
        if (L) out.after.push(`await soft(${L}, ${msg}).toBeVisible(${toOnly});`);
        else {
          out.after.push(`//   heuristic locator for "${A.kindOf}" - point it at your app's own element if you have one`);
          out.after.push(`await soft(${generic}.first(), ${msg}).toBeVisible(${toOnly});`);
        }
      } else {
        // Assert on the offending words, so the test passes once the wrong message is no longer shown.
        const text = A.el && A.el.text ? String(A.el.text) : null;
        if (c.status === 'mismatch' && text) out.after.push(`await soft(page.getByText(${q(truncate(text, 80).replace(/…$/, ''))}), ${msg}).toHaveCount(0${to});`);
        else out.after.push(`await soft(${generic}, ${msg}).toHaveCount(0${to});`);
      }
      return out;
    }
    case 'count': {
      if (A.via === 'text' && A.textEl) {
        const L = locatorOf(A.textEl);
        if (!L) return skip('no stable locator was recorded for this element');
        out.after.push(`await soft(${L}, ${msg}).toContainText(${numberRegex(A.value)}${to});`);
        return out;
      }
      const L = groupLocator(A.members, A.container);
      if (!L) return skip('the counted elements share no selector EXPECT can rely on');
      if (A.op === 'eq') out.after.push(`await soft(${L}, ${msg}).toHaveCount(${A.value}${to});`);
      else if (A.op === 'ne') out.after.push(`await soft(${L}, ${msg}).not.toHaveCount(${A.value}${to});`);
      else out.after.push(`soft(await ${L}.count(), ${msg}).${NUM_MATCHER[A.op]}(${A.value});`);
      return out;
    }
    case 'url': {
      const not = A.negated ? 'not.' : '';
      if (A.mode === 'on') {
        if (A.via === 'heading' && A.headingEl) {
          out.after.push(`await soft(page.getByRole('heading', { name: /${rxText(A.value)}/i }).first(), ${msg}).${A.negated ? 'toBeHidden' : 'toBeVisible'}(${toOnly});`);
        } else if (A.via === 'title') {
          out.after.push(`await soft(page, ${msg}).${not}toHaveTitle(/${rxText(A.value)}/i${to});`);
        } else {
          const words = String(A.value).trim().split(/\s+/).filter((w) => !/^(?:page|screen|view|the)$/i.test(w)).map(rxEscape);
          out.after.push(`await soft(page, ${msg}).${not}toHaveURL(/${words.join('[-_/]?')}/i${to});`);
        }
      } else if (A.mode === 'unchanged') out.after.push(`await soft(page, ${msg}).toHaveURL(new RegExp(${q(rxEscape(A.before || ''))} + '$')${to});`);
      else if (A.mode === 'changed') out.after.push(`await soft(page, ${msg}).not.toHaveURL(new RegExp(${q(rxEscape(A.before || ''))} + '$')${to});`);
      else if (A.mode === 'equals') out.after.push(`await soft(page, ${msg}).${not}toHaveURL(/${rxEscape(A.value)}\\/?$/i${to});`);
      else if (A.mode === 'endsWith') out.after.push(`await soft(page, ${msg}).${not}toHaveURL(/${rxEscape(String(A.value).replace(/^\//, ''))}\\/?$/i${to});`);
      else if (A.mode === 'startsWith') out.after.push(`await soft(page, ${msg}).${not}toHaveURL(/^${rxEscape(A.value)}/i${to});`);
      else out.after.push(`await soft(page, ${msg}).${not}toHaveURL(/${rxEscape(A.value)}/i${to});`);
      return out;
    }
    case 'title': {
      const t = rxText(A.value);
      out.after.push(`await soft(page, ${msg}).${A.negated ? 'not.' : ''}toHaveTitle(${A.mode === 'equals' ? `/^\\s*${t}\\s*$/i` : `/${t}/i`}${to});`);
      return out;
    }
    case 'console':
      need.console = true;
      out.after.push(A.none ? `soft(consoleErrors, ${msg}).toEqual([]);` : `soft(consoleErrors.length, ${msg}).toBeGreaterThan(0);`);
      return out;
    case 'network': {
      need.network = true;
      const part = A.urlPart ? q(A.urlPart) : null;
      const filter = `(r) => ${part ? `r.url.includes(${part})` : 'true'}${A.method ? ` && r.method === ${q(A.method)}` : ''}`;
      out.before.push(`const mark${n} = requests.length;`);
      const since = `requests.slice(mark${n})`;
      if (A.mode === 'allOk') {
        out.after.push(`await page.waitForLoadState('networkidle').catch(() => {});`);
        out.after.push(`soft(${since}.filter((r) => r.status >= 400 || r.failed).map((r) => r.method + ' ' + r.url + ' ' + r.status), ${msg}).toEqual([]);`);
      } else if (A.mode === 'none') {
        out.after.push(`await page.waitForTimeout(500);`);
        out.after.push(`soft(${since}.map((r) => r.method + ' ' + r.url), ${msg}).toEqual([]);`);
      } else if (A.mode === 'notCalled') {
        out.after.push(`await page.waitForTimeout(500);`);
        out.after.push(`soft(${since}.filter(${filter}).length, ${msg}).toBe(0);`);
      } else if (A.mode === 'called') {
        out.after.push(`await page.waitForLoadState('networkidle').catch(() => {});`);
        out.after.push(A.value ? `soft(${since}.filter(${filter}).length, ${msg}).toBe(${A.value});` : `soft(${since}.filter(${filter}).length, ${msg}).toBeGreaterThan(0);`);
      } else if (A.mode === 'status') {
        out.after.push(`await page.waitForLoadState('networkidle').catch(() => {});`);
        const last = `${since}.filter(${filter}).at(-1)`;
        if (A.value === 'ok') out.after.push(`soft(Boolean(${last}) && ${last}!.status < 400, ${msg}).toBe(true);`);
        else if (A.value === 'fail') out.after.push(`soft(Boolean(${last}) && (${last}!.status >= 400 || ${last}!.failed), ${msg}).toBe(true);`);
        else if (typeof A.value === 'string') out.after.push(`soft(Math.floor((${last}?.status ?? 0) / 100), ${msg}).${A.negated ? 'not.' : ''}toBe(${Number(A.value[0])});`);
        else out.after.push(`soft(${last}?.status, ${msg}).${A.negated ? 'not.' : ''}toBe(${A.value});`);
      } else return skip('request timing is not asserted');
      return out;
    }
    case 'change': {
      const L = locatorOf(A.el);
      if (!L) return skip('no stable locator was recorded for this element');
      need.num = true;
      out.before.push(`const before${n} = num(await ${L}.innerText());`);
      const read = `async () => num(await ${L}.innerText())`;
      const poll = `await soft.poll(${read}, { message: ${msg}${failing ? ', timeout: 2500' : ''} })`;
      switch (A.op) {
        case 'increase': out.after.push(A.by !== undefined ? `${poll}.toBe(before${n} + ${A.by});` : `${poll}.toBeGreaterThan(before${n});`); break;
        case 'decrease': out.after.push(A.by !== undefined ? `${poll}.toBe(before${n} - ${A.by});` : `${poll}.toBeLessThan(before${n});`); break;
        case 'unchanged': out.after.push(`await page.waitForTimeout(400);`, `soft(num(await ${L}.innerText()), ${msg}).toBe(before${n});`); break;
        case 'changed': out.after.push(`${poll}.not.toBe(before${n});`); break;
        case 'fromTo':
          if (!A.numeric) return skip('a change between two pieces of text is reported but not asserted automatically');
          out.before.push(`soft(before${n}, ${msg}).toBe(${A.from});`);
          out.after.push(`${poll}.toBe(${A.to});`);
          break;
        case 'notIncrease': out.after.push(`await page.waitForTimeout(400);`, `soft(num(await ${L}.innerText()), ${msg}).toBeLessThanOrEqual(before${n});`); break;
        case 'notDecrease': out.after.push(`await page.waitForTimeout(400);`, `soft(num(await ${L}.innerText()), ${msg}).toBeGreaterThanOrEqual(before${n});`); break;
        default: return skip('unknown change');
      }
      return out;
    }
    default:
      return skip('this kind of expectation is reported but not asserted automatically');
  }
}

const KEY_MOD = { __proto__: null, ctrl: 'Control', meta: 'Meta', alt: 'Alt', shift: 'Shift' };

function stepCode(s, origin) {
  const url = (u) => {
    if (origin && String(u).startsWith(origin)) return `BASE + ${q(String(u).slice(origin.length) || '/')}`;
    return q(u);
  };
  switch (s.type) {
    case 'open': case 'goto': return [`await page.goto(${url(s.url)});`];
    case 'reload': return ['await page.reload();'];
    case 'back': return ['await page.goBack();'];
    default: break;
  }
  const L = locatorOf(s.el);
  if (s.type === 'key') {
    const combo = [...(s.mods || []).map((m) => KEY_MOD[m] || m), s.key === ' ' ? 'Space' : s.key].join('+');
    return [L && s.el && s.el.sel !== 'body' ? `await ${L}.press(${q(combo)});` : `await page.keyboard.press(${q(combo)});`];
  }
  // A click on empty space is sent to that element directly. Playwright's click() aims at the
  // middle of the box, where some button or link is likely to be.
  if (s.background) return [`await ${L || "page.locator('body')"}.dispatchEvent('click');`];
  if (!L) return ['// (no stable locator was recorded for this step - add one here)'];
  switch (s.type) {
    case 'click': return [`await ${L}.click();`];
    case 'dblclick': return [`await ${L}.dblclick();`];
    case 'rclick': return [`await ${L}.click({ button: 'right' });`];
    case 'fill':
      if (s.masked) return [`await ${L}.fill(process.env.EXPECT_SECRET ?? ''); // value was masked when recorded`];
      return [`await ${L}.fill(${q(s.value ?? '')});`];
    case 'select': return [s.optionText ? `await ${L}.selectOption({ label: ${q(s.optionText)} });` : `await ${L}.selectOption(${q(s.value ?? '')});`];
    case 'check': return [`await ${L}.check();`];
    case 'uncheck': return [`await ${L}.uncheck();`];
    case 'upload': return [`// await ${L}.setInputFiles('path/to/${String(s.value || 'file').split(/[\\/]/).pop()}');`];
    case 'submit': return [`await ${L}.evaluate((form) => (form as HTMLFormElement).requestSubmit());`];
    default: return [`// unsupported step type: ${s.type}`];
  }
}

/**
 * @param {object} analysis  result of analyze()
 * @param {{ baseUrl?: string }} opts
 * @returns {string} TypeScript source of a Playwright test
 */
export function toPlaywright(analysis, opts = {}) {
  let origin = '';
  try { origin = new URL(analysis.env.url).origin; } catch { origin = ''; }
  const base = opts.baseUrl || origin || 'http://localhost:3000';
  const need = { num: false, console: false, network: false };

  const before = new Map();
  const after = new Map();
  const push = (map, key, lines) => { if (!map.has(key)) map.set(key, []); map.get(key).push(...lines); };
  const lastStep = analysis.steps.length ? analysis.steps[analysis.steps.length - 1].n : 0;
  let n = 0;
  for (const it of analysis.items) {
    for (const c of it.checks) {
      const at = (c.timing && c.timing.afterStep) || it.afterStep || lastStep || 0;
      if (c.status === 'note') {
        push(after, at, [`// Note from the reporter: "${oneLine(it.utterance.text)}"`]);
        continue;
      }
      n += 1;
      const g = genCheck(c, it, n, need);
      // Baselines and request marks must be taken before the step the expectation is about.
      const trigger = c.timing && c.timing.triggerId ? at : 0;
      if (g.before.length) push(before, trigger, g.before);
      push(after, at, ['', ...g.after]);
    }
  }

  const body = [];
  for (const line of before.get(0) || []) body.push(line);
  for (const line of after.get(0) || []) body.push(line);
  for (const s of analysis.steps) {
    body.push('');
    body.push(`// ${s.n}. ${oneLine(s.text)}`);
    for (const line of before.get(s.n) || []) body.push(line);
    body.push(...stepCode(s, origin));
    for (const line of after.get(s.n) || []) body.push(line);
  }

  const out = [];
  out.push('// Generated by EXPECT (Said ≠ Seen) from a recorded reproduction.');
  out.push('//');
  out.push('// Each "Said:" line is what the reporter expected, in their own words, placed after the step');
  out.push('// they said it about. Assertions are soft, so one run reports every mismatch.');
  out.push('//');
  out.push('//   npx playwright test            run it');
  out.push('//   EXPECT_BASE_URL=https://staging.example.com npx playwright test   run it against another build');
  out.push('');
  out.push("import { test, expect } from '@playwright/test';");
  out.push('');
  out.push(`const BASE = process.env.EXPECT_BASE_URL ?? ${q(base)};`);
  out.push('const soft = expect.configure({ soft: true });');
  if (need.num) out.push("const num = (text: string) => Number((text.match(/-?\\d[\\d,]*(?:\\.\\d+)?/)?.[0] ?? 'NaN').replace(/,/g, ''));");
  out.push('');
  out.push(`test(${q(analysis.title)}, async ({ page }) => {`);
  if (need.console) {
    out.push('  const consoleErrors: string[] = [];');
    out.push("  // The browser's own \"Failed to load resource\" lines are network noise, not errors the app logged.");
    out.push("  page.on('console', (m) => { if (m.type() === 'error' && !/^Failed to load resource/.test(m.text())) consoleErrors.push(m.text()); });");
    out.push("  page.on('pageerror', (e) => consoleErrors.push(e.message));");
  }
  if (need.network) {
    out.push('  const requests: { method: string; url: string; status: number; failed: boolean }[] = [];');
    out.push("  page.on('response', (r) => { const t = r.request().resourceType(); if (t === 'fetch' || t === 'xhr') requests.push({ method: r.request().method(), url: new URL(r.url()).pathname, status: r.status(), failed: false }); });");
    out.push("  page.on('requestfailed', (r) => { const t = r.resourceType(); if (t === 'fetch' || t === 'xhr') requests.push({ method: r.method(), url: new URL(r.url()).pathname, status: 0, failed: true }); });");
  }
  for (const line of body) out.push(line ? `  ${line}` : '');
  out.push('});');
  return out.join('\n').replace(/\n{3,}/g, '\n\n') + '\n';
}
