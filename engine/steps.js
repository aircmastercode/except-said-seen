// Recorded actions -> the numbered "Steps to reproduce" a human would write.

import { labelOf, nameOf, isInteractive, isGeneratedId } from './describe.js';
import { pathOf } from './world.js';
import { truncate, squash } from './text.js';

const KEY_NAMES = { __proto__: null, ' ': 'Space', ArrowUp: 'Up arrow', ArrowDown: 'Down arrow', ArrowLeft: 'Left arrow', ArrowRight: 'Right arrow', Escape: 'Escape', Enter: 'Enter' };

function keyName(a) {
  const mods = (a.mods || []).map((m) => ({ ctrl: 'Ctrl', meta: 'Cmd', alt: 'Alt', shift: 'Shift' }[m] || m));
  return [...mods, KEY_NAMES[a.key] || a.key].join('+');
}

/**
 * A click that landed on no control: the page background, or a large unnamed wrapper.
 * It is named for what it was ("an empty part of the page"), not by the text of everything
 * inside the wrapper.
 */
export function isBackgroundClick(a) {
  const el = a && a.el;
  if (!el || !/^(?:click|dblclick|rclick)$/.test(a.type)) return false;
  if (/^(?:body|html|main)$/.test(el.tag || '') || el.role === 'main') return true;
  const stableId = el.testid || (isGeneratedId(el.id) ? '' : el.id);
  return !isInteractive(el) && !el.name && !el.label && !stableId && squash(el.text || '').length > 200;
}

/** Imperative form, for the steps list: `Click "Place order" button`. */
export function describeAction(a) {
  // Something the tester said they did, where it could not be seen.
  if (a.type === 'said') return `${a.text} (as told by the tester)`;
  if (a.type === 'request') {
    const body = a.req && a.req.body ? squash(a.req.body) : '';
    return `Send ${a.method || 'GET'} ${truncate(a.path || '/', 90)}${body ? ` with ${truncate(body, 110)}` : ''}`;
  }
  if (isBackgroundClick(a)) return 'Click an empty part of the page';
  const lbl = a.el ? labelOf(a.el, { ctx: true }) : 'the page';
  switch (a.type) {
    case 'click': return `Click ${lbl}`;
    case 'dblclick': return `Double-click ${lbl}`;
    case 'rclick': return `Right-click ${lbl}`;
    case 'fill':
      if (a.masked) return `Type a value into ${lbl}`;
      return a.value === '' ? `Clear ${lbl}` : `Type "${truncate(a.value, 60)}" into ${lbl}`;
    case 'select': return `Choose "${truncate(a.text || a.value, 50)}" in ${lbl}`;
    case 'check': return `Check ${lbl}`;
    case 'uncheck': return `Uncheck ${lbl}`;
    case 'key': return a.el && a.el.tag !== 'body' ? `Press ${keyName(a)} in ${lbl}` : `Press ${keyName(a)}`;
    case 'upload': return `Upload ${truncate(a.value || 'a file', 50)} to ${lbl}`;
    case 'submit': return `Submit ${lbl}`;
    default: return `${a.type} ${lbl}`;
  }
}

/** Past tense, for "0.4s after you clicked ...". */
export function triggerPhrase(a) {
  if (!a) return 'the page loaded';
  if (a.type === 'request') return `you sent ${a.method || 'GET'} ${truncate(String(a.path || '/').split('?')[0], 50)}`;
  if (a.type === 'said') return `you said "${truncate(a.text, 60)}"`;
  if (isBackgroundClick(a)) return 'you clicked an empty part of the page';
  const name = a.el ? `"${truncate(nameOf(a.el), 40)}"` : 'the page';
  switch (a.type) {
    case 'click': return `you clicked ${name}`;
    case 'dblclick': return `you double-clicked ${name}`;
    case 'rclick': return `you right-clicked ${name}`;
    case 'fill': return `you typed into ${name}`;
    case 'select': return `you chose "${truncate(a.text || a.value, 30)}" in ${name}`;
    case 'check': return `you checked ${name}`;
    case 'uncheck': return `you unchecked ${name}`;
    case 'key': return `you pressed ${keyName(a)}`;
    case 'upload': return `you uploaded a file to ${name}`;
    case 'submit': return `you submitted ${name}`;
    default: return `your last action on ${name}`;
  }
}

