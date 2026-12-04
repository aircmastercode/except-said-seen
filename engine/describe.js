// How recorded elements are named in sentences ("the "Place order" button").

import { squash, truncate, tokenize, capitalize } from './text.js';

const ROLE_NOUN = {
  __proto__: null,
  button: 'button', link: 'link', textbox: 'field', searchbox: 'search field', spinbutton: 'field',
  checkbox: 'checkbox', radio: 'radio button', combobox: 'dropdown', listbox: 'list', switch: 'switch',
  tab: 'tab', img: 'image', heading: 'heading', dialog: 'dialog', alertdialog: 'dialog', alert: 'message',
  status: 'message', menuitem: 'menu item', option: 'option', slider: 'slider', progressbar: 'progress bar',
  table: 'table', row: 'row', listitem: 'item', form: 'form', navigation: 'navigation'
};

const NOISE_SUFFIX = /(?:^|\s)(?:btn|button|input|field|lbl|label|txt|text|el|elem|element|container|wrapper|wrap|box|div|span|cta)$/i;

/** "cart-count" -> "Cart count"; "placeOrderBtn" -> "Place order" */
export function humanize(identifier) {
  const words = tokenize(identifier);
  if (!words.length) return '';
  let s = words.join(' ');
  const trimmed = s.replace(NOISE_SUFFIX, '').trim();
  if (trimmed) s = trimmed;
  return capitalize(s);
}

const looksLikeValue = (text) => /^[\s₹$€£]*[-+]?[\d.,]+\s*%?[\s\w]{0,6}$/.test(text) || text.length <= 2;

// Framework-generated ids (":r1:", "ember123", "radix-12", long hashes) say nothing to a human.
export function isGeneratedId(id) {
  return !id || /^:|^(?:ember|radix|headlessui|react-aria|mui|rc|el|input|field|id|uid|__next)[-_:]?\d|[0-9a-f]{8,}|\d{4,}/i.test(id);
}

const VALUE_NOUN = /^(?:price|total|subtotal|amount|cost|count|qty|quantity|balance|discount|tax|fee|rating|score|stock|sum|points|credits|percent|percentage)$/;

/** What a bare value is, when only its class says so: <span class="price">₹150</span> is a "Price". */
function valueNoun(d) {
  for (const cls of String(d.cls || '').split(/\s+/)) {
    const words = tokenize(cls);
    if (words.length && words.length <= 3 && words.some((w) => VALUE_NOUN.test(w))) return capitalize(words.join(' '));
  }
  return '';
}

/** True when the element has no name of its own and is described by what kind of value it is. */
function namedByClass(d) {
  const stableId = d.testid || (isGeneratedId(d.id) ? '' : d.id);
  const text = squash(d.text || '');
  return !d.name && !d.label && !stableId && Boolean(text) && looksLikeValue(text) && Boolean(valueNoun(d));
}

/** The words a person would use for this element. */
export function nameOf(d) {
  if (!d) return '';
  const text = squash(d.text || '');
  const stableId = d.testid || (isGeneratedId(d.id) ? '' : d.id);
  if (d.name && !(looksLikeValue(d.name) && stableId)) return truncate(d.name, 60);
  if (d.label) return truncate(d.label, 60);
  // No accessible name: what a developer called it is steadier than what it currently shows
  // (a status line is "Status", whatever it says right now).
  if (stableId && humanize(stableId)) return humanize(stableId);
  if (namedByClass(d)) return valueNoun(d);
  if (text && text.length <= 48) return text;
  if (d.placeholder) return truncate(d.placeholder, 60);
  if (stableId) return humanize(stableId);
  if (d.nameAttr) return humanize(d.nameAttr);
  if (text) return truncate(text, 48);
  return d.role || d.tag || 'element';
}

export function roleNoun(d) {
  if (!d) return '';
  if (ROLE_NOUN[d.role]) return ROLE_NOUN[d.role];
  const kinds = d.kinds || [];
  if (kinds.includes('dialog')) return 'dialog';
  if (kinds.includes('toast')) return 'notification';
  if (kinds.includes('badge')) return 'badge';
  if (kinds.includes('spinner')) return 'loading indicator';
  return '';
}

/** Does naming the place add nothing? ("Increase Mysore Pak" in "Quantity of Mysore Pak") */
function sayTheSame(name, where) {
  const a = name.toLowerCase();
  const b = where.toLowerCase();
  if (a.includes(b)) return true;
  const words = tokenize(where).filter((w) => w.length > 2);
  const mine = new Set(tokenize(name));
  const shared = words.filter((w) => mine.has(w)).length;
  return shared >= 2 || (words.length > 0 && shared === words.length);
}

/** `"Place order" button`, `"Cart count"`, `"Email" field`, `"Price" in "Masala Chai"` */
export function labelOf(d, { ctx = false } = {}) {
  if (!d) return 'the element';
  // A field of a response is referred to by its path, as given by whoever described it.
  if (d.as) return d.as;
  const name = nameOf(d);
  const noun = roleNoun(d);
  let label = `"${name}"`;
  if (noun && !new RegExp(`\\b${noun}\\b`, 'i').test(name)) label += ` ${noun}`;
  // Where it is, when that helps tell it apart ("Add to cart" in "Masala Chai"). Page furniture does not.
  // A name taken from a class ("Price") says little without where it is.
  const where = (ctx || namedByClass(d)) && d.ctx ? d.ctx.split(' › ').pop() : '';
  if (where && !/^(?:header|footer|navigation|sidebar|main)$/i.test(where) && !sayTheSame(name, where)) {
    label += ` in "${truncate(where, 40)}"`;
  }
  return label;
}

/**
 * Is `b` what `a` was? Apps often rebuild part of the page, so "the cart total" before a click
 * and after it can be two different DOM elements.
 */
export function sameThing(a, b) {
  if (!a || !b) return false;
  if (a.eid && a.eid === b.eid) return true;
  if (a.tag !== b.tag) return false;
  if (a.testid || b.testid) return a.testid === b.testid;
  const idA = isGeneratedId(a.id) ? '' : a.id;
  const idB = isGeneratedId(b.id) ? '' : b.id;
  if (idA || idB) return idA === idB;
  // Same place in the page, same role, and it answers to the same name.
  if (!a.sel || a.sel !== b.sel || (a.role || '') !== (b.role || '')) return false;
  if ((a.ctx || '') !== (b.ctx || '')) return false;
  return !isInteractive(a) || nameOf(a) === nameOf(b);
}

/** What the element currently shows: its value for form controls, its text otherwise. */
export function shownText(d) {
  if (!d) return '';
  // A dropdown shows the label of what is chosen ("All roles"), whatever value it submits.
  if (d.tag === 'select') return squash(d.text || '') || String(d.value ?? '');
  if (isFormControl(d) && d.value !== undefined && d.value !== null) return String(d.value);
  return squash(d.text || '');
}

export function isFormControl(d) {
  return Boolean(d) && (/^(?:input|textarea|select)$/.test(d.tag || '') || /^(?:textbox|searchbox|spinbutton|combobox|slider)$/.test(d.role || '') || d.editable === true);
}

export function isInteractive(d) {
  return Boolean(d) && (isFormControl(d) || /^(?:button|link|checkbox|radio|switch|tab|menuitem|option)$/.test(d.role || '') || /^(?:button|a|summary)$/.test(d.tag || ''));
}

export function isCheckable(d) {
  return Boolean(d) && (/^(?:checkbox|radio|switch|menuitemcheckbox|menuitemradio)$/.test(d.role || '') || Boolean(d.st && d.st.checkable));
}
