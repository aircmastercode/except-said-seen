// The vocabulary EXPECT understands. Kept as data so it is easy to audit and extend.

// ---------------------------------------------------------------------------
// States an element can be expected to be in.  phrase -> canonical state
// ---------------------------------------------------------------------------
const STATE_PHRASES = {
  __proto__: null,
  disabled: ['disabled', 'disable', 'greyed out', 'grayed out', 'greyed', 'grayed', 'unclickable', 'not clickable',
    'non clickable', 'locked', 'blocked', 'deactivated', 'unavailable', 'frozen', 'dimmed', 'faded'],
  enabled: ['enabled', 'enable', 'clickable', 'activated', 'usable', 'available', 'unlocked', 'tappable', 'pressable'],
  checked: ['checked', 'ticked', 'check marked'],
  unchecked: ['unchecked', 'unticked', 'deselected', 'un checked', 'un ticked'],
  selected: ['selected', 'chosen', 'picked', 'highlighted', 'current', 'pressed'],
  unselected: ['unselected', 'un selected'],
  // These four pairs mean different things on different elements ("active" on a tab is
  // "selected", on a button "enabled"); the evaluator decides once it knows what was named.
  active: ['active'],
  inactive: ['inactive'],
  on: ['on', 'turned on', 'switched on', 'toggled on'],
  off: ['off', 'turned off', 'switched off', 'toggled off'],
  open: ['open', 'opened'],
  closed: ['closed'],
  expanded: ['expanded', 'unfolded'],
  collapsed: ['collapsed', 'folded'],
  visible: ['visible', 'shown', 'showing', 'displayed', 'present', 'there', 'on screen', 'on the screen', 'on the page',
    'up', 'rendered', 'in view', 'available to see', 'popped up'],
  hidden: ['hidden', 'invisible', 'gone', 'removed', 'dismissed', 'absent', 'away', 'missing',
    'cleared away', 'out of view'],
  focused: ['focused', 'focussed', 'in focus'],
  empty: ['empty', 'blank', 'cleared', 'clear', 'reset', 'emptied', 'wiped'],
  filled: ['filled', 'filled in', 'filled out', 'populated', 'prefilled', 'pre filled', 'pre populated', 'prepopulated', 'non empty', 'defined', 'non null', 'set'],
  required: ['required', 'mandatory', 'compulsory'],
  optional: ['optional'],
  readonly: ['read only', 'readonly', 'uneditable', 'non editable', 'not editable'],
  editable: ['editable'],
  invalid: ['invalid', 'in error', 'marked invalid', 'marked as invalid', 'in an error state', 'flagged'],
  valid: ['valid', 'marked valid'],
  busy: ['loading', 'spinning', 'busy', 'in progress', 'processing', 'pending']
};

export const STATE_OPPOSITE = {
  __proto__: null,
  disabled: 'enabled', enabled: 'disabled',
  checked: 'unchecked', unchecked: 'checked',
  selected: 'unselected', unselected: 'selected',
  visible: 'hidden', hidden: 'visible',
  focused: 'blurred', blurred: 'focused',
  empty: 'filled', filled: 'empty',
  required: 'optional', optional: 'required',
  readonly: 'editable', editable: 'readonly',
  invalid: 'valid', valid: 'invalid',
  busy: 'idle', idle: 'busy',
  active: 'inactive', inactive: 'active',
  on: 'off', off: 'on',
  open: 'closed', closed: 'open',
  expanded: 'collapsed', collapsed: 'expanded'
};

/** phrase -> state, longest phrases first so "greyed out" wins over "greyed". */
export const STATE_LOOKUP = (() => {
  const pairs = [];
  for (const [state, phrases] of Object.entries(STATE_PHRASES)) for (const p of phrases) pairs.push([p, state]);
  pairs.sort((a, b) => b[0].length - a[0].length);
  return pairs;
})();

export function lookupState(phrase) {
  const p = phrase.trim();
  for (const [text, state] of STATE_LOOKUP) if (p === text) return state;
  return null;
}