/**
 * The element as it is usually labelled. A button that flashes "Added" for a second after a
 * click is still the "Add to cart" button; a step should not be named after the flash.
 */
function settledElement(world, a) {
  const el = a.el;
  if (!el || !el.eid) return el;
  // Only relevant when the same element was acted on moments earlier.
  const earlier = world.actions.filter((p) => p.el && p.el.eid === el.eid && p.t < a.t && a.t - p.t < 2500).pop();
  if (!earlier) return el;
  const versions = (world.hist.get(el.eid) || []).filter((v) => v.d);
  const label = (d) => `${d.name || ''}|${d.text || ''}`;
  const at = (t) => { let i = -1; for (let k = 0; k < versions.length; k++) { if (versions[k].t <= t) i = k; else break; } return i; };
  const before = at(earlier.t - 1);          // how it was labelled before the earlier action
  const current = at(a.t);
  if (before === -1 || current === -1 || current === before) return el;
  const was = versions[before].d;
  const now = versions[current].d;
  if (label(now) === label(was)) return el;
  // The label changed after the earlier action. It is a flash if it goes back by itself shortly after.
  const next = versions[current + 1];
  const flash = next && next.t - versions[current].t < 2500 && label(next.d) === label(was);
  return flash ? { ...el, name: was.name, text: was.text } : el;
}

/**
 * @param {import('./world.js').World} world
 * @returns {{ n, t, type, text, actionId?, action?, url? }[]}
 */
export function buildSteps(world) {
  const items = [];
  const first = world.pages[0];
  if (first) items.push({ t: first.t, type: 'open', text: `Open ${first.url}`, url: first.url });
  else if (world.service) items.push({ t: world.t0, type: 'service', text: `Start with the service at ${world.service.url}`, url: world.service.url });

  for (const a of world.actions) {
    if (a.type === 'said') { items.push({ t: a.t, type: 'said', text: describeAction(a), actionId: a.id, action: a }); continue; }
    if (a.type === 'request') {
      const sent = a.req || {};
      const h = sent.headers || {};
      // Only the headers that change what the service does; the rest belong to whoever sent it.
      const headers = {};
      for (const k of ['authorization', 'cookie', 'x-api-key', 'accept-language', 'x-requested-with', 'idempotency-key', 'if-match', 'if-none-match']) if (h[k] && h[k] !== '*') headers[k] = h[k];
      for (const [k, v] of Object.entries(h)) if (/^x-(?!forwarded|real-ip|request-id|amzn|envoy|b3)/.test(k) && !(k in headers)) headers[k] = v;
      items.push({
        t: a.t, type: 'request', text: describeAction(a), actionId: a.id, action: a,
        request: { method: a.method || 'GET', path: a.path || '/', body: sent.body, contentType: h['content-type'], headers, note: sent.note }
      });
      continue;
    }
    items.push({ t: a.t, type: a.type, text: describeAction({ ...a, el: settledElement(world, a) }), actionId: a.id, action: a, background: isBackgroundClick(a) || undefined });
  }

  // Page loads the user caused directly (typed a URL, hit reload) rather than by clicking something.
  for (const p of world.pages.slice(1)) {
    const prev = world.lastActionAtOrBefore(p.t);
    if (prev && p.t - prev.t < 4000) continue;
    const text = p.nav === 'reload' ? 'Reload the page' : p.nav === 'back_forward' ? `Go back/forward to ${pathOf(p.url)}` : `Go to ${p.url}`;
    items.push({ t: p.t, type: p.nav === 'reload' ? 'reload' : 'goto', text, url: p.url });
  }
  for (const n of world.navs) {
    if (n.how !== 'popstate') continue;
    const prev = world.lastActionAtOrBefore(n.t);
    if (prev && n.t - prev.t < 1500) continue;
    items.push({ t: n.t, type: 'back', text: `Go back/forward to ${pathOf(n.url)}`, url: n.url });
  }

  items.sort((a, b) => a.t - b.t);
  return items.map((s, i) => ({ n: i + 1, ...s }));
}
