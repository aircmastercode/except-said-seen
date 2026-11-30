// Recorded actions -> the numbered "Steps to reproduce" a human would write.

import { labelOf, nameOf } from './describe.js';
import { pathOf } from './world.js';
import { truncate } from './text.js';

const KEY_NAMES = { ' ': 'Space', ArrowUp: 'Up arrow', ArrowDown: 'Down arrow', ArrowLeft: 'Left arrow', ArrowRight: 'Right arrow', Escape: 'Escape', Enter: 'Enter' };

function keyName(a) {
  const mods = (a.mods || []).map((m) => ({ ctrl: 'Ctrl', meta: 'Cmd', alt: 'Alt', shift: 'Shift' }[m] || m));
  return [...mods, KEY_NAMES[a.key] || a.key].join('+');
}

/** Imperative form, for the steps list: `Click "Place order" button`. */
export function describeAction(a) {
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
  const versions = (world.hist.get(el.eid) || []).filter((v) => v.d);
  if (versions.length < 2) return el;
  const label = (d) => `${d.name || ''}|${d.text || ''}`;
  // How long the element carried each label over the whole recording.
  const held = new Map();
  let current = -1;
  for (let k = 0; k < versions.length; k++) {
    const until = k + 1 < versions.length ? versions[k + 1].t : Math.max(world.t1, versions[k].t);
    const key = label(versions[k].d);
    const prev = held.get(key) || { ms: 0, d: versions[k].d };
    held.set(key, { ms: prev.ms + (until - versions[k].t), d: prev.d });
    if (versions[k].t <= a.t) current = k;
  }
  if (current === -1) return el;
  const now = versions[current].d;
  const shownFor = (current + 1 < versions.length ? versions[current + 1].t : world.t1) - versions[current].t;
  let usual = null;
  for (const [key, v] of held) if (!usual || v.ms > usual.ms) usual = { key, ...v };
  // Only a short-lived label is replaced, and only by the one the element normally carries;
  // a toggle that really changed ("Follow" -> "Following") keeps the label it had when clicked.
  if (usual && usual.key !== label(now) && shownFor < 2500 && usual.ms > shownFor * 2) return { ...el, name: usual.d.name, text: usual.d.text };
  return el;
}

/**
 * @param {import('./world.js').World} world
 * @returns {{ n, t, type, text, actionId?, action?, url? }[]}
 */
export function buildSteps(world) {
  const items = [];
  const first = world.pages[0];
  if (first) items.push({ t: first.t, type: 'open', text: `Open ${first.url}`, url: first.url });

  for (const a of world.actions) {
    items.push({ t: a.t, type: a.type, text: describeAction({ ...a, el: settledElement(world, a) }), actionId: a.id, action: a });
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