/** How each state reads in a sentence. */
export const STATE_WORDS = {
  __proto__: null,
  disabled: 'disabled', enabled: 'enabled', checked: 'checked', unchecked: 'not checked', selected: 'selected',
  unselected: 'not selected', visible: 'visible', hidden: 'not visible', focused: 'focused', blurred: 'not focused',
  empty: 'empty', filled: 'not empty', required: 'required', optional: 'optional', readonly: 'read-only',
  editable: 'editable', invalid: 'marked invalid', valid: 'valid', busy: 'loading', idle: 'not loading',
  active: 'active', inactive: 'not active', on: 'on', off: 'off', open: 'open', closed: 'closed',
  expanded: 'expanded', collapsed: 'collapsed'
};

// ---------------------------------------------------------------------------
// "Kinds": things users name by what they are rather than by their label.
// ---------------------------------------------------------------------------
const KIND_PHRASES = {
  __proto__: null,
  error: ['error', 'errors', 'error message', 'error messages', 'error msg', 'error toast', 'error alert', 'error banner',
    'error notification', 'error popup', 'error text', 'error state', 'validation error', 'validation errors',
    'validation message', 'validation', 'failure message', 'failure', 'warning', 'warning message', 'red message',
    'error label', 'inline error', 'problem'],
  success: ['success', 'success message', 'success toast', 'success banner', 'success alert', 'success notification',
    'success popup', 'success state', 'confirmation', 'confirmation message', 'thank you message', 'green message',
    'success text'],
  toast: ['toast', 'toasts', 'notification', 'notifications', 'snackbar', 'snack bar', 'flash message', 'flash',
    'banner', 'alert', 'message', 'toast message', 'popup message', 'feedback', 'feedback message'],
  dialog: ['dialog', 'dialogue', 'dialog box', 'modal', 'modal dialog', 'overlay', 'drawer', 'sheet', 'lightbox',
    'confirmation dialog', 'confirm dialog', 'confirmation popup', 'confirmation modal', 'prompt', 'side panel'],
  popup: ['popup', 'pop up', 'popover', 'pop over'],
  spinner: ['spinner', 'loader', 'loading indicator', 'loading spinner', 'loading state', 'loading icon', 'loading animation',
    'loading', 'progress bar', 'progress indicator', 'skeleton', 'loading screen', 'loading message'],
  tooltip: ['tooltip', 'tool tip', 'hint', 'helper text', 'help text'],
  menu: ['dropdown menu', 'menu', 'context menu', 'options menu', 'suggestions', 'autocomplete', 'suggestion list', 'options list']
};

export const KIND_LOOKUP = (() => {
  const pairs = [];
  for (const [kind, phrases] of Object.entries(KIND_PHRASES)) for (const p of phrases) pairs.push([p, kind]);
  pairs.sort((a, b) => b[0].length - a[0].length);
  return pairs;
})();

/**
 * Split a target phrase into a kind and whatever words are left over.
 * "email error message" -> { kind: 'error', rest: 'email' }
 */
export function splitKind(phrase) {
  const p = ` ${phrase.trim()} `;
  for (const [text, kind] of KIND_LOOKUP) {
    const idx = p.indexOf(` ${text} `);
    if (idx !== -1) {
      const rest = (p.slice(0, idx) + ' ' + p.slice(idx + text.length + 1)).replace(/\s+/g, ' ').trim();
      return { kind, rest, matched: text };
    }
  }
  return null;
}

/** Which recorded element kinds satisfy a spoken kind. */
export const KIND_ACCEPTS = {
  __proto__: null,
  error: ['error'],
  success: ['success'],
  toast: ['toast', 'error', 'success'],
  dialog: ['dialog'],
  popup: ['dialog', 'toast', 'tooltip', 'menu'],
  spinner: ['spinner'],
  tooltip: ['tooltip'],
  menu: ['menu']
};

export const KIND_NOUN = {
  __proto__: null,
  error: 'an error message', success: 'a success message', toast: 'a notification', dialog: 'a dialog',
  popup: 'a popup', spinner: 'a loading indicator', tooltip: 'a tooltip', menu: 'a menu'
};

// Text that reads like an error / a success, used when markup gives no hint.
export const ERROR_TEXT = /\b(error|errors|failed|failure|fails?|invalid|incorrect|wrong|required|missing|denied|declined|rejected|unable|cannot|can't|couldn't|could not|unsuccessful|not allowed|not valid|not found|try again|oops|sorry|problem|went wrong|expired|unauthori[sz]ed|forbidden|too (?:short|long|many|few)|must (?:be|have|contain|match)|please (?:enter|fill|provide|select|check|choose|correct)|is not|does not match|doesn't match|out of stock|insufficient|timed? ?out)\b/i;
export const SUCCESS_TEXT = /\b(success|successful|successfully|placed|confirmed|complete|completed|done|saved|added|updated|created|sent|submitted|paid|thank you|thanks|welcome|congratulations|congrats|approved|verified|all set|you're in|booked|applied|copied|uploaded|deleted|removed)\b/i;

// ---------------------------------------------------------------------------
// Words that say what sort of element is meant ("pay button", "email field").
// ---------------------------------------------------------------------------
export const TYPE_NOUNS = {
  __proto__: null,
  button: 'button', btn: 'button', cta: 'button',
  link: 'link', hyperlink: 'link', anchor: 'link',
  field: 'textbox', input: 'textbox', box: 'textbox', textbox: 'textbox', textarea: 'textbox', textfield: 'textbox',
  checkbox: 'checkbox', tickbox: 'checkbox',
  radio: 'radio',
  dropdown: 'combobox', select: 'combobox', selector: 'combobox', picker: 'combobox', combobox: 'combobox',
  toggle: 'switch', switch: 'switch',
  tab: 'tab',
  image: 'img', picture: 'img', photo: 'img', pic: 'img', img: 'img', icon: 'img', logo: 'img', avatar: 'img', thumbnail: 'img',
  heading: 'heading', header: 'heading', headline: 'heading',
  label: 'text', text: 'text', caption: 'text', copy: 'text',
  badge: 'badge', counter: 'badge', pill: 'badge', chip: 'badge', bubble: 'badge', indicator: 'badge',
  table: 'table', grid: 'table', row: 'row', cell: 'cell', column: 'cell',
  list: 'list', array: 'list', collection: 'list', item: 'listitem', entry: 'listitem', option: 'option', result: 'listitem',
  card: 'card', tile: 'card',
  section: 'region', panel: 'region', area: 'region', block: 'region', pane: 'region', container: 'region',
  sidebar: 'region', footer: 'region', navbar: 'region', toolbar: 'region',
  form: 'form', slider: 'slider', range: 'slider',
  page: 'page', screen: 'page', view: 'page'
};

/** Roles a type hint is satisfied by. */
export const TYPE_ROLES = {
  __proto__: null,
  button: ['button'],
  link: ['link'],
  textbox: ['textbox', 'searchbox', 'spinbutton', 'combobox'],
  checkbox: ['checkbox', 'switch'],
  radio: ['radio'],
  combobox: ['combobox', 'listbox'],
  switch: ['switch', 'checkbox'],
  tab: ['tab'],
  img: ['img'],
  heading: ['heading'],
  table: ['table', 'grid'],
  row: ['row'],
  cell: ['cell', 'gridcell', 'columnheader'],
  list: ['list', 'listbox'],
  listitem: ['listitem', 'option', 'row', 'article'],
  option: ['option', 'menuitem'],
  form: ['form'],
  slider: ['slider']
};

// ---------------------------------------------------------------------------
// Multi-word phrases collapsed to a single token before matching.
// ---------------------------------------------------------------------------
export const COMPOUNDS = [
  [/\bsign[\s-]?in\b/g, 'signin'], [/\blog[\s-]?in\b/g, 'login'], [/\bsign[\s-]?up\b/g, 'signup'],
  [/\blog[\s-]?out\b/g, 'logout'], [/\bsign[\s-]?out\b/g, 'signout'], [/\bcheck[\s-]out\b/g, 'checkout'],
  [/\be[\s-]mail\b/g, 'email'], [/\buser[\s-]name\b/g, 'username'], [/\bpass[\s-]word\b/g, 'password'],
  [/\bdrop[\s-]down\b/g, 'dropdown'], [/\bpop[\s-]up\b/g, 'popup'], [/\bpop[\s-]over\b/g, 'popover'],
  [/\bcheck[\s-]box\b/g, 'checkbox'], [/\btick[\s-]box\b/g, 'checkbox'], [/\btext[\s-]box\b/g, 'textbox'],
  [/\btext[\s-]field\b/g, 'textfield'], [/\btext[\s-]area\b/g, 'textarea'], [/\binput[\s-](?:field|box)\b/g, 'input'],
  [/\bradio[\s-]button\b/g, 'radio'], [/\bcombo[\s-]box\b/g, 'combobox'], [/\bnav[\s-]bar\b/g, 'navbar'],
  [/\bside[\s-]bar\b/g, 'sidebar'], [/\btool[\s-]bar\b/g, 'toolbar'], [/\btool[\s-]tip\b/g, 'tooltip'],
  [/\bsnack[\s-]bar\b/g, 'snackbar'], [/\bsub[\s-]total\b/g, 'subtotal'], [/\bzip[\s-]code\b/g, 'zipcode'],
  [/\bpin[\s-]code\b/g, 'pincode'], [/\bpost(?:al)?[\s-]code\b/g, 'postcode'], [/\bphone[\s-]number\b/g, 'phone'],
  [/\bmobile[\s-]number\b/g, 'mobile'], [/\bhome[\s-]page\b/g, 'homepage'], [/\bwish[\s-]list\b/g, 'wishlist'],
  [/\bpromo[\s-]code\b/g, 'promocode'], [/\bcoupon[\s-]code\b/g, 'coupon']
];

// ---------------------------------------------------------------------------
// Synonyms: words in a group are interchangeable when matching a target.
// ---------------------------------------------------------------------------
const SYNONYM_GROUPS = [
  ['cart', 'basket', 'bag', 'trolley', 'kart'],
  ['pay', 'payment'],
  ['buy', 'purchase'],
  ['checkout', 'check-out'],
  ['login', 'signin'],
  ['logout', 'signout'],
  ['signup', 'register', 'registration'],
  ['remove', 'delete', 'trash', 'discard'],
  ['search', 'find', 'lookup'],
  ['count', 'number', 'quantity', 'qty', 'counter', 'badge'],
  ['total', 'sum', 'amount'],
  ['price', 'cost', 'rate'],
  ['discount', 'coupon', 'promo', 'promocode', 'offer', 'voucher'],
  ['submit', 'send'],
  ['email', 'mail'],
  ['phone', 'mobile', 'contact', 'tel', 'telephone'],
  ['address', 'addr'],
  ['password', 'passcode', 'pwd', 'pass'],
  ['username', 'userid', 'user'],
  ['image', 'picture', 'photo', 'img', 'pic'],
  ['message', 'msg'],
  ['notification', 'notif', 'toast', 'snackbar'],
  ['item', 'product', 'entry'],
  ['close', 'dismiss'],
  ['next', 'continue', 'proceed'],
  ['back', 'previous', 'prev'],
  ['edit', 'update', 'modify'],
  ['menu', 'nav', 'navigation', 'navbar'],
  ['home', 'homepage'],
  ['profile', 'account'],
  ['settings', 'preferences', 'config', 'configuration'],
  ['zipcode', 'pincode', 'postcode', 'zip', 'pin', 'postal'],
  ['order', 'orders'],
  ['dialog', 'modal', 'popup'],
  ['button', 'btn'],
  ['error', 'err'],
  ['description', 'desc', 'details'],
  ['title', 'heading', 'headline'],
  ['first', '1st'], ['second', '2nd'], ['third', '3rd'],
  ['plus', 'increment', 'increase'],
  ['minus', 'decrement', 'decrease'],
  ['wishlist', 'favorites', 'favourites', 'saved'],
  ['subtotal', 'sub'],
  ['character', 'char', 'chars', 'characters'], ['number', 'num', 'no'], ['maximum', 'max'], ['minimum', 'min'], ['average', 'avg'],
  ['information', 'info'], ['amount', 'amt'], ['previous', 'prev'], ['label', 'lbl'], ['text', 'txt'], ['value', 'val'], ['column', 'col'],
  ['language', 'lang'], ['option', 'opt'], ['category', 'cat'], ['customer', 'cust'], ['transaction', 'txn'], ['balance', 'bal'],
  ['percent', 'pct', 'percentage'], ['reference', 'ref'], ['document', 'doc'], ['application', 'app'], ['administrator', 'admin'],
  ['authentication', 'auth'], ['navigation', 'nav'], ['organisation', 'organization', 'org'], ['department', 'dept'], ['invoice', 'inv'],
  ['shipping', 'delivery'],
  ['tax', 'gst', 'vat']
];

export const SYNONYMS = (() => {
  const map = new Map();
  SYNONYM_GROUPS.forEach((group, idx) => group.forEach((w) => map.set(w, idx)));
  return map;
})();

export function areSynonyms(a, b) {
  const ga = SYNONYMS.get(a);
  if (ga !== undefined && ga === SYNONYMS.get(b)) return true;
  return sameWord(a, b);
}

// The same word, written short: what developers do to the names of fields. Unlike the looser
// groups above ("discount" and "coupon" mean much the same on a page), these are safe to treat
// as one name anywhere, including the keys of a response.
const SAME_WORD_GROUPS = [
  ['login', 'signin'], ['logout', 'signout'], ['quantity', 'qty'], ['message', 'msg'], ['address', 'addr'], ['password', 'pwd', 'passwd'],
  ['image', 'img'], ['picture', 'pic'], ['description', 'desc'], ['button', 'btn'], ['error', 'err'], ['telephone', 'tel', 'phone'],
  ['configuration', 'config', 'cfg'], ['navigation', 'nav'], ['previous', 'prev'], ['notification', 'notif'], ['email', 'mail'],
  ['zipcode', 'zip', 'postcode', 'postal'], ['pincode', 'pin'], ['percent', 'pct', 'percentage'], ['reference', 'ref'], ['document', 'doc'],
  ['application', 'app'], ['administrator', 'admin'], ['authentication', 'auth'], ['organisation', 'organization', 'org'],
  ['department', 'dept'], ['invoice', 'inv'], ['identifier', 'id'], ['number', 'num'], ['amount', 'amt'], ['information', 'info'],
  ['repository', 'repo'], ['environment', 'env'], ['maximum', 'max'], ['minimum', 'min'], ['average', 'avg'], ['count', 'cnt'],
  ['timestamp', 'ts'], ['language', 'lang'], ['location', 'loc'], ['source', 'src'], ['destination', 'dest', 'dst'], ['temperature', 'temp'],
  ['first', '1st'], ['second', '2nd'], ['third', '3rd'], ['username', 'userid'], ['statistics', 'stats'], ['parameters', 'params'],
  ['arguments', 'args'], ['latitude', 'lat'], ['longitude', 'lng', 'lon'], ['category', 'cat'], ['specification', 'spec'],
  ['transaction', 'txn', 'tx'], ['account', 'acct'], ['currency', 'ccy'], ['version', 'ver'], ['value', 'val'], ['length', 'len'], ['index', 'idx'],
  ['created', 'createdat'], ['updated', 'updatedat'], ['mobile', 'mob'], ['subscription', 'sub'], ['product', 'prod'], ['customer', 'cust']
];
const SAME_WORD = (() => {
  const map = new Map();
  SAME_WORD_GROUPS.forEach((group, idx) => group.forEach((w) => map.set(w, idx)));
  return map;
})();

// Two words that are written as one on a page ("Username") are often two in a response:
// { "user": { "name": ... } }, "zip_code", "phoneNumber".
export const COMPOUND_PARTS = {
  __proto__: null,
  username: ['user', 'name'], zipcode: ['zip', 'code'], pincode: ['pin', 'code'], postcode: ['post', 'code'], promocode: ['promo', 'code'],
  subtotal: ['sub', 'total'], homepage: ['home', 'page'], wishlist: ['wish', 'list'], textfield: ['text', 'field'], checkout: ['check', 'out'],
  signin: ['sign', 'in'], signup: ['sign', 'up'], signout: ['sign', 'out'], login: ['log', 'in'], logout: ['log', 'out']
};

/** Is one of these the other, written short? */
export function sameWord(a, b) {
  const ga = SAME_WORD.get(a);
  return ga !== undefined && ga === SAME_WORD.get(b);
}

// Words that carry no information about which element is meant.
export const TARGET_STOPWORDS = new Set([
  'the', 'a', 'an', 'my', 'our', 'your', 'this', 'that', 'these', 'those', 'its', 'their', 'his', 'her',
  'of', 'in', 'on', 'at', 'for', 'to', 'from', 'with', 'by', 'and', 'or', 'is', 'are', 'be', 'it', 'there', 'here',
  'current', 'currently', 'whole', 'entire', 'any', 'some', 'all', 'each', 'every', 'new', 'same', 'one',
  'value', 'content', 'contents', 'element', 'thing', 'things', 'stuff', 'inside', 'within', 'under', 'above',
  'below', 'near', 'next', 'beside', 'top', 'bottom', 'left', 'right', 'side', 'part', 'little', 'small', 'big',
  'main', 'which', 'what', 'where', 'displayed', 'shown', 'showing', 'visible', 'now', 'also', 'just', 'still'
]);

// ---------------------------------------------------------------------------
// Verbs
// ---------------------------------------------------------------------------
export const ACTION_VERBS = ['double click', 'right click', 'click', 'press', 'tap', 'hit', 'push', 'select', 'choose', 'pick',
  'type', 'enter', 'input', 'fill', 'fill in', 'fill out', 'write', 'submit', 'send', 'open', 'close', 'go', 'navigate',
  'visit', 'add', 'remove', 'delete', 'clear', 'hover', 'scroll', 'check', 'uncheck', 'tick', 'untick', 'toggle',
  'switch', 'refresh', 'reload', 'search', 'apply', 'save', 'login', 'signin', 'logout', 'signup', 'upload', 'drag',
  'drop', 'focus', 'leave', 'change', 'update', 'edit', 'increase', 'decrease', 'confirm', 'cancel', 'place', 'pay', 'buy'];

// What is done to a service rather than to a page. Many of these are nouns as well ("the order",
// "a post", "the list"), so as the verb of a condition they need a subject: "when I post ...".
export const WIRE_VERBS = ['post', 'call', 'request', 'fetch', 'get', 'put', 'patch', 'create', 'query', 'invoke', 'trigger', 'mention',
  'curl', 'run', 'ask', 'message', 'ping', 'dm', 'reply', 'react', 'invite', 'publish', 'queue', 'schedule', 'start', 'restart',
  'deploy', 'import', 'export', 'sync', 'retry', 'approve', 'reject', 'refund', 'charge', 'order', 'register', 'subscribe',
  'unsubscribe', 'list', 'read', 'look up', 'lookup', 'authenticate', 'authorize', 'list', 'receive'];

/** Base forms the parser recognises after "should". Past participles map back to these. */
export const PARTICIPLES = {
  __proto__: null,
  shown: 'show', been: 'be', said: 'say', gone: 'go', got: 'get', gotten: 'get', seen: 'see', had: 'have',
  taken: 'take', become: 'become', come: 'come', given: 'give', kept: 'keep', led: 'lead', sent: 'send',
  brought: 'bring', stayed: 'stay', remained: 'remain', appeared: 'appear', disappeared: 'disappear',
  displayed: 'display', increased: 'increase', decreased: 'decrease', changed: 'change', updated: 'update',
  opened: 'open', closed: 'close', failed: 'fail', succeeded: 'succeed', returned: 'return', navigated: 'navigate',
  redirected: 'redirect', popped: 'pop', loaded: 'load', rendered: 'render', contained: 'contain',
  included: 'include', matched: 'match', equaled: 'equal', equalled: 'equal', read: 'read', listed: 'list',
  worked: 'work', dropped: 'drop', reduced: 'reduce', refreshed: 'refresh', vanished: 'vanish',
  dismissed: 'dismiss', cleared: 'clear', started: 'start', ended: 'end', landed: 'land', moved: 'move',
  called: 'call', fired: 'fire', hit: 'hit', responded: 'respond', thrown: 'throw', logged: 'log',
  told: 'tell', printed: 'print', stated: 'state', mentioned: 'mention', grown: 'grow', risen: 'rise', fallen: 'fall'
};

/** Third-person present forms -> base form, used when a sentence has no "should". */
export const THIRD_PERSON = {
  __proto__: null,
  shows: 'show', says: 'say', displays: 'display', reads: 'read', contains: 'contain', includes: 'include',
  equals: 'equal', appears: 'appear', opens: 'open', closes: 'close', disappears: 'disappear',
  increases: 'increase', decreases: 'decrease', stays: 'stay', remains: 'remain', goes: 'go',
  navigates: 'navigate', redirects: 'redirect', returns: 'return', fails: 'fail', succeeds: 'succeed',
  works: 'work', changes: 'change', updates: 'update', loads: 'load', takes: 'take', becomes: 'become',
  gets: 'get', pops: 'pop', comes: 'come', lists: 'list', matches: 'match', starts: 'start', ends: 'end',
  lands: 'land', renders: 'render', exists: 'exist', drops: 'drop', vanishes: 'vanish', mentions: 'mention',
  states: 'state', gives: 'give', responds: 'respond', fires: 'fire', calls: 'call', sends: 'send', throws: 'throw',
  logs: 'log', keeps: 'keep', turns: 'turn', looks: 'look', seems: 'seem', hides: 'hide', clears: 'clear',
  refreshes: 'refresh', reduces: 'reduce', grows: 'grow', rises: 'rise', falls: 'fall', moves: 'move', leads: 'lead',
  brings: 'bring', tells: 'tell', prints: 'print', dismisses: 'dismiss', collapses: 'collapse', expands: 'expand'
};

// Visual properties EXPECT does not check yet; it says so instead of guessing.
export const VISUAL_WORDS = /\b(red|green|blue|yellow|orange|purple|pink|black|white|grey|gray|bold|italic|underlined|bigger|smaller|larger|wider|taller|centered|centred|aligned|rounded|blurry|blurred|transparent|opaque|bright|dark|colou?red|animated|smooth)\b/;

// Words too vague to turn into a check.
export const VAGUE_WORDS = /^(function|be functional|be fine|be ok|be okay|be correct|be right|be good|behave|be better|be faster|be nice|make sense|be fixed|be broken|break|not break|look good|look right|look fine|look correct|look okay|look ok|feel right|be proper|be normal)\b/;

// ---------------------------------------------------------------------------
// Hinglish (romanised Hindi mixed with English), common in Indian teams.
// Each rule rewrites a Hinglish construction into the English the parser knows.
// ---------------------------------------------------------------------------
// Only words that are unmistakably Hindi trigger the Hinglish path; short particles such as
// "ka", "par" or "se" are too easily confused with English words or product names.
export const HINGLISH_MARKERS = /\b(chahiye|chahie|chaiye|chaahiye|hona|honi|nahi|nahin|nhi|dikhna|dikhni|dikhne|aana|aani|aane|mujhe|humein|koi|kuch|khali|khaali|khulna|hoga|hogi|honge|rehna|rahna|badhna|ghatna|likha)\b/;

export const HINGLISH_NUMBERS = {
  __proto__: null,
  ek: 1, do: 2, teen: 3, tin: 3, char: 4, chaar: 4, paanch: 5, panch: 5, chhe: 6, chhah: 6, che: 6, saat: 7,
  aath: 8, ath: 8, nau: 9, das: 10, gyarah: 11, barah: 12, bees: 20, pachas: 50, sau: 100, hazaar: 1000, hazar: 1000,
  shunya: 0, zero: 0
};
