/*
 * EXPECT recorder - runs inside the app under test.
 *
 * It is the "Seen" side of Said ≠ Seen: what you did (actions), what the page showed
 * (incremental snapshots of meaningful elements), what the network returned and what the
 * console logged. It also hosts the small voice HUD that spoken expectations arrive through.
 *
 * Design rules:
 *   - Observe, never alter: listeners are passive and run in the capture phase; the only
 *     DOM it adds is one shadow-rooted HUD element, which it excludes from everything it records.
 *   - Never throw into the page: every entry point is wrapped.
 *   - Nothing leaves the machine except to the EXPECT server this script was loaded from.
 *
 * Loaded by the EXPECT proxy (injected as the first script in <head>) or by a one-line snippet.
 */
(function () {
  'use strict';
  if (window.__EXPECT__) return;
  // A frame inside an already-instrumented page: the outer recorder owns the session.
  try { if (window.parent !== window && window.parent.__EXPECT__) return; } catch (e) { /* cross-origin parent = the studio */ }

  var script = document.currentScript;
  var BASE = (function () {
    try { return new URL(script.getAttribute('src'), location.href).origin + '/__expect__/'; } catch (e) { return location.origin + '/__expect__/'; }
  })();

  // Originals, captured before anything is wrapped, so the recorder never records itself.
  var nativeFetch = window.fetch ? window.fetch.bind(window) : null;
  var NativeXHR = window.XMLHttpRequest;
  var nativeSetTimeout = window.setTimeout.bind(window);
  var nativeClearTimeout = window.clearTimeout.bind(window);
  var nativeSetInterval = window.setInterval.bind(window);
  var now = function () { return Date.now(); };

  var pageId = Math.random().toString(36).slice(2, 7);
  var S = {
    recording: false, session: null, token: null, startedAt: 0, config: {},
    loadedWhileRecording: false, replaying: false
  };
  var queue = [];
  var standby = [];          // early events of this page load, kept until we know if a recording is on
  var batchSeq = 0;
  var sending = Promise.resolve();
  var flushTimer = null;

  // The recorder must never break the page, so its own errors are swallowed. To see them while
  // working on the recorder itself: localStorage.setItem('__expect_debug', '1') and reload.
  var DEBUG = false;
  try { DEBUG = !!window.localStorage.getItem('__expect_debug'); } catch (e) { DEBUG = false; }
  var nativeConsoleError = window.console && console.error ? console.error.bind(console) : function () {};
  function safe(fn) {
    return function () {
      try { return fn.apply(this, arguments); } catch (err) {
        if (DEBUG) nativeConsoleError('[expect recorder]', err);
      }
    };
  }
  function clip(s, n) { s = String(s == null ? '' : s); return s.length > n ? s.slice(0, n - 1) + '…' : s; }
  function squash(s) { return String(s == null ? '' : s).replace(/\s+/g, ' ').trim(); }

  // ---------------------------------------------------------------------------
  // Transport
  // ---------------------------------------------------------------------------

  function emit(ev) {
    if (!ev.t) ev.t = now();
    ev.page = pageId;
    if (S.recording) {
      queue.push(ev);
      if (!flushTimer) flushTimer = nativeSetTimeout(flush, 200);
    } else if (standby.length < 400 && ev.k !== 'snap') {
      standby.push(ev);
    }
  }

  function flush(sync) {
    if (flushTimer) { nativeClearTimeout(flushTimer); flushTimer = null; }
    if (!queue.length || !S.session) return sending;
    var batch = queue;
    queue = [];
    var body = JSON.stringify({ session: S.session, page: pageId, seq: ++batchSeq, sentAt: now(), events: batch });
    if (sync === true) {
      try {
        if (navigator.sendBeacon && navigator.sendBeacon(BASE + 'events', new Blob([body], { type: 'text/plain' }))) return sending;
      } catch (e) { /* fall through to fetch */ }
    }
    if (!nativeFetch) return sending;
    // Batches go out one at a time so the server sees them in order.
    sending = sending.then(function () {
      return nativeFetch(BASE + 'events', { method: 'POST', headers: { 'content-type': 'text/plain' }, body: body, keepalive: body.length < 60000, credentials: 'omit' })
        .catch(function () {
          return nativeFetch(BASE + 'events', { method: 'POST', headers: { 'content-type': 'text/plain' }, body: body, credentials: 'omit' }).catch(function () {});
        });
    });
    return sending;
  }

  function getJSON(path) {
    if (!nativeFetch) return Promise.reject(new Error('no fetch'));
    return nativeFetch(BASE + path, { credentials: 'omit', cache: 'no-store' }).then(function (r) { return r.json(); });
  }
  function postJSON(path, data) {
    return nativeFetch(BASE + path, { method: 'POST', headers: { 'content-type': 'text/plain' }, body: JSON.stringify(data), credentials: 'omit' })
      .then(function (r) { return r.json(); });
  }

  // ---------------------------------------------------------------------------
  // Describing elements
  // ---------------------------------------------------------------------------

  var eids = new WeakMap();
  var eidSeq = 0;
  function eidOf(el) {
    var id = eids.get(el);
    if (!id) { id = pageId + ':' + (++eidSeq); eids.set(el, id); }
    return id;
  }

  var hudHost = null;
  // Tables are looked up with words that come from the page (a tag, a role, an input type). Without
  // a prototype they cannot answer to "constructor" or "toString".
  function dict(o) { var d = Object.create(null); for (var k in o) d[k] = o[k]; return d; }

  var SKIP_TAGS = dict({ script: 1, style: 1, noscript: 1, template: 1, head: 1, meta: 1, link: 1, title: 1, base: 1, br: 1, wbr: 1, source: 1, track: 1, param: 1, colgroup: 1, col: 1 });
  var LEAF_TAGS = dict({ svg: 1, iframe: 1, canvas: 1, video: 1, audio: 1, object: 1, embed: 1, img: 1, input: 1, textarea: 1, select: 1, progress: 1, meter: 1, hr: 1, picture: 1, math: 1 });
  var TEST_ATTRS = ['data-testid', 'data-test-id', 'data-test', 'data-cy', 'data-qa', 'data-e2e', 'data-automation-id'];

  var INPUT_ROLE = dict({ button: 'button', submit: 'button', reset: 'button', image: 'button', checkbox: 'checkbox', radio: 'radio', range: 'slider', number: 'spinbutton', search: 'searchbox', hidden: '' });
  var TAG_ROLE = dict({
    button: 'button', textarea: 'textbox', h1: 'heading', h2: 'heading', h3: 'heading', h4: 'heading', h5: 'heading', h6: 'heading',
    nav: 'navigation', main: 'main', aside: 'complementary', form: 'form', dialog: 'dialog', ul: 'list', ol: 'list', li: 'listitem',
    table: 'table', tr: 'row', td: 'cell', th: 'columnheader', option: 'option', progress: 'progressbar', summary: 'button',
    article: 'article', header: 'banner', footer: 'contentinfo', fieldset: 'group', menu: 'list', output: 'status', meter: 'meter'
  });

  function roleOf(el, tag) {
    var explicit = el.getAttribute('role');
    if (explicit) return explicit.trim().split(/\s+/)[0].toLowerCase();
    if (tag === 'a') return el.hasAttribute('href') ? 'link' : '';
    if (tag === 'input') {
      var type = (el.getAttribute('type') || 'text').toLowerCase();
      if (type in INPUT_ROLE) return INPUT_ROLE[type];
      return el.hasAttribute('list') ? 'combobox' : 'textbox';
    }
    if (tag === 'select') return el.multiple || el.size > 1 ? 'listbox' : 'combobox';
    if (tag === 'img') return 'img';
    if (tag === 'section') return el.hasAttribute('aria-label') || el.hasAttribute('aria-labelledby') ? 'region' : '';
    if (el.isContentEditable && el.getAttribute('contenteditable') !== null) return 'textbox';
    return TAG_ROLE[tag] || '';
  }

  function testIdOf(el) {
    for (var i = 0; i < TEST_ATTRS.length; i++) {
      var v = el.getAttribute(TEST_ATTRS[i]);
      if (v) return { attr: TEST_ATTRS[i], value: v };
    }
    return null;
  }

  // Ids produced by frameworks at runtime change between page loads; they make bad selectors.
  function stableId(id) {
    return !!id && !/^:|^(?:ember|radix|headlessui|react-aria|mui|rc|el|input|field|id|uid|__next)[-_:]?\d|[0-9a-f]{8,}|\d{4,}/i.test(id) && /^[A-Za-z][\w:.-]*$/.test(id);
  }
  var STATE_CLASS = /^(?:active|selected|hover|focus|focused|open|opened|closed|current|disabled|enabled|show|shown|hide|hidden|visible|invisible|first|last|odd|even|loading|loaded|is-.+|has-.+|ng-.+|v-.+|css-.+|sc-.+|jsx-.+|svelte-.+)$/;
  function usableClass(c) { return !!c && c.length <= 40 && !STATE_CLASS.test(c) && /^[A-Za-z_][\w-]*$/.test(c) && !/\d{3,}|[A-Za-z0-9]{6,}__|^[a-z]{1,2}-?\d/.test(c) && !/^_/.test(c); }

  function cssEscape(s) { return window.CSS && CSS.escape ? CSS.escape(s) : String(s).replace(/([^\w-])/g, '\\$1'); }
  function attrSel(attr, value) { return '[' + attr + '="' + String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"]'; }

  function textOfIds(ids) {
    var out = [];
    String(ids).split(/\s+/).forEach(function (id) {
      var n = id && document.getElementById(id);
      if (n) out.push(spacedText(n));
    });
    return out.join(' ');
  }

  function labelText(el) {
    try {
      if (el.labels && el.labels.length) {
        var parts = [];
        for (var i = 0; i < el.labels.length; i++) parts.push(spacedText(el.labels[i]));
        return parts.join(' ');
      }
    } catch (e) { /* some elements throw on .labels */ }
    return '';
  }

  var NAME_FROM_CONTENT = dict({ button: 1, link: 1, heading: 1, tab: 1, option: 1, menuitem: 1, checkbox: 1, radio: 1, switch: 1, treeitem: 1, cell: 0, columnheader: 1, menuitemcheckbox: 1, menuitemradio: 1 });

  function accName(el, tag, role, text) {
    var by = el.getAttribute('aria-labelledby');
    if (by) { var t = textOfIds(by); if (t) return t; }
    var al = el.getAttribute('aria-label');
    if (al && al.trim()) return squash(al);
    if (tag === 'input' || tag === 'select' || tag === 'textarea' || tag === 'meter' || tag === 'progress') {
      var lt = labelText(el);
      if (lt) return lt;
      if (tag === 'input' && /^(?:button|submit|reset)$/i.test(el.type || '')) return squash(el.value) || (el.type === 'submit' ? 'Submit' : '');
      if (tag === 'input' && el.type === 'image') return squash(el.getAttribute('alt') || '');
      return squash(el.getAttribute('title') || '');
    }
    if (tag === 'img' || tag === 'area') return squash(el.getAttribute('alt') || el.getAttribute('title') || '');
    if (tag === 'svg') { var tt = el.querySelector(':scope > title'); return tt ? squash(tt.textContent) : squash(el.getAttribute('title') || ''); }
    if (tag === 'fieldset') { var lg = el.querySelector(':scope > legend'); if (lg) return squash(lg.textContent); }
    if (tag === 'table') { var cp = el.querySelector(':scope > caption'); if (cp) return squash(cp.textContent); }
    if (NAME_FROM_CONTENT[role]) { if (text) return text; }
    return squash(el.getAttribute('title') || '');
  }

  var KIND_WORDS = {
    toast: /^(?:toast|toasts|toaster|snackbar|snack|notification|notifications|notif|flash|banner|alert|alerts|callout)$/,
    error: /^(?:error|errors|danger|invalid|fail|failed|failure|warning|warn)$/,
    success: /^(?:success|successful|confirmed|confirmation)$/,
    dialog: /^(?:modal|dialog|popup|drawer|lightbox|sheet)$/,
    spinner: /^(?:spinner|loader|loading|skeleton|busy|progress)$/,
    badge: /^(?:badge|count|counter|pill|chip|bubble)$/,
    tooltip: /^(?:tooltip|hint|popover)$/,
    menu: /^(?:dropdown|menu|autocomplete|suggestions|listbox|combobox)$/
  };
  var MESSAGE_SUFFIX = /^(?:message|messages|msg|text|label|box|container|wrapper|wrap|body|content|item|banner|bar|block|feedback|summary|list|panel|area|region|title|description|desc|note|notice|state|inline|inner|outer|root|host|el|element|\d+)$/;
  function kindsOf(el, tag, role, hay) {
    var kinds = [];
    var words = hay ? hay.replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z0-9]+/) : [];
    var has = function (k) { for (var i = 0; i < words.length; i++) if (KIND_WORDS[k].test(words[i])) return true; return false; };
    var live = el.getAttribute('aria-live');
    // An <output> is a live region by default, but it shows a computed value, not a message. A
    // control styled "danger" or "success" (a red Delete button) is not a message either.
    var control = tag === 'button' || tag === 'a' || tag === 'input' || tag === 'select' || tag === 'textarea' || tag === 'summary' ||
      role === 'button' || role === 'link' || role === 'tab' || role === 'menuitem' || role === 'option' || role === 'checkbox' || role === 'radio' || role === 'switch';
    var explicitLive = el.getAttribute('role') === 'status' || el.getAttribute('role') === 'alert';
    // A class names a message by its last words: "error-message", "form-error" and "alert-danger"
    // are messages; "notification-count", "success-rate" and "error-icon" are not.
    var idents = hay ? hay.split(/\s+/) : [];
    var says = function (k) {
      for (var i = 0; i < idents.length; i++) {
        var ws = idents[i].replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z0-9]+/);
        for (var j = 0; j < ws.length; j++) {
          if (!ws[j] || !KIND_WORDS[k].test(ws[j])) continue;
          var rest = true;
          for (var m = j + 1; m < ws.length; m++) {
            if (ws[m] && !(MESSAGE_SUFFIX.test(ws[m]) || KIND_WORDS.toast.test(ws[m]) || KIND_WORDS.error.test(ws[m]) || KIND_WORDS.success.test(ws[m]))) { rest = false; break; }
          }
          if (rest) return true;
        }
      }
      return false;
    };
    if (((role === 'status' || role === 'alert') && (tag !== 'output' || explicitLive)) || live === 'polite' || live === 'assertive' || (says('toast') && !control)) kinds.push('toast');
    if (!control || explicitLive) {
      if (says('error') || el.getAttribute('aria-invalid') === 'true') kinds.push('error');
      if (says('success')) kinds.push('success');
    }
    if (role === 'dialog' || role === 'alertdialog' || el.getAttribute('aria-modal') === 'true' || tag === 'dialog' || has('dialog')) kinds.push('dialog');
    if (role === 'progressbar' || el.getAttribute('aria-busy') === 'true' || has('spinner')) kinds.push('spinner');
    if (has('badge')) kinds.push('badge');
    if (role === 'tooltip' || has('tooltip')) kinds.push('tooltip');
    if ((role === 'menu' || role === 'listbox' || has('menu')) && tag !== 'select') kinds.push('menu');
    return kinds;
  }

  var REGION_TAGS = dict({ section: 1, article: 1, aside: 1, nav: 1, form: 1, dialog: 1, fieldset: 1, li: 1, tr: 1, details: 1, header: 1, footer: 1, table: 1 });
  var REGION_ROLES = dict({ region: 1, group: 1, dialog: 1, alertdialog: 1, listitem: 1, row: 1, article: 1, tabpanel: 1, form: 1, navigation: 1, radiogroup: 1 });
  var REGION_WORD = /^(?:card|item|row|product|tile|panel|modal|section|group|widget|summary|drawer|line)$/;
  // A class names the thing by its last word: "product-card" is a card (a region of its own),
  // "product-info" and "product-grid" are not.
  var REGION_CLASS = {
    test: function (cls) {
      var list = String(cls || '').split(/\s+/);
      for (var i = 0; i < list.length; i++) {
        var words = list[i].replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z0-9]+/);
        var last = words[words.length - 1];
        if (last && REGION_WORD.test(last)) return true;
      }
      return false;
    }
  };
  var TAG_REGION_LABEL = dict({ nav: 'navigation', header: 'header', footer: 'footer', aside: 'sidebar' });

  /** The words a person would use for the area this element is: a card's title, a form's legend. */
  function regionLabel(el, tag, role, cls) {
    if (!(REGION_TAGS[tag] || REGION_ROLES[role] || (cls && REGION_CLASS.test(cls)))) return '';
    var al = el.getAttribute('aria-label');
    if (al && al.trim()) return clip(squash(al), 60);
    var by = el.getAttribute('aria-labelledby');
    if (by) { var t = textOfIds(by); if (t) return clip(t, 60); }
    var head = null;
    try {
      head = el.querySelector(tag === 'tr' ? 'th, td' : 'h1, h2, h3, h4, h5, h6, [role="heading"], legend, caption, summary, [class*="title" i], [class*="heading" i], [class*="name" i], strong, b');
    } catch (e) { head = null; }
    // A title inside a nested region belongs to that region: a grid of cards is not named
    // after its first card.
    if (head && !ownsTitle(el, head)) head = null;
    if (head) {
      // "<div class="name"><strong>Samosa</strong><span>₹90 each</span></div>": the title is the
      // strong part, and words from separate elements are separate words.
      var inner = null;
      try { inner = head.querySelector('h1, h2, h3, h4, h5, h6, [role="heading"], strong, b'); } catch (e) { inner = null; }
      var ht = spacedText(inner || head);
      if (ht && ht.length <= 60) return ht;
      if (inner) { ht = spacedText(head); if (ht && ht.length <= 60) return ht; }
    }
    return TAG_REGION_LABEL[tag] || '';
  }

  /** The text of the column header above a table cell, for native tables and ARIA ones. */
  function columnHeader(cell) {
    try {
      var table = cell.closest('table');
      if (table && cell.cellIndex >= 0) {
        var head = table.tHead && table.tHead.rows.length ? table.tHead.rows[table.tHead.rows.length - 1] : table.rows[0];
        if (!head || head === cell.parentElement) return '';
        var th = head.cells[cell.cellIndex];
        return th && (th.localName === 'th' || (table.tHead && head.parentElement === table.tHead)) ? spacedText(th) : '';
      }
      var row = cell.closest('[role="row"]');
      var grid = cell.closest('[role="table"], [role="grid"], [role="treegrid"]');
      if (!row || !grid) return '';
      var cells = row.querySelectorAll('[role="cell"], [role="gridcell"]');
      var heads = grid.querySelectorAll('[role="columnheader"]');
      for (var i = 0; i < cells.length; i++) if (cells[i] === cell) return heads[i] ? spacedText(heads[i]) : '';
    } catch (e) { /* an unusual table: leave the cell unnamed */ }
    return '';
  }

  /** A row that only labels the columns. */
  function isHeaderRow(row) {
    try {
      if (row.parentElement && row.parentElement.localName === 'thead') return true;
      var kids = row.children;
      if (!kids.length) return false;
      for (var i = 0; i < kids.length; i++) {
        var k = kids[i];
        if (!(k.localName === 'th' && k.getAttribute('scope') !== 'row') && k.getAttribute('role') !== 'columnheader') return false;
      }
      return true;
    } catch (e) { return false; }
  }

  /** Is `head` the title of `el` itself, rather than of a region nested inside it? */
  function ownsTitle(el, head) {
    for (var n = head.parentElement; n && n !== el; n = n.parentElement) {
      var c = typeof n.className === 'string' ? n.className : '';
      if (REGION_TAGS[n.localName] || REGION_ROLES[n.getAttribute('role') || ''] || (c && REGION_CLASS.test(c))) return false;
    }
    return true;
  }

  /** Text of a subtree with a space wherever an element boundary separates two pieces. */
  function spacedText(node) {
    var out = '';
    try {
      var tw = document.createTreeWalker(node, 4 /* NodeFilter.SHOW_TEXT */);
      var n;
      while ((n = tw.nextNode())) out += ' ' + n.data;
    } catch (e) { out = node.textContent || ''; }
    return squash(out);
  }

  function isVisible(el, cs) {
    if (cs.display === 'none' || cs.visibility === 'hidden' || cs.visibility === 'collapse') return false;
    if (parseFloat(cs.opacity) < 0.05) return false;
    return true;
  }

  function statesOf(el, tag, role) {
    var st = {};
    var aria = function (n) { return el.getAttribute('aria-' + n); };
    var disabled = false;
    try { disabled = el.disabled === true || aria('disabled') === 'true' || (el.matches && el.matches(':disabled')); } catch (e) { disabled = el.disabled === true; }
    if (disabled) st.disabled = true;
    var checkable = role === 'checkbox' || role === 'radio' || role === 'switch' || role === 'menuitemcheckbox' || role === 'menuitemradio';
    if (checkable) {
      st.checkable = true;
      if ((tag === 'input' && el.checked) || aria('checked') === 'true') st.checked = true;
    }
    if ((tag === 'option' && el.selected) || aria('selected') === 'true') st.selected = true;
    if (aria('pressed') === 'true') st.pressed = true;
    var cur = aria('current');
    if (cur && cur !== 'false') st.current = true;
    if (aria('expanded') === 'true' || (tag === 'details' && el.open)) st.expanded = true;
    // What it could be, not only what it is: an unselected tab is still something that can be selected.
    if (tag === 'option' || role === 'tab' || role === 'option' || aria('selected') !== null || aria('pressed') !== null) st.selectable = true;
    if (aria('expanded') !== null || tag === 'details') st.expandable = true;
    if (tag === 'summary' && el.parentElement && el.parentElement.localName === 'details') {
      st.expandable = true;
      if (el.parentElement.open) st.expanded = true;
    }
    if (el.required === true || aria('required') === 'true') st.required = true;
    if (el.readOnly === true || aria('readonly') === 'true') st.readonly = true;
    if (aria('invalid') === 'true') st.invalid = true;
    if (aria('busy') === 'true') st.busy = true;
    if (tag === 'dialog' && el.open) st.open = true;
    if (el === deepActive()) st.focused = true;
    for (var k in st) return st;
    return null;
  }

  function deepActive() {
    var a = document.activeElement;
    while (a && a.shadowRoot && a.shadowRoot.activeElement && a !== hudHost) a = a.shadowRoot.activeElement;
    return a;
  }

  var SENSITIVE = /pass(?:word|code)?|pwd|secret|token|otp|cvv|cvc|card.?(?:number|no)|cc.?num|ssn|aadhaar|pan.?(?:number|no)|pin\b/i;
  function isSensitive(el) {
    if (el.type === 'password') return true;
    var ac = el.getAttribute('autocomplete') || '';
    if (/cc-|password|one-time-code/.test(ac)) return true;
    return SENSITIVE.test((el.name || '') + ' ' + (el.id || '') + ' ' + (el.getAttribute('aria-label') || '') + ' ' + (el.getAttribute('placeholder') || ''));
  }

  // ---------------------------------------------------------------------------
  // Scanning the page into element descriptions
  // ---------------------------------------------------------------------------

  var MAX_ELEMENTS = 3000;
  var scanState = null;
  var lastDescs = new Map();   // eid -> desc, from the most recent scan

  function scan() {
    scanState = { out: [], testids: Object.create(null), ids: Object.create(null), roleNames: Object.create(null), labels: Object.create(null), truncated: false, sx: window.scrollX || 0, sy: window.scrollY || 0 };
    var root = document.body || document.documentElement;
    if (root) walk(root, null, '', '', 'body', true);
    var st = scanState;
    // Locators are only trusted when they are unique on the page.
    for (var i = 0; i < st.out.length; i++) {
      var d = st.out[i];
      var loc = null;
      if (d.testid && !d.testidAttr && st.testids[d.testid] === 1) loc = { testid: d.testid };
      else if (d._locRole && st.roleNames[d._locRole] === 1) loc = { role: d.role, name: d.name };
      else if (d._locLabel && st.labels[d._locLabel] === 1) loc = { label: d._locLabel };
      if (loc) d.loc = loc;
      delete d._locRole;
      delete d._locLabel;
    }
    var map = new Map();
    for (var j = 0; j < st.out.length; j++) map.set(st.out[j].eid, st.out[j]);
    lastDescs = map;
    scanState = null;
    return st.out;
  }

  var LOC_ROLES = dict({ button: 1, link: 1, checkbox: 1, radio: 1, textbox: 1, combobox: 1, heading: 1, tab: 1, menuitem: 1, switch: 1, searchbox: 1 });

  /**
   * Depth-first walk. Returns the visible text of the subtree.
   * @param parentEid   eid of the nearest described ancestor
   * @param ctx         label of the nearest region ("Masala Chai"), up to two levels
   * @param parentSel   CSS selector of the parent element
   */
  function walk(el, parentEid, ctx, outerCtx, parentSel, parentVisible) {
    var st = scanState;
    var tag = el.localName;
    if (!tag || SKIP_TAGS[tag] || el === hudHost) return '';

    var cs;
    try { cs = getComputedStyle(el); } catch (e) { return ''; }
    var shown = parentVisible && isVisible(el, cs);
    var rect = null;
    if (shown) {
      rect = el.getBoundingClientRect();
      // Zero-size boxes are hidden unless they only exist to wrap children (display: contents, inline).
      if (rect.width < 1 && rect.height < 1 && (LEAF_TAGS[tag] || cs.display !== 'contents' && !el.firstElementChild && !squash(el.textContent))) shown = false;
      // Visually-hidden helpers and things parked far off-screen.
      else if ((rect.width <= 1 || rect.height <= 1) && cs.overflow === 'hidden' && cs.position === 'absolute') shown = false;
      else if (rect.right + st.sx < -50 || rect.bottom + st.sy < -50) shown = false;
    }

    var role = roleOf(el, tag);
    var test = testIdOf(el);
    var id = el.id || '';
    var cls = typeof el.className === 'string' ? squash(el.className) : (el.getAttribute('class') || '');

    // A stable handle for this element, if it has one; otherwise extend the parent's selector.
    var sel = null;
    if (test) { st.testids[test.value] = (st.testids[test.value] || 0) + 1; }
    if (id) { st.ids[id] = (st.ids[id] || 0) + 1; }

    var eligibleEarly = !!(test || id || role || cls || el.hasAttribute('aria-label') || el.hasAttribute('name'));
    var myEid = eligibleEarly ? eidOf(el) : null;
    var startIdx = st.out.length;
    // If this element turns out not to be worth describing, its children hang off its parent instead.
    var disown = function () {
      if (!myEid) return;
      for (var k = startIdx; k < st.out.length; k++) {
        if (st.out[k].p === myEid) { if (parentEid) st.out[k].p = parentEid; else delete st.out[k].p; }
      }
    };

    var region = shown ? regionLabel(el, tag, role, cls) : '';
    var childCtx = region ? region : ctx;
    var childOuter = region ? ctx : outerCtx;

    // Children
    var text = '';
    var ownText = false;
    if (!LEAF_TAGS[tag]) {
      if (!shown && cs.display === 'none') {
        // Nothing inside a display:none subtree can be seen; do not descend.
      } else {
        var tagCount = Object.create(null);
        var kids = [];
        var collect = function (parent) {
          for (var n = parent.firstChild; n; n = n.nextSibling) {
            if (n.nodeType === 1) { kids.push(n); tagCount[n.localName] = (tagCount[n.localName] || 0) + 1; } else if (n.nodeType === 3) kids.push(n);
          }
        };
        if (el.shadowRoot) collect(el.shadowRoot);
        collect(el);
        var nth = Object.create(null);
        var baseSel = null;   // computed lazily: most elements never need it for children
        // What a closed <details> holds is laid out but not shown; only its summary is.
        var folded = (tag === 'details' && !el.open) || cs.contentVisibility === 'hidden';
        var summarySeen = false;
        for (var i = 0; i < kids.length; i++) {
          var n = kids[i];
          var kidShown = shown;
          if (folded) {
            kidShown = false;
            if (tag === 'details' && n.nodeType === 1 && n.localName === 'summary' && !summarySeen) { summarySeen = true; kidShown = shown; }
          }
          if (n.nodeType === 3) {
            var t = n.data;
            if (t && /\S/.test(t) && kidShown) { text += ' ' + t; ownText = true; }
            continue;
          }
          if (st.out.length >= MAX_ELEMENTS) { st.truncated = true; break; }
          var ct = n.localName;
          nth[ct] = (nth[ct] || 0) + 1;
          if (baseSel === null) baseSel = selfSelector(el, tag, test, id, parentSel, st);
          var part = ct;
          if (tagCount[ct] > 1) {
            var uniq = uniqueClassAmong(n, kids, ct);
            part = uniq ? ct + '.' + cssEscape(uniq) : ct + ':nth-of-type(' + nth[ct] + ')';
          }
          var childSel = baseSel + (el.shadowRoot && n.parentNode === el.shadowRoot ? ' ' : ' > ') + part;
          var sub = walk(n, myEid || parentEid, childCtx, childOuter, childSel, kidShown);
          if (sub) text += ' ' + sub;
        }
      }
    }
    text = squash(text);

    // Text for elements that carry it in attributes or form state.
    var value;
    var masked = false;
    if (tag === 'input' || tag === 'textarea') {
      var type = (el.type || 'text').toLowerCase();
      if (type !== 'checkbox' && type !== 'radio' && type !== 'file' && type !== 'hidden' && type !== 'button' && type !== 'submit' && type !== 'reset' && type !== 'image') {
        if (isSensitive(el)) { value = el.value ? '•••' : ''; masked = true; } else value = clip(el.value, 200);
      }
      text = '';
    } else if (tag === 'select') {
      value = clip(el.value, 200);
      var so = el.selectedOptions && el.selectedOptions[0];
      text = so ? squash(so.textContent) : '';
    } else if (tag === 'img') {
      text = squash(el.getAttribute('alt') || '');
    } else if (!text) {
      var dv = el.getAttribute('data-count') || el.getAttribute('data-badge') || el.getAttribute('data-value');
      if (dv) text = squash(dv);
    }
    if (el.isContentEditable && el.getAttribute('contenteditable') !== null) value = clip(text, 200);

    var hay = cls + ' ' + id + ' ' + (test ? test.value : '');
    var kinds = kindsOf(el, tag, role, hay);
    var interactive = role === 'button' || role === 'link' || role === 'textbox' || role === 'checkbox' || role === 'radio' || role === 'combobox' ||
      role === 'listbox' || role === 'switch' || role === 'tab' || role === 'menuitem' || role === 'option' || role === 'slider' || role === 'spinbutton' ||
      role === 'searchbox' || tag === 'input' || tag === 'select' || tag === 'textarea' || tag === 'summary' || el.hasAttribute('onclick') ||
      (el.hasAttribute('tabindex') && el.getAttribute('tabindex') !== '-1');

    // Which elements are worth describing: things people name, click, read, or count.
    var small = text.length > 0 && text.length <= 300;
    var eligible = interactive || !!test || kinds.length > 0 || !!region || ownText && small || tag === 'img' && !!text ||
      role === 'heading' || tag === 'label' || (!!id && (small || !text)) || (!!cls && small) || (!!role && (small || REGION_ROLES[role])) ||
      el.hasAttribute('aria-label');
    if (!eligible) { disown(); return shown ? text : ''; }
    if (!shown && !(test || id || kinds.length || interactive)) { disown(); return ''; }
    if (st.out.length >= MAX_ELEMENTS && !interactive) { st.truncated = true; disown(); return shown ? text : ''; }

    var d = { eid: myEid || eidOf(el), tag: tag };
    if (role) d.role = role;
    if (parentEid) d.p = parentEid;
    if (test) { d.testid = test.value; if (test.attr !== 'data-testid') d.testidAttr = test.attr; }
    if (id) d.id = id;
    if (cls) d.cls = clip(cls, 120);
    var limit = kinds.indexOf('toast') !== -1 || kinds.indexOf('dialog') !== -1 || kinds.indexOf('error') !== -1 ? 500 : 200;
    if (text) d.text = clip(text, limit);
    var name = accName(el, tag, role, clip(text, 120));
    if (name) d.name = clip(name, 120);
    if (tag === 'input' || tag === 'select' || tag === 'textarea') {
      var lt = labelText(el);
      if (lt && lt !== name) d.label = clip(lt, 120);
      var nm = el.getAttribute('name');
      if (nm) d.nameAttr = nm;
      var ph = el.getAttribute('placeholder');
      if (ph) d.placeholder = clip(ph, 120);
      if (tag === 'input') d.type = (el.type || 'text').toLowerCase();
    }
    if (value !== undefined) d.value = value;
    if (masked) d.masked = true;
    if (tag === 'a') { var href = el.getAttribute('href'); if (href) d.href = clip(href, 200); }
    if (role === 'heading') d.level = /^h[1-6]$/.test(tag) ? Number(tag[1]) : Number(el.getAttribute('aria-level') || 2);
    // A table cell answers to its column: "the status of Chitra Iyer" is her cell under "Status".
    if (tag === 'td' || role === 'cell' || role === 'gridcell') {
      var col = columnHeader(el);
      if (col && col !== text) d.col = clip(col, 60);
    }
    if ((tag === 'tr' || role === 'row') && isHeaderRow(el)) d.hdr = 1;
    var states = statesOf(el, tag, role);
    if (states) d.st = states;
    if (kinds.length) d.kinds = kinds;
    var ctxLabel = region ? (ctx ? ctx : '') : (ctx ? (outerCtx && outerCtx !== ctx ? outerCtx + ' › ' + ctx : ctx) : '');
    if (ctxLabel && ctxLabel !== d.name && ctxLabel !== text) d.ctx = clip(ctxLabel, 90);
    d.vis = shown ? 1 : 0;
    if (shown && rect) d.box = [Math.round((rect.left + st.sx) / 2) * 2, Math.round((rect.top + st.sy) / 2) * 2, Math.round(rect.width / 2) * 2, Math.round(rect.height / 2) * 2];
    d.sel = selfSelector(el, tag, test, id, parentSel, st);

    if (LOC_ROLES[role] && d.name && d.name.length <= 80 && shown) {
      d._locRole = role + '|' + d.name;
      st.roleNames[d._locRole] = (st.roleNames[d._locRole] || 0) + 1;
    }
    if (d.label && shown) { d._locLabel = d.label; st.labels[d.label] = (st.labels[d.label] || 0) + 1; }

    st.out.push(d);
    return shown ? text : '';
  }

  function uniqueClassAmong(node, kids, tag) {
    if (typeof node.className !== 'string' || !node.className) return null;
    var mine = node.className.split(/\s+/);
    for (var i = 0; i < mine.length; i++) {
      var c = mine[i];
      if (!usableClass(c)) continue;
      var clash = false;
      for (var k = 0; k < kids.length; k++) {
        var o = kids[k];
        if (o === node || o.nodeType !== 1 || o.localName !== tag) continue;
        if (typeof o.className === 'string' && (' ' + o.className + ' ').indexOf(' ' + c + ' ') !== -1) { clash = true; break; }
      }
      if (!clash) return c;
    }
    return null;
  }

  var selCache = new WeakMap();
  function isUnique(sel) { try { return document.querySelectorAll(sel).length === 1; } catch (e) { return false; } }

  /** This element's own selector: a unique test id or id when it has one, else the path from its parent. */
  function selfSelector(el, tag, test, id, parentSel) {
    if (test) {
      var ts = attrSel(test.attr, test.value);
      var c = selCache.get(el);
      if (c && c.key === ts) { if (c.unique) return ts; } else {
        var u = isUnique(ts);
        selCache.set(el, { key: ts, unique: u });
        if (u) return ts;
      }
    }
    if (stableId(id)) {
      var is = '#' + cssEscape(id);
      var c2 = selCache.get(el);
      if (c2 && c2.key === is) { if (c2.unique) return is; } else {
        var u2 = isUnique(is);
        selCache.set(el, { key: is, unique: u2 });
        if (u2) return is;
      }
    }
    return parentSel;
  }

  /** A selector for any element, computed from scratch (used for elements outside the last scan). */
  function selectorFor(el) {
    var parts = [];
    var node = el;
    while (node && node.nodeType === 1 && node !== document.body && node !== document.documentElement) {
      var tag = node.localName;
      var test = testIdOf(node);
      if (test && isUnique(attrSel(test.attr, test.value))) { parts.unshift(attrSel(test.attr, test.value)); return parts.join(' > '); }
      if (stableId(node.id) && isUnique('#' + cssEscape(node.id))) { parts.unshift('#' + cssEscape(node.id)); return parts.join(' > '); }
      var parent = node.parentNode;
      var part = tag;
      if (parent && parent.children) {
        var same = [];
        for (var i = 0; i < parent.children.length; i++) if (parent.children[i].localName === tag) same.push(parent.children[i]);
        if (same.length > 1) {
          var uc = uniqueClassAmong(node, same, tag);
          part = uc ? tag + '.' + cssEscape(uc) : tag + ':nth-of-type(' + (same.indexOf(node) + 1) + ')';
        }
      }
      parts.unshift(part);
      node = parent && parent.nodeType === 11 ? parent.host : parent;
    }
    parts.unshift('body');
    return parts.join(' > ');
  }

  /** The description of one element right now (from the last scan when possible). */
  function describeNow(el) {
    var known = lastDescs.get(eidOf(el));
    if (known) return known;
    var tag = el.localName;
    var role = roleOf(el, tag);
    var test = testIdOf(el);
    var text = squash(el.textContent || '');
    var d = { eid: eidOf(el), tag: tag, vis: 1, sel: selectorFor(el) };
    if (role) d.role = role;
    if (test) { d.testid = test.value; if (test.attr !== 'data-testid') d.testidAttr = test.attr; }
    if (el.id) d.id = el.id;
    if (typeof el.className === 'string' && el.className) d.cls = clip(squash(el.className), 120);
    if (text) d.text = clip(text, 200);
    var name = accName(el, tag, role, clip(text, 120));
    if (name) d.name = clip(name, 120);
    return d;
  }

  // ---------------------------------------------------------------------------
  // Snapshots: send only what changed
  // ---------------------------------------------------------------------------

  var sentJson = new Map();     // eid -> JSON last sent
  var snapCount = 0;
  var lastSnapAt = 0;
  var lastScanAt = 0;
  var snapTimer = null;
  var dirty = false;
  var lastMutationAt = 0;
  var chatty = 0;               // consecutive non-empty snapshots with no user action
  var pointerEl = null;

  function snapshot(why, t) {
    if (!S.recording) return false;
    var descs;
    try { descs = scan(); } catch (e) { return false; }
    lastScanAt = now();
    dirty = false;
    var full = snapCount === 0 || snapCount % 60 === 0;
    var changed = [];
    var seen = new Set();
    for (var i = 0; i < descs.length; i++) {
      var d = descs[i];
      seen.add(d.eid);
      var json = JSON.stringify(d);
      if (full || sentJson.get(d.eid) !== json) { changed.push(d); sentJson.set(d.eid, json); }
    }
    var gone = [];
    sentJson.forEach(function (_, eid) { if (!seen.has(eid)) gone.push(eid); });
    for (var g = 0; g < gone.length; g++) sentJson.delete(gone[g]);
    if (!full && !changed.length && !gone.length && why !== 'utter' && why !== 'stop') return false;
    snapCount++;
    lastSnapAt = now();
    var ev = { k: 'snap', t: t || now(), full: full ? 1 : 0, els: changed, gone: gone, url: location.href, title: document.title, why: why };
    var fe = deepActive();
    if (fe && fe !== document.body && fe !== hudHost && eids.has(fe)) ev.focus = eids.get(fe);
    if (pointerEl && eids.has(pointerEl)) ev.hover = eids.get(pointerEl);
    emit(ev);
    return true;
  }

  function scheduleSnap() {
    if (!S.recording || snapTimer) return;
    // Pages that change constantly (clocks, tickers) are sampled less often.
    var minGap = chatty > 6 ? 1000 : 250;
    var wait = Math.max(120, lastSnapAt + minGap - now());
    snapTimer = nativeSetTimeout(safe(function () {
      snapTimer = null;
      if (snapshot('mutation')) chatty++;
    }), wait);
  }

  var observer = null;
  function observe() {
    if (observer || !window.MutationObserver) return;
    observer = new MutationObserver(safe(function (records) {
      for (var i = 0; i < records.length; i++) {
        var t = records[i].target;
        if (t === hudHost || (hudHost && t.nodeType === 1 && hudHost.contains(t))) continue;
        dirty = true;
        lastMutationAt = now();
        scheduleSnap();
        return;
      }
    }));
    observer.observe(document, { subtree: true, childList: true, characterData: true, attributes: true });
  }

  // Changes that never touch the DOM tree (typed values, CSS transitions ending) are caught here.
  nativeSetInterval(safe(function () {
    if (!S.recording || document.visibilityState === 'hidden') return;
    if (now() - lastScanAt > 900) snapshot('beat');
    updateTimer();
  }), 1000);

  // ---------------------------------------------------------------------------
  // Network, console, dialogs, navigation
  // ---------------------------------------------------------------------------

  var pendingNet = 0;
  var lastNetEndAt = 0;
  var netSeq = 0;
  function isOwn(url) { return String(url).indexOf('/__expect__/') !== -1; }
  function relUrl(url) {
    try { var u = new URL(url, location.href); return u.origin === location.origin ? u.pathname + u.search : u.href; } catch (e) { return String(url); }
  }
  function maskBody(body) {
    if (typeof body !== 'string') return undefined;
    return clip(body.replace(/("(?:[^"]*(?:pass(?:word)?|secret|token|otp|cvv|cvc|card)[^"]*)"\s*:\s*)"[^"]*"/gi, '$1"•••"'), 1000);
  }

  if (nativeFetch) {
    window.fetch = function (input, init) {
      var url, method;
      try {
        url = typeof input === 'string' ? input : (input && input.url) || String(input);
        method = ((init && init.method) || (input && input.method) || 'GET').toUpperCase();
      } catch (e) { return nativeFetch.apply(this, arguments); }
      if (isOwn(url)) return nativeFetch.apply(this, arguments);
      var t = now();
      var id = pageId + '-n' + (++netSeq);
      pendingNet++;
      var done = false;
      var finish = safe(function (status, error, body) {
        if (done) return;
        done = true;
        pendingNet = Math.max(0, pendingNet - 1);
        lastNetEndAt = now();
        var ev = { k: 'net', t: t, id: id, type: 'fetch', method: method, url: relUrl(url), status: status, ok: status >= 200 && status < 400, dur: now() - t };
        if (error) ev.error = clip(error, 200);
        if (body) ev.resBody = clip(body, 2000);
        if (method !== 'GET' && init && typeof init.body === 'string') ev.reqBody = maskBody(init.body);
        emit(ev);
      });
      var p = nativeFetch.apply(this, arguments);
      p.then(function (res) {
        // Keep the body of failed responses: it usually says why.
        if (res.status >= 400) {
          var timer = nativeSetTimeout(function () { finish(res.status); }, 800);
          try {
            res.clone().text().then(function (txt) { nativeClearTimeout(timer); finish(res.status, null, txt); }, function () { nativeClearTimeout(timer); finish(res.status); });
          } catch (e) { nativeClearTimeout(timer); finish(res.status); }
        } else finish(res.status);
      }, function (err) { finish(0, String(err && err.message || err)); });
      return p;
    };
  }

  if (NativeXHR) {
    var open = NativeXHR.prototype.open;
    var send = NativeXHR.prototype.send;
    NativeXHR.prototype.open = function (method, url) {
      try { this.__expect = { method: String(method || 'GET').toUpperCase(), url: String(url) }; } catch (e) { /* ignore */ }
      return open.apply(this, arguments);
    };
    NativeXHR.prototype.send = function (body) {
      var meta = this.__expect;
      if (meta && !isOwn(meta.url)) {
        var xhr = this;
        var t = now();
        var id = pageId + '-n' + (++netSeq);
        pendingNet++;
        var done = false;
        xhr.addEventListener('loadend', safe(function () {
          if (done) return;
          done = true;
          pendingNet = Math.max(0, pendingNet - 1);
          lastNetEndAt = now();
          var ev = { k: 'net', t: t, id: id, type: 'xhr', method: meta.method, url: relUrl(meta.url), status: xhr.status, ok: xhr.status >= 200 && xhr.status < 400, dur: now() - t };
          if (xhr.status === 0) ev.error = 'network error';
          try { if (xhr.status >= 400 && (xhr.responseType === '' || xhr.responseType === 'text')) ev.resBody = clip(xhr.responseText, 2000); } catch (e) { /* ignore */ }
          if (meta.method !== 'GET' && typeof body === 'string') ev.reqBody = maskBody(body);
          emit(ev);
        }));
      }
      return send.apply(this, arguments);
    };
  }

  function argText(a) {
    if (a instanceof Error) return a.stack || a.message;
    if (typeof a === 'string') return a;
    try { return JSON.stringify(a); } catch (e) { return String(a); }
  }
  ['error', 'warn'].forEach(function (level) {
    var original = console[level];
    if (typeof original !== 'function') return;
    console[level] = function () {
      try {
        var parts = [];
        for (var i = 0; i < arguments.length; i++) parts.push(argText(arguments[i]));
        emit({ k: 'console', level: level, text: clip(parts.join(' '), 1000) });
      } catch (e) { /* ignore */ }
      return original.apply(this, arguments);
    };
  });
  window.addEventListener('error', safe(function (e) {
    if (e.target && e.target !== window && (e.target.src || e.target.href)) {
      emit({ k: 'console', level: 'error', text: 'Failed to load resource: ' + clip(e.target.src || e.target.href, 300) });
      return;
    }
    if (!e.message) return;
    emit({ k: 'error', message: clip(e.message, 600), source: e.filename ? relUrl(e.filename) : '', line: e.lineno, col: e.colno, stack: e.error && e.error.stack ? clip(e.error.stack, 1500) : '' });
  }), true);
  window.addEventListener('unhandledrejection', safe(function (e) {
    var r = e.reason;
    emit({ k: 'error', message: clip('Unhandled promise rejection: ' + (r && r.message ? r.message : argText(r)), 600), stack: r && r.stack ? clip(r.stack, 1500) : '' });
  }));

  ['alert', 'confirm', 'prompt'].forEach(function (name) {
    var original = window[name];
    if (typeof original !== 'function') return;
    window[name] = function (message) {
      var result = original.apply(this, arguments);
      try { emit({ k: 'dialog', type: name, message: clip(message, 500), result: name === 'alert' ? undefined : result }); } catch (e) { /* ignore */ }
      return result;
    };
  });

  var lastUrl = location.href;
  function noteNav(how) {
    if (location.href === lastUrl) return;
    emit({ k: 'nav', url: location.href, from: lastUrl, how: how });
    lastUrl = location.href;
    tell({ type: 'url', url: location.href, title: document.title });
    scheduleSnap();
  }
  ['pushState', 'replaceState'].forEach(function (fn) {
    var original = history[fn];
    if (typeof original !== 'function') return;
    history[fn] = function () {
      var r = original.apply(this, arguments);
      try { noteNav(fn === 'pushState' ? 'push' : 'replace'); } catch (e) { /* ignore */ }
      return r;
    };
  });
  window.addEventListener('popstate', safe(function () { noteNav('popstate'); }));
  window.addEventListener('hashchange', safe(function () { noteNav('hash'); }));

  function pageEvent() {
    var navType = 'navigate';
    try { var n = performance.getEntriesByType('navigation')[0]; if (n && n.type) navType = n.type; } catch (e) { /* ignore */ }
    return { k: 'page', url: location.href, title: document.title, vw: window.innerWidth, vh: window.innerHeight, ua: navigator.userAgent, nav: navType };
  }

  // ---------------------------------------------------------------------------
  // Actions
  // ---------------------------------------------------------------------------

  var actionSeq = 0;
  var currentAction = null;     // { id, t } awaiting settle
  var settleTimer = null;
  var pendingFill = null;       // { el, t, timer }
  var NAV_KEY = '__expect_action__';

  function inHud(e) {
    if (!hudHost) return false;
    var path = e.composedPath ? e.composedPath() : [];
    for (var i = 0; i < path.length; i++) if (path[i] === hudHost) return true;
    return e.target === hudHost;
  }
  function eventTarget(e) {
    var path = e.composedPath ? e.composedPath() : null;
    var t = path && path.length ? path[0] : e.target;
    return t && t.nodeType === 3 ? t.parentNode : t;
  }

  var ACTIONABLE = 'a[href], button, input, select, textarea, summary, label, option, [role="button"], [role="link"], [role="tab"], [role="menuitem"], [role="option"], [role="checkbox"], [role="radio"], [role="switch"], [onclick], [tabindex]:not([tabindex="-1"]), [contenteditable]';
  function actionable(el) {
    var node = el;
    for (var depth = 0; node && node.nodeType === 1 && depth < 6; depth++) {
      try { if (node.matches(ACTIONABLE)) return node; } catch (e) { break; }
      var parent = node.parentNode;
      node = parent && parent.nodeType === 11 ? parent.host : parent;
    }
    return el;
  }
  function isTextEntry(el) {
    if (!el || el.nodeType !== 1) return false;
    var tag = el.localName;
    if (tag === 'textarea') return true;
    if (tag === 'input') return !/^(?:checkbox|radio|button|submit|reset|image|file|range|color|hidden)$/i.test(el.type || 'text');
    return el.isContentEditable === true;
  }

  function beginAction(type, el, extra) {
    if (!S.recording) return null;
    finishFill(el);
    var t = now();
    // The picture just before the action is the baseline expectations are compared against.
    snapshot('pre', t - 1);
    var id = pageId + '-a' + (++actionSeq);
    var ev = { k: 'action', t: t, id: id, type: type, el: describeNow(el) };
    if (extra) for (var k in extra) ev[k] = extra[k];
    emit(ev);
    chatty = 0;
    watchSettle(id, t);
    return ev;
  }

  function watchSettle(id, t) {
    if (currentAction && currentAction.id !== id) endSettle('superseded');
    currentAction = { id: id, t: t };
    try { sessionStorage.setItem(NAV_KEY, JSON.stringify({ session: S.session, id: id, t: t })); } catch (e) { /* ignore */ }
    if (settleTimer) nativeClearTimeout(settleTimer);
    var check = safe(function () {
      settleTimer = null;
      if (!currentAction || currentAction.id !== id) return;
      var n = now();
      var quiet = pendingNet === 0 && n - lastMutationAt >= 250 && n - lastNetEndAt >= 120 && n - t >= 150;
      if (quiet) return endSettle('quiet');
      if (n - t >= 4000) return endSettle('timeout');
      settleTimer = nativeSetTimeout(check, 60);
    });
    settleTimer = nativeSetTimeout(check, 150);
  }

  function endSettle(why) {
    if (!currentAction) return;
    var a = currentAction;
    currentAction = null;
    if (settleTimer) { nativeClearTimeout(settleTimer); settleTimer = null; }
    try { sessionStorage.removeItem(NAV_KEY); } catch (e) { /* ignore */ }
    if (why !== 'superseded') snapshot('settle');
    emit({ k: 'settle', action: a.id, dur: now() - a.t, why: why });
    settledListeners.splice(0).forEach(function (fn) { try { fn(a.id); } catch (e) { /* ignore */ } });
  }
  var settledListeners = [];
  function whenSettled() {
    return new Promise(function (resolve) {
      if (!currentAction) return resolve();
      settledListeners.push(resolve);
      nativeSetTimeout(resolve, 5000);
    });
  }

  function finishFill(exceptEl) {
    var f = pendingFill;
    if (!f || (exceptEl && f.el === exceptEl)) return;
    pendingFill = null;
    if (f.timer) nativeClearTimeout(f.timer);
    if (!S.recording) return;
    var el = f.el;
    var sensitive = el.localName !== 'div' && isSensitive(el);
    var value = el.isContentEditable ? squash(el.textContent) : el.value;
    var id = pageId + '-a' + (++actionSeq);
    var ev = { k: 'action', t: f.t, id: id, type: 'fill', el: f.desc, value: sensitive ? '' : clip(value, 500) };
    if (sensitive) ev.masked = true;
    emit(ev);
    watchSettle(id, f.t);
  }

  var downTarget = null;
  window.addEventListener('pointerdown', safe(function (e) {
    if (!S.recording || inHud(e) || e.button !== 0) return;
    downTarget = { el: eventTarget(e), t: now(), clicked: false };
    // Some UIs act on pointerdown and remove the element before a click can fire.
    var mine = downTarget;
    nativeSetTimeout(safe(function () {
      if (mine.clicked || downTarget !== mine || !mine.el || mine.el.isConnected) return;
      var el = actionable(mine.el);
      emit({ k: 'action', t: mine.t, id: pageId + '-a' + (++actionSeq), type: 'click', el: mine.desc || describeNow(el) });
    }), 400);
    try { downTarget.desc = describeNow(actionable(downTarget.el)); } catch (err) { /* ignore */ }
  }), true);

  window.addEventListener('click', safe(function (e) {
    if (!S.recording || inHud(e)) return;
    if (downTarget) downTarget.clicked = true;
    var raw = eventTarget(e);
    if (!raw || raw.nodeType !== 1) return;
    var el = actionable(raw);
    var tag = el.localName;
    // Typing fields, checkboxes, radios and selects report through input/change instead.
    if (isTextEntry(el) || tag === 'select' || tag === 'option') { finishFill(el); return; }
    if (tag === 'input' && /^(?:checkbox|radio|file|range|color)$/i.test(el.type || '')) return;
    if (tag === 'label') {
      var ctl = el.control || (el.htmlFor && document.getElementById(el.htmlFor)) || el.querySelector('input, select, textarea');
      if (ctl) return;
    }
    beginAction('click', el);
  }), true);

  window.addEventListener('input', safe(function (e) {
    if (!S.recording || inHud(e)) return;
    var el = eventTarget(e);
    if (!isTextEntry(el)) return;
    if (!pendingFill || pendingFill.el !== el) {
      finishFill();
      snapshot('pre', now() - 1);
      pendingFill = { el: el, t: now(), desc: describeNow(el), timer: null };
      chatty = 0;
    }
    pendingFill.t = now();
    if (pendingFill.timer) nativeClearTimeout(pendingFill.timer);
    pendingFill.timer = nativeSetTimeout(safe(function () { finishFill(); }), 1500);
  }), true);

  window.addEventListener('change', safe(function (e) {
    if (!S.recording || inHud(e)) return;
    var el = eventTarget(e);
    if (!el || el.nodeType !== 1) return;
    var tag = el.localName;
    if (tag === 'input' && /^(?:checkbox|radio)$/i.test(el.type || '')) {
      beginAction(el.type === 'radio' || el.checked ? 'check' : 'uncheck', el);
    } else if (tag === 'select') {
      var opt = el.selectedOptions && el.selectedOptions[0];
      beginAction('select', el, { value: clip(el.value, 200), text: opt ? clip(squash(opt.textContent), 120) : '' });
    } else if (tag === 'input' && el.type === 'file') {
      var names = [];
      for (var i = 0; el.files && i < el.files.length; i++) names.push(el.files[i].name);
      beginAction('upload', el, { value: names.join(', ') });
    } else if (tag === 'input' && /^(?:range|color)$/i.test(el.type || '')) {
      beginAction('fill', el, { value: clip(el.value, 100) });
    } else if (pendingFill && pendingFill.el === el) {
      finishFill();
    }
  }), true);

  window.addEventListener('focusout', safe(function (e) {
    if (pendingFill && eventTarget(e) === pendingFill.el) finishFill();
  }), true);

  var SHORTCUT_NOISE = /^(?:c|v|x|a|z|y|r|l|t|w|n|f|p|s|q|tab|shift|control|alt|meta|capslock)$/i;
  window.addEventListener('keydown', safe(function (e) {
    if (inHud(e)) return;
    hotkeyDown(e);
    if (!S.recording || e.isComposing) return;
    var key = e.key;
    var mods = [];
    if (e.ctrlKey) mods.push('ctrl');
    if (e.metaKey) mods.push('meta');
    if (e.altKey) mods.push('alt');
    var el = eventTarget(e);
    var record = false;
    if (key === 'Enter') record = !(el && el.localName === 'textarea' && !mods.length) && !(el && el.isContentEditable && !mods.length);
    else if (key === 'Escape') record = true;
    else if ((e.ctrlKey || e.metaKey) && key && key.length === 1 && !SHORTCUT_NOISE.test(key)) record = true;
    if (!record) return;
    if (e.shiftKey && key !== 'Enter') mods.push('shift');
    beginAction('key', el && el.nodeType === 1 ? el : document.body, mods.length ? { key: key, mods: mods } : { key: key });
  }), true);
  window.addEventListener('keyup', safe(function (e) { if (!inHud(e)) hotkeyUp(e); }), true);

  window.addEventListener('pointermove', safe(function (e) {
    if (!S.recording || inHud(e)) return;
    var el = eventTarget(e);
    if (el && el.nodeType === 1) pointerEl = el;
  }), { capture: true, passive: true });

  // Once the mouse leaves the page (into the studio's panel, say), nothing here is being pointed at.
  document.addEventListener('mouseout', safe(function (e) { if (!e.relatedTarget) pointerEl = null; }), true);

  /** The described element under the pointer (the element itself or its nearest described ancestor). */
  function pointerDesc() {
    var node = pointerEl;
    for (var i = 0; node && node.nodeType === 1 && i < 8; i++) {
      var d = lastDescs.get(eids.get(node));
      if (d) return d;
      node = node.parentNode && node.parentNode.nodeType === 11 ? node.parentNode.host : node.parentNode;
    }
    return null;
  }

  window.addEventListener('pagehide', safe(function () {
    finishFill();
    flush(true);
  }));
  document.addEventListener('visibilitychange', safe(function () { if (document.visibilityState === 'hidden') flush(true); }));

  // ---------------------------------------------------------------------------
  // Voice: the HUD and the three ways an expectation can arrive
  // ---------------------------------------------------------------------------

  var hud = null;
  var SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  var recognition = null;
  var listening = null;        // { t0, final, interim }
  var armed = null;            // { t0, prevFocus, timer, dictated }
  var WAKE = /^\s*(?:i\s+(?:would\s+|was\s+|am\s+)?expect(?:ed|ing)?\b|i'd\s+expect\b|expect(?:ed|ing|ation)?\b)/i;

  var HUD_CSS = [
    ':host{all:initial;position:fixed;left:0;top:0;width:0;height:0;z-index:2147483647}',
    '*{box-sizing:border-box;font-family:ui-sans-serif,system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}',
    '.hud{position:fixed;left:50%;bottom:14px;transform:translateX(-50%);display:flex;flex-direction:column;align-items:center;gap:8px;max-width:min(680px,calc(100vw - 24px));pointer-events:none}',
    '.hud[hidden]{display:none}',
    '.pill{pointer-events:auto;display:flex;align-items:center;gap:10px;padding:7px 12px 7px 10px;border-radius:999px;background:#101318;color:#e9edf3;font-size:12.5px;line-height:1;box-shadow:0 6px 24px rgba(0,0,0,.35),0 0 0 1px rgba(255,255,255,.08);user-select:none}',
    '.dot{width:9px;height:9px;border-radius:50%;background:#ff4d4f;box-shadow:0 0 0 0 rgba(255,77,79,.6);animation:pulse 1.6s infinite}',
    '@keyframes pulse{0%{box-shadow:0 0 0 0 rgba(255,77,79,.55)}70%{box-shadow:0 0 0 7px rgba(255,77,79,0)}100%{box-shadow:0 0 0 0 rgba(255,77,79,0)}}',
    '.time{font-variant-numeric:tabular-nums;color:#aab3c0;min-width:36px}',
    '.hint{color:#aab3c0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
    '.hint b{color:#ffb454;font-weight:600}',
    'button{all:unset;cursor:pointer;display:inline-flex;align-items:center;justify-content:center}',
    '.mic{width:26px;height:26px;border-radius:50%;background:#ffb454;color:#1a1206}',
    '.mic:hover{filter:brightness(1.08)}',
    '.hud[data-state="listening"] .mic{background:#ff4d4f;color:#fff;animation:pulse 1.2s infinite}',
    '.panel{pointer-events:auto;width:min(620px,calc(100vw - 24px));background:#101318;color:#e9edf3;border-radius:14px;padding:10px 12px;box-shadow:0 10px 34px rgba(0,0,0,.4),0 0 0 1px rgba(255,255,255,.08);font-size:13.5px;line-height:1.4}',
    '.panel[hidden]{display:none}',
    'textarea{all:unset;display:block;width:100%;min-height:22px;max-height:96px;color:#fff;font-size:15px;line-height:1.4;white-space:pre-wrap;word-break:break-word;caret-color:#ffb454}',
    'textarea::placeholder{color:#7d8794}',
    '.sub{margin-top:6px;color:#7d8794;font-size:11.5px;display:flex;justify-content:space-between;gap:12px}',
    '.heard{color:#ffd9a3}',
    '.heard .interim{color:#8d97a5}',
    '.verdict{display:flex;gap:10px;align-items:flex-start}',
    '.verdict .mark{flex:none;width:22px;height:22px;border-radius:50%;display:flex;align-items:center;justify-content:center;font-weight:700;font-size:13px}',
    '.verdict[data-status="mismatch"] .mark{background:#ff4d4f;color:#fff}',
    '.verdict[data-status="match"] .mark{background:#3ecf8e;color:#06281a}',
    '.verdict[data-status="unverified"] .mark,.verdict[data-status="note"] .mark{background:#f5c04a;color:#2b2003}',
    '.verdict[data-status="pending"] .mark{background:#3a4352;color:#cdd5df}',
    '.verdict .body{min-width:0}',
    '.verdict .said{color:#aab3c0;font-size:12px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
    '.verdict .seen{color:#fff}',
    '.verdict .more{color:#7d8794;font-size:11.5px;margin-top:2px}',
    '.cursor{position:fixed;left:0;top:0;width:22px;height:22px;margin:-3px 0 0 -4px;pointer-events:none;transition:transform .45s cubic-bezier(.2,.7,.2,1);will-change:transform}',
    '.cursor[hidden]{display:none}',
    '.cursor.click::after{content:"";position:absolute;left:-9px;top:-9px;width:36px;height:36px;border-radius:50%;border:2px solid #ffb454;animation:ring .45s ease-out forwards}',
    '@keyframes ring{from{transform:scale(.3);opacity:1}to{transform:scale(1.2);opacity:0}}',
    '.box{position:fixed;pointer-events:none;border:2px solid #ffb454;border-radius:6px;box-shadow:0 0 0 4px rgba(255,180,84,.25);transition:all .15s ease}',
    '.box[hidden]{display:none}',
    '.box[data-tone="bad"]{border-color:#ff4d4f;box-shadow:0 0 0 4px rgba(255,77,79,.25)}',
    '.box[data-tone="good"]{border-color:#3ecf8e;box-shadow:0 0 0 4px rgba(62,207,142,.25)}'
  ].join('');

  var MIC_SVG = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="2" width="6" height="12" rx="3"/><path d="M5 10v1a7 7 0 0 0 14 0v-1"/><path d="M12 18v4"/></svg>';
  var CURSOR_SVG = '<svg width="22" height="22" viewBox="0 0 24 24"><path d="M5 3l14 8-6.2 1.6L10 19z" fill="#101318" stroke="#fff" stroke-width="1.6" stroke-linejoin="round"/></svg>';

  function buildHud() {
    if (hud || !document.documentElement) return;
    hudHost = document.createElement('expect-hud');
    hudHost.setAttribute('aria-hidden', 'false');
    // Open, so accessibility tools and end-to-end tests can reach the capture field.
    var root = hudHost.attachShadow({ mode: 'open' });
    root.innerHTML = '<style>' + HUD_CSS + '</style>' +
      '<div class="hud" hidden data-state="rec">' +
        '<div class="panel verdict" hidden><div class="mark"></div><div class="body"><div class="said"></div><div class="seen"></div><div class="more"></div></div></div>' +
        '<div class="panel heard" hidden></div>' +
        '<div class="panel capture" hidden><textarea rows="1" aria-label="Say what you expect" placeholder="Speak with Wispr Flow: it types here. Or type, then press Enter"></textarea>' +
          '<div class="sub"><span class="tip"></span><span>Enter to add · Esc to cancel</span></div></div>' +
        '<div class="pill"><span class="dot"></span><span class="time">00:00</span><button class="mic" title="Say what you expect">' + MIC_SVG + '</button><span class="hint"></span></div>' +
      '</div>' +
      '<div class="box" hidden></div>' +
      '<div class="cursor" hidden>' + CURSOR_SVG + '</div>';
    var q = function (s) { return root.querySelector(s); };
    hud = {
      root: root, wrap: q('.hud'), pill: q('.pill'), time: q('.time'), hint: q('.hint'), mic: q('.mic'),
      capture: q('.capture'), input: q('textarea'), tip: q('.tip'), heard: q('.heard'), verdict: q('.verdict'),
      mark: q('.mark'), said: q('.said'), seen: q('.seen'), more: q('.more'), box: q('.box'), cursor: q('.cursor')
    };
    document.documentElement.appendChild(hudHost);

    // Keys typed into the HUD must not reach the app's own shortcuts.
    ['keydown', 'keyup', 'keypress'].forEach(function (type) {
      hud.input.addEventListener(type, function (e) {
        e.stopPropagation();
        if (type !== 'keydown') return;
        if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); commitCapture(); }
        else if (e.key === 'Escape') { e.preventDefault(); disarm(true); }
      });
    });
    hud.input.addEventListener('paste', function () { if (armed) armed.dictated = true; });
    hud.input.addEventListener('input', safe(function (e) {
      if (!armed) return;
      autoGrow();
      resetArmTimer();
      // Dictation lands as one insertion (Wispr Flow pastes); commit it without another keypress.
      var chunk = e.inputType === 'insertFromPaste' || e.inputType === 'insertFromDictation' || e.inputType === 'insertReplacementText' || (e.data && e.data.length > 3);
      if (chunk) armed.dictated = true;
      if (armed.commitTimer) nativeClearTimeout(armed.commitTimer);
      if (armed.dictated && S.config.autoCommit !== false) armed.commitTimer = nativeSetTimeout(safe(commitCapture), 750);
    }));
    hud.mic.addEventListener('click', safe(function () {
      if (listening || capture) return stopVoice();
      if (armed) return disarm(true);
      if (canTalk()) startVoice('button'); else arm('button');
    }));
    hud.verdict.addEventListener('click', function () { hud.verdict.hidden = true; });
    setHint();
  }

  function setHint() {
    if (!hud) return;
    var mac = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
    hud.hint.innerHTML = 'Tap <b>Ctrl</b>, then hold <b>' + (mac ? 'Fn' : 'Ctrl+Win') + '</b> and speak with <b>Wispr Flow</b>' +
      (useWisprApi() ? ' · or hold <b>' + (mac ? 'Option' : 'Alt') + '</b> (Wispr Flow API)' : '');
    hud.tip.textContent = mac ? 'Hold Fn and speak (Wispr Flow)' : 'Hold Ctrl+Win and speak (Wispr Flow)';
  }

  function showHud(on) {
    buildHud();
    if (!hud) return;
    hud.wrap.hidden = !on;
    if (!on) { hud.box.hidden = true; }
  }

  function updateTimer() {
    if (!hud || !S.recording || !S.startedAt) return;
    var s = Math.max(0, Math.floor((now() - S.startedAt) / 1000));
    hud.time.textContent = String(Math.floor(s / 60)).padStart(2, '0') + ':' + String(s % 60).padStart(2, '0');
  }

  function autoGrow() {
    hud.input.style.height = 'auto';
    hud.input.style.height = Math.min(96, hud.input.scrollHeight) + 'px';
  }

  function resetArmTimer() {
    if (!armed) return;
    if (armed.timer) nativeClearTimeout(armed.timer);
    armed.timer = nativeSetTimeout(safe(function () { if (armed && !hud.input.value.trim()) disarm(true); }), 45000);
  }

  /** Give the capture field focus so dictation (or typing) lands in EXPECT, not in the app. */
  function arm(source) {
    if (!S.recording) return;
    buildHud();
    if (armed) { hud.input.focus({ preventScroll: true }); return; }
    stopVoice(true);
    var prev = deepActive();
    armed = { t0: now(), prevFocus: prev && prev !== document.body ? prev : null, source: source, dictated: false, timer: null, commitTimer: null, pointer: pointerDesc() };
    hud.capture.hidden = false;
    hud.heard.hidden = true;
    hud.wrap.setAttribute('data-state', 'armed');
    hud.input.value = '';
    autoGrow();
    hud.input.focus({ preventScroll: true });
    resetArmTimer();
  }

  function disarm(restoreFocus) {
    if (!armed) return;
    var a = armed;
    armed = null;
    if (a.timer) nativeClearTimeout(a.timer);
    if (a.commitTimer) nativeClearTimeout(a.commitTimer);
    hud.capture.hidden = true;
    hud.wrap.setAttribute('data-state', 'rec');
    try { hud.input.blur(); } catch (e) { /* ignore */ }
    if (restoreFocus && a.prevFocus && a.prevFocus.isConnected) {
      try { a.prevFocus.focus({ preventScroll: true }); } catch (e) { /* ignore */ }
    }
  }

  function commitCapture() {
    if (!armed) return;
    var text = squash(hud.input.value);
    var a = armed;
    disarm(true);
    if (!text) return;
    submitUtterance({ text: text, t0: a.dictated ? undefined : a.t0, t1: now(), source: a.dictated ? 'dictation' : 'typed', pointer: a.pointer });
  }

  // --- Browser microphone (Web Speech API) ---
  // Switched off: the server sends voice: 'wispr', so voice input is Wispr Flow only.
  function startListening(how) {
    if (!SR || listening || !S.recording) return;
    buildHud();
    if (armed) disarm(false);
    try {
      recognition = new SR();
      recognition.lang = S.config.lang || navigator.language || 'en-US';
      recognition.interimResults = true;
      recognition.continuous = true;
    } catch (e) { recognition = null; return arm(how); }
    listening = { t0: now(), final: '', interim: '', how: how, pointer: pointerDesc(), cancelled: false };
    hud.wrap.setAttribute('data-state', 'listening');
    hud.heard.hidden = false;
    hud.heard.innerHTML = '<span class="interim">Listening…</span>';
    recognition.onresult = safe(function (e) {
      if (!listening) return;
      var fin = '';
      var interim = '';
      for (var i = 0; i < e.results.length; i++) {
        var r = e.results[i];
        if (r.isFinal) fin += r[0].transcript + ' '; else interim += r[0].transcript;
      }
      listening.final = fin;
      listening.interim = interim;
      hud.heard.textContent = '';
      var a = document.createElement('span'); a.textContent = fin;
      var b = document.createElement('span'); b.className = 'interim'; b.textContent = interim;
      hud.heard.appendChild(a); hud.heard.appendChild(b);
    });
    recognition.onerror = safe(function (e) {
      var why = e && e.error;
      if (why === 'no-speech' || why === 'aborted') return;
      var l = listening;
      listening = null;
      hud.wrap.setAttribute('data-state', 'rec');
      hud.heard.hidden = false;
      hud.heard.innerHTML = '';
      hud.heard.textContent = why === 'not-allowed' || why === 'service-not-allowed'
        ? 'The browser microphone is blocked here. Dictate with Wispr Flow or type instead.'
        : 'The browser could not transcribe that (' + why + '). Dictate with Wispr Flow or type instead.';
      nativeSetTimeout(function () { if (!listening && hud) hud.heard.hidden = true; }, 4500);
      if (l) arm('fallback');
    });
    recognition.onend = safe(function () {
      var l = listening;
      listening = null;
      recognition = null;
      if (!l) return;
      hud.wrap.setAttribute('data-state', 'rec');
      var text = squash(l.final + ' ' + l.interim);
      hud.heard.hidden = true;
      if (l.cancelled || !text) return;
      submitUtterance({ text: text, t0: l.t0, t1: now(), source: 'browser-mic', pointer: l.pointer });
    });
    try { recognition.start(); } catch (e) { listening = null; recognition = null; arm(how); }
  }
  function stopListening(cancel) {
    if (!listening) return;
    if (cancel) listening.cancelled = true;
    try { recognition.stop(); } catch (e) { /* ignore */ }
  }

  // --- Wispr Flow API (only when the server has WISPR_API_KEY) ---------------------------
  // Push-to-talk audio is recorded here, sent to the EXPECT server, and transcribed by the
  // Wispr Flow API with this app's vocabulary and the text on screen as context.
  var capture = null;          // { t0, rec, stream, parts, pointer, cancelled, stopRequested }
  function hasMic() {
    return !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia && window.MediaRecorder && (window.AudioContext || window.webkitAudioContext));
  }
  function useWisprApi() { return S.config.wisprApi === true && S.config.voice !== 'browser' && hasMic(); }
  /** Is there any way to talk without the Wispr Flow desktop app? */
  function canTalk() { return useWisprApi() || (!!SR && S.config.voice !== 'wispr'); }
  function startVoice(how) {
    if (useWisprApi()) return startCapture(how);
    if (SR && S.config.voice !== 'wispr') return startListening(how);
    arm(how);
  }
  function stopVoice(cancel) {
    if (capture) stopCapture(cancel);
    if (listening) stopListening(cancel);
  }

  function startCapture(how) {
    if (capture || !S.recording) return;
    buildHud();
    if (armed) disarm(false);
    var c = capture = { t0: now(), rec: null, stream: null, parts: [], pointer: pointerDesc(), cancelled: false, stopRequested: false };
    hud.wrap.setAttribute('data-state', 'listening');
    hud.heard.hidden = false;
    hud.heard.innerHTML = '<span class="interim">Listening…</span>';
    navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true } }).then(function (stream) {
      if (capture !== c) { stream.getTracks().forEach(function (t) { t.stop(); }); return; }
      // MediaRecorder rather than a live audio graph: it records without needing the page to
      // have had a click first (browsers start an AudioContext suspended until then).
      var rec = new MediaRecorder(stream);
      c.stream = stream;
      c.rec = rec;
      rec.ondataavailable = function (e) { if (e.data && e.data.size) c.parts.push(e.data); };
      rec.onstop = safe(function () { finishCapture(c); });
      rec.start();
      if (c.stopRequested) rec.stop();
    }, function () {
      if (capture !== c) return;
      capture = null;
      hud.wrap.setAttribute('data-state', 'rec');
      hud.heard.textContent = 'The microphone is blocked here. Dictate with the Wispr Flow app or type instead.';
      nativeSetTimeout(function () { if (!capture && !listening && hud) hud.heard.hidden = true; }, 4500);
      arm('fallback');
    });
  }

  function stopCapture(cancel) {
    var c = capture;
    if (!c) return;
    if (cancel) c.cancelled = true;
    // The key may be released before the microphone has opened.
    if (!c.rec) {
      if (cancel) { capture = null; hud.wrap.setAttribute('data-state', 'rec'); hud.heard.hidden = true; } else c.stopRequested = true;
      return;
    }
    try { if (c.rec.state !== 'inactive') c.rec.stop(); else finishCapture(c); } catch (e) { finishCapture(c); }
  }

  function finishCapture(c) {
    if (c.done) return;
    c.done = true;
    if (capture === c) capture = null;
    try { c.stream.getTracks().forEach(function (t) { t.stop(); }); } catch (e) { /* ignore */ }
    hud.wrap.setAttribute('data-state', 'rec');
    if (c.cancelled || !c.parts.length) { hud.heard.hidden = true; return; }
    hud.heard.hidden = false;
    hud.heard.innerHTML = '<span class="interim">Transcribing with the Wispr Flow API…</span>';
    var fail = function (message) {
      hud.heard.hidden = true;
      showVerdict({ status: 'unverified', said: '…', seen: message });
    };
    new Blob(c.parts, { type: c.rec.mimeType || 'audio/webm' }).arrayBuffer().then(function (buf) {
      // Decode what was recorded back to samples (decoding works on a suspended context).
      var AC = window.AudioContext || window.webkitAudioContext;
      var ctx = new AC();
      return new Promise(function (resolve, reject) { ctx.decodeAudioData(buf, resolve, reject); })
        .then(function (audio) { try { ctx.close(); } catch (e) { /* ignore */ } return audio; }, function (err) { try { ctx.close(); } catch (e) { /* ignore */ } throw err; });
    }).then(function (audio) {
      var wav = encodeWav([audio.getChannelData(0)], audio.sampleRate);
      if (!wav) { hud.heard.hidden = true; return null; }
      var text = '';
      try { text = squash(document.body.innerText || '').slice(0, 3000); } catch (e) { text = ''; }
      return postJSON('transcribe', { session: S.session, audio: wav, language: S.config.lang || navigator.language || 'en', contentText: text }).then(function (res) {
        hud.heard.hidden = true;
        if (res && res.text) return submitUtterance({ text: res.text, t0: c.t0, t1: now(), source: 'wispr-api', pointer: c.pointer });
        fail(res && res.error ? res.error : 'Nothing was heard. Hold the key while you speak.');
        return null;
      });
    }).catch(function () { fail('That recording could not be transcribed. Dictate with the Wispr Flow app or type instead.'); });
  }

  /** Float32 chunks at the device rate -> base64 of a 16 kHz mono 16-bit WAV (what the Wispr Flow API takes). */
  function encodeWav(chunks, rate) {
    var total = 0;
    for (var i = 0; i < chunks.length; i++) total += chunks[i].length;
    if (!rate || total < rate * 0.3) return null;       // under a third of a second: a slip, not speech
    var flat = new Float32Array(total);
    var off = 0;
    for (i = 0; i < chunks.length; i++) { flat.set(chunks[i], off); off += chunks[i].length; }
    var ratio = rate / 16000;
    var n = Math.floor(total / ratio);
    var buf = new ArrayBuffer(44 + n * 2);
    var dv = new DataView(buf);
    var str = function (at, s) { for (var k = 0; k < s.length; k++) dv.setUint8(at + k, s.charCodeAt(k)); };
    str(0, 'RIFF'); dv.setUint32(4, 36 + n * 2, true); str(8, 'WAVE'); str(12, 'fmt ');
    dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, 1, true);
    dv.setUint32(24, 16000, true); dv.setUint32(28, 32000, true); dv.setUint16(32, 2, true); dv.setUint16(34, 16, true);
    str(36, 'data'); dv.setUint32(40, n * 2, true);
    for (i = 0; i < n; i++) {
      // Average the source samples that fall into this output sample (a simple low-pass).
      var a = Math.floor(i * ratio);
      var b = Math.min(total, Math.max(a + 1, Math.floor((i + 1) * ratio)));
      var sum = 0;
      for (var j = a; j < b; j++) sum += flat[j];
      var v = Math.max(-1, Math.min(1, sum / (b - a)));
      dv.setInt16(44 + i * 2, v < 0 ? v * 0x8000 : v * 0x7fff, true);
    }
    var bytes = new Uint8Array(buf);
    var bin = '';
    for (i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(bin);
  }

  // --- Hotkeys -------------------------------------------------------------
  //   Ctrl (tap)          arm the capture field, then dictate with Wispr Flow or type
  //   Alt / Option (hold) push-to-talk through the Wispr Flow API (only with WISPR_API_KEY set)
  //   Fn, Ctrl+Opt, Ctrl+Win  Wispr Flow's own shortcuts: when the browser reports them,
  //                       arm at once so dictation needs no extra key
  var hk = { ctrlAt: 0, ctrlClean: false, altAt: 0, altTimer: null, altActive: false };
  function hotkeyDown(e) {
    if (!S.recording || S.config.hotkeys === false) return;
    var key = e.key;
    if (key === 'Fn' || key === 'FnLock' || e.code === 'Fn') { arm('fn'); return; }
    if (key === 'Control') {
      if (e.repeat) return;
      if (e.altKey) { cancelAlt(); arm('chord'); return; }
      hk.ctrlAt = now(); hk.ctrlClean = true;
      return;
    }
    if (key === 'Meta' || key === 'OS') {
      if (e.ctrlKey && !/Mac/.test(navigator.platform || '')) arm('chord');
      hk.ctrlClean = false;
      return;
    }
    if (key === 'Alt') {
      if (e.repeat) return;
      if (e.ctrlKey) { hk.ctrlClean = false; arm('chord'); return; }
      if (!canTalk()) return;
      hk.altAt = now();
      hk.altTimer = nativeSetTimeout(safe(function () { hk.altTimer = null; hk.altActive = true; startVoice('hold'); }), 180);
      return;
    }
    // Any other key means the modifier was part of a shortcut, not a tap.
    hk.ctrlClean = false;
    if (key !== 'Shift') cancelAlt();
  }
  function cancelAlt() {
    if (hk.altTimer) { nativeClearTimeout(hk.altTimer); hk.altTimer = null; }
    if (hk.altActive) { hk.altActive = false; stopVoice(true); }
  }
  function hotkeyUp(e) {
    if (S.config.hotkeys === false) return;
    if (e.key === 'Control') {
      if (S.recording && hk.ctrlClean && now() - hk.ctrlAt < 450) { if (armed) disarm(true); else arm('tap'); }
      hk.ctrlClean = false;
      return;
    }
    if (e.key === 'Alt') {
      if (hk.altTimer) { nativeClearTimeout(hk.altTimer); hk.altTimer = null; }
      if (hk.altActive) { hk.altActive = false; e.preventDefault(); stopVoice(); }
    }
  }
  window.addEventListener('mousedown', safe(function (e) { hk.ctrlClean = false; if (!inHud(e)) cancelAlt(); }), true);
  window.addEventListener('blur', safe(function () { hk.ctrlClean = false; cancelAlt(); }));

  // --- Dictation that arrives without the capture field being open ----------
  // Wispr Flow delivers what was said as a paste at the focus.
  //   - In one of the app's own text fields, a sentence starting with "expect" was meant for
  //     EXPECT: take it, and keep it out of the app's field.
  //   - With no text field focused, a pasted sentence has nowhere to go in the app, so it is
  //     dictation for EXPECT. The event itself is left alone: an app that handles paste still sees it.
  function looksSpoken(text) {
    var t = String(text).trim();
    return /\s/.test(t) && !/[\r\n\t]/.test(t) && !/https?:\/\/|[{}<>=;]/.test(t) && t.split(/\s+/).length <= 60;
  }
  window.addEventListener('paste', safe(function (e) {
    if (!S.recording || inHud(e) || S.config.wakeWord === false) return;
    var text = e.clipboardData ? e.clipboardData.getData('text/plain') : '';
    if (!text || text.length > 400) return;
    if (WAKE.test(text)) {
      e.preventDefault();
      e.stopImmediatePropagation();
    } else if (isTextEntry(eventTarget(e)) || isTextEntry(deepActive()) || !looksSpoken(text)) {
      return;
    }
    submitUtterance({ text: squash(text), t1: now(), source: 'dictation', pointer: pointerDesc() });
  }), true);
  window.addEventListener('beforeinput', safe(function (e) {
    if (!S.recording || inHud(e) || S.config.wakeWord === false) return;
    if (e.inputType !== 'insertText' && e.inputType !== 'insertFromDictation') return;
    var text = e.data || '';
    if (text.length < 12 || text.length > 400 || !WAKE.test(text)) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    submitUtterance({ text: squash(text), t1: now(), source: 'dictation', pointer: pointerDesc() });
  }), true);

  // --- Sending an utterance and showing the verdict -------------------------
  function submitUtterance(u) {
    if (!S.recording) return Promise.resolve(null);
    finishFill();
    // The page as it is right now is what the words are about.
    snapshot('utter', u.t1);
    var pointer = u.pointer || pointerDesc();
    showVerdict({ status: 'pending', said: u.text, seen: 'Checking…' });
    return flush().then(function () {
      return postJSON('utter', {
        session: S.session, t0: u.t0, t1: u.t1, text: u.text, source: u.source, url: location.href,
        pointerEid: pointer ? pointer.eid : undefined, pointer: pointer || undefined, sentAt: now()
      });
    }).then(function (res) {
      tell({ type: 'utterance', id: res && res.id });
      renderResult(u.text, res);
      if (res && res.pending) pollVerdict(u.text, res.id, 0);
      return res;
    }).catch(function () {
      showVerdict({ status: 'unverified', said: u.text, seen: 'Could not reach EXPECT. Is the server still running?' });
      return null;
    });
  }

  function pollVerdict(text, id, tries) {
    if (tries > 16 || !S.session) return;
    nativeSetTimeout(function () {
      getJSON('verdict?session=' + encodeURIComponent(S.session) + '&u=' + encodeURIComponent(id)).then(function (res) {
        renderResult(text, res);
        if (res && res.pending) pollVerdict(text, id, tries + 1);
      }).catch(function () {});
    }, 500);
  }

  function renderResult(text, res) {
    if (!res || !res.checks || !res.checks.length) return showVerdict({ status: 'note', said: text, seen: 'Saved as a note.' });
    var order = { mismatch: 0, pending: 1, unverified: 2, match: 3, note: 4 };
    var checks = res.checks.slice().sort(function (a, b) { return order[a.status] - order[b.status]; });
    var top = checks[0];
    var more = checks.length > 1 ? checks.slice(1).map(function (c) { return (c.status === 'match' ? '✓ ' : c.status === 'mismatch' ? '✗ ' : '? ') + c.seen; }).join('   ') : '';
    showVerdict({ status: top.status, said: text, seen: top.status === 'note' ? 'Saved as a note. ' + (top.seen || '') : top.seen, more: more, sel: top.sel });
  }

  var verdictTimer = null;
  var MARK = { match: '✓', mismatch: '✗', unverified: '?', pending: '…', note: '·' };
  function showVerdict(v) {
    buildHud();
    if (!hud) return;
    hud.verdict.hidden = false;
    hud.verdict.setAttribute('data-status', v.status);
    hud.mark.textContent = MARK[v.status] || '·';
    hud.said.textContent = 'Said: "' + v.said + '"';
    hud.seen.textContent = (v.status === 'mismatch' ? 'Seen: ' : v.status === 'match' ? 'Seen: ' : '') + (v.seen || '');
    hud.more.textContent = v.more || '';
    hud.more.style.display = v.more ? '' : 'none';
    if (verdictTimer) nativeClearTimeout(verdictTimer);
    if (v.status !== 'pending') verdictTimer = nativeSetTimeout(function () { if (hud) { hud.verdict.hidden = true; hud.box.hidden = true; } }, 7000);
    if (v.sel && v.status !== 'pending') highlight(v.sel, v.status === 'mismatch' ? 'bad' : v.status === 'match' ? 'good' : '');
  }

  function findBySelector(sel) {
    if (!sel) return null;
    try { return document.querySelector(sel); } catch (e) { return null; }
  }

  function highlight(sel, tone) {
    buildHud();
    var el = typeof sel === 'string' ? findBySelector(sel) : sel;
    if (!el || !hud) { if (hud) hud.box.hidden = true; return; }
    var r = el.getBoundingClientRect();
    if (r.width < 1 && r.height < 1) { hud.box.hidden = true; return; }
    hud.box.hidden = false;
    hud.box.setAttribute('data-tone', tone || '');
    hud.box.style.left = (r.left - 4) + 'px';
    hud.box.style.top = (r.top - 4) + 'px';
    hud.box.style.width = (r.width + 8) + 'px';
    hud.box.style.height = (r.height + 8) + 'px';
  }

  // ---------------------------------------------------------------------------
  // Replay: the studio can drive recorded steps (guided demo, re-run after a fix)
  // ---------------------------------------------------------------------------

  var sleep = function (ms) { return new Promise(function (r) { nativeSetTimeout(r, ms); }); };

  function locate(step) {
    var el = findBySelector(step.sel);
    if (el) return el;
    var loc = step.loc || {};
    if (loc.testid) el = document.querySelector(attrSel('data-testid', loc.testid));
    if (el) return el;
    // Fall back to what the element is called.
    var want = (loc.name || loc.label || step.name || '').toLowerCase();
    if (!want) return null;
    var descs;
    try { descs = scan(); } catch (e) { return null; }
    var hit = null;
    for (var i = 0; i < descs.length && !hit; i++) {
      var d = descs[i];
      if (!d.vis) continue;
      if ((!loc.role || d.role === loc.role) && ((d.name || '').toLowerCase() === want || (d.label || '').toLowerCase() === want)) hit = d;
    }
    return hit ? findBySelector(hit.sel) : null;
  }

  function waitFor(step, timeout) {
    var t0 = now();
    return new Promise(function (resolve) {
      (function poll() {
        var el = locate(step);
        if (el) {
          var r = el.getBoundingClientRect();
          if (r.width > 0 || r.height > 0) return resolve(el);
        }
        if (now() - t0 > timeout) return resolve(null);
        nativeSetTimeout(poll, 100);
      })();
    });
  }

  function moveCursor(el) {
    buildHud();
    if (!hud || S.config.cursor === false) return Promise.resolve();
    var r = el.getBoundingClientRect();
    var x = r.left + Math.min(r.width / 2, 120);
    var y = r.top + r.height / 2;
    hud.cursor.hidden = false;
    hud.cursor.classList.remove('click');
    hud.cursor.style.transform = 'translate(' + Math.round(x) + 'px,' + Math.round(y) + 'px)';
    pointerEl = el;
    return sleep(480);
  }
  function clickPulse() {
    if (!hud || hud.cursor.hidden) return;
    hud.cursor.classList.remove('click');
    void hud.cursor.offsetWidth;
    hud.cursor.classList.add('click');
  }

  function setNativeValue(el, value) {
    var proto = el.localName === 'textarea' ? HTMLTextAreaElement.prototype : el.localName === 'select' ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
    var desc = Object.getOwnPropertyDescriptor(proto, 'value');
    if (desc && desc.set) desc.set.call(el, value); else el.value = value;
  }

  function fire(el, type, init) {
    var Ctor = /^key/.test(type) ? KeyboardEvent : /^(?:pointer)/.test(type) && window.PointerEvent ? PointerEvent : /^(?:mouse|click)/.test(type) ? MouseEvent : Event;
    var opts = { bubbles: true, cancelable: true, composed: true };
    if (init) for (var k in init) opts[k] = init[k];
    var ev = new Ctor(type, opts);
    el.dispatchEvent(ev);
    return ev;
  }

  function runStep(step) {
    S.replaying = true;
    var kind = step.type;
    if (kind === 'wait') return sleep(step.ms || 300).then(function () { return { ok: true }; });
    if (kind === 'goto' || kind === 'open') { location.assign(step.url); return new Promise(function () {}); }
    if (kind === 'reload') { location.reload(); return new Promise(function () {}); }
    if (kind === 'back') { history.back(); return sleep(400).then(function () { return { ok: true }; }); }
    if (kind === 'say') return sayStep(step);
    if (kind === 'key' && (!step.sel || step.sel === 'body')) {
      var target = deepActive() || document.body;
      pressKey(target, step);
      return whenSettledAfter();
    }
    return waitFor(step, step.timeout || 6000).then(function (el) {
      if (!el) return { ok: false, error: 'Could not find ' + (step.label || step.sel || 'the element') + ' on the page' };
      try { el.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'auto' }); } catch (e) { /* ignore */ }
      return sleep(60).then(function () { return moveCursor(el); }).then(function () {
        clickPulse();
        if (kind === 'click') {
          var r = el.getBoundingClientRect();
          var pos = { clientX: r.left + r.width / 2, clientY: r.top + r.height / 2, button: 0 };
          fire(el, 'pointerdown', pos); fire(el, 'mousedown', pos);
          try { if (el.focus) el.focus({ preventScroll: true }); } catch (e) { /* ignore */ }
          fire(el, 'pointerup', pos); fire(el, 'mouseup', pos);
          el.click();
        } else if (kind === 'fill') {
          return typeInto(el, step.value == null ? '' : String(step.value));
        } else if (kind === 'select') {
          var value = step.value;
          if (step.optionText) {
            for (var i = 0; i < el.options.length; i++) if (squash(el.options[i].textContent) === step.optionText) value = el.options[i].value;
          }
          setNativeValue(el, value);
          fire(el, 'input'); fire(el, 'change');
        } else if (kind === 'check' || kind === 'uncheck') {
          if (el.checked !== (kind === 'check')) el.click();
        } else if (kind === 'key') {
          try { el.focus({ preventScroll: true }); } catch (e) { /* ignore */ }
          pressKey(el, step);
        } else {
          return { ok: false, error: 'Unsupported step: ' + kind };
        }
        return null;
      }).then(function (early) {
        if (early) return early;
        return whenSettledAfter();
      });
    });
  }

  function whenSettledAfter() {
    return sleep(40).then(whenSettled).then(function () { return sleep(120); }).then(function () { return { ok: true }; });
  }

  function typeInto(el, value) {
    try { el.focus({ preventScroll: true }); } catch (e) { /* ignore */ }
    var editable = el.isContentEditable;
    var chars = value.split('');
    var delay = Math.max(8, Math.min(40, 700 / Math.max(1, chars.length)));
    var acc = '';
    var p = Promise.resolve();
    if (!chars.length) { if (editable) el.textContent = ''; else setNativeValue(el, ''); fire(el, 'input', { inputType: 'deleteContentBackward' }); }
    chars.forEach(function (ch) {
      p = p.then(function () {
        acc += ch;
        if (editable) el.textContent = acc; else setNativeValue(el, acc);
        el.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true, inputType: 'insertText', data: ch }));
        return sleep(delay);
      });
    });
    return p.then(function () { fire(el, 'change'); try { el.blur(); } catch (e) { /* ignore */ } return null; });
  }

  function pressKey(el, step) {
    var init = { key: step.key, code: step.key && step.key.length === 1 ? 'Key' + step.key.toUpperCase() : step.key };
    (step.mods || []).forEach(function (m) { init[m + 'Key'] = true; });
    var down = fire(el, 'keydown', init);
    fire(el, 'keyup', init);
    // Synthetic key events do not trigger default actions; Enter in a form field submits it.
    if (step.key === 'Enter' && !down.defaultPrevented && el.form && typeof el.form.requestSubmit === 'function' && el.localName !== 'textarea') {
      try { el.form.requestSubmit(); } catch (e) { /* ignore */ }
    }
  }

  /** Guided demo: show the words as if spoken, then submit them like any other utterance. */
  function sayStep(step) {
    buildHud();
    var text = String(step.text || '');
    var total = step.speakMs || Math.min(3200, 600 + text.length * 38);
    var t0 = now();
    if (step.pointSel) { var pe = findBySelector(step.pointSel); if (pe) pointerEl = pe; }
    hud.heard.hidden = false;
    hud.wrap.setAttribute('data-state', 'listening');
    var words = text.split(' ');
    var p = Promise.resolve();
    var shown = '';
    words.forEach(function (w) {
      p = p.then(function () {
        shown += (shown ? ' ' : '') + w;
        hud.heard.textContent = shown;
        return sleep(total / words.length);
      });
    });
    return p.then(function () {
      hud.wrap.setAttribute('data-state', 'rec');
      hud.heard.hidden = true;
      return submitUtterance({ text: text, t0: t0, t1: now(), source: step.source || 'script' });
    }).then(function (res) {
      // Wait until it has been judged so the viewer sees the verdict before the next step.
      var tries = 0;
      var wait = function (r) {
        if (!r || !r.pending || tries++ > 12) return sleep(step.hold || 1400).then(function () { return { ok: true }; });
        return sleep(500).then(function () { return getJSON('verdict?session=' + encodeURIComponent(S.session) + '&u=' + encodeURIComponent(res.id)); }).then(wait, function () { return { ok: true }; });
      };
      return wait(res);
    });
  }

  // ---------------------------------------------------------------------------
  // Control: the studio (parent or opener window) and the EXPECT server
  // ---------------------------------------------------------------------------

  function studioWindow() {
    try { if (window.parent && window.parent !== window) return window.parent; } catch (e) { /* ignore */ }
    try { if (window.opener && !window.opener.closed) return window.opener; } catch (e) { /* ignore */ }
    return null;
  }
  function tell(msg) {
    var w = studioWindow();
    if (!w) return;
    msg.__expect = true;
    msg.page = pageId;
    try { w.postMessage(msg, '*'); } catch (e) { /* ignore */ }
  }

  window.addEventListener('message', safe(function (e) {
    var m = e.data;
    if (!m || m.__expect !== true || e.source !== studioWindow()) return;
    if (m.type === 'state') {
      refreshState().then(function () { tell({ type: 'hello', url: location.href, title: document.title, recording: S.recording }); });
      return;
    }
    // Commands act on the page, so they must carry the token the server issued for this session.
    if (!S.token || m.token !== S.token) return;
    if (m.type === 'step') {
      runStep(m.step).then(function (res) {
        S.replaying = false;
        tell({ type: 'ack', id: m.id, ok: !res || res.ok !== false, error: res && res.error });
      }, function (err) {
        S.replaying = false;
        tell({ type: 'ack', id: m.id, ok: false, error: String(err && err.message || err) });
      });
    } else if (m.type === 'highlight') {
      highlight(m.sel, m.tone);
    } else if (m.type === 'unhighlight') {
      if (hud) hud.box.hidden = true;
    } else if (m.type === 'say' && typeof m.text === 'string' && squash(m.text)) {
      // Dictation that landed in the studio around this page: judged here, where the pointer is known.
      submitUtterance({ text: clip(squash(m.text), 400), t1: now(), source: m.source === 'dictation' ? 'dictation' : 'typed', pointer: pointerDesc() });
    } else if (m.type === 'arm') {
      arm('studio');
    } else if (m.type === 'cursor' && hud) {
      hud.cursor.hidden = m.show === false;
    } else if (m.type === 'flush') {
      finishFill();
      snapshot('stop');
      flush().then(function () { tell({ type: 'ack', id: m.id, ok: true }); });
    }
  }));

  function applyState(st, initial) {
    var was = S.recording;
    S.config = st.config || {};
    S.token = st.token || null;
    if (st.recording && st.session) {
      var newSession = S.session !== st.session;
      S.session = st.session;
      S.startedAt = st.startedAt || now();
      if (!was || newSession) startRecording(initial);
    } else if (was) {
      stopRecording();
    } else {
      standby = standby.slice(-50);
    }
    setHint();
  }

  function startRecording(initial) {
    S.recording = true;
    snapCount = 0;
    sentJson = new Map();
    queue = [];
    var early = standby;
    standby = [];
    var page = pageEvent();
    // If this document loaded during the recording, what it did while loading belongs to it.
    if (initial && early.length) {
      page.t = Math.min(early[0].t - 1, now());
      emit(page);
      for (var i = 0; i < early.length; i++) queue.push(early[i]);
    } else emit(page);
    observe();
    showHud(true);
    var start = function () {
      snapshot('load');
      flush();
      // An action on the previous page that caused this navigation settles when this page has loaded.
      try {
        var raw = sessionStorage.getItem(NAV_KEY);
        if (raw) {
          var prev = JSON.parse(raw);
          sessionStorage.removeItem(NAV_KEY);
          if (prev && prev.session === S.session) {
            var settleWhenQuiet = function () {
              var n = now();
              if (pendingNet === 0 && n - lastMutationAt >= 300 || n - page.t > 6000) {
                snapshot('settle');
                emit({ k: 'settle', action: prev.id, dur: n - prev.t, why: 'navigated' });
                flush();
              } else nativeSetTimeout(safe(settleWhenQuiet), 100);
            };
            nativeSetTimeout(safe(settleWhenQuiet), 200);
          }
        }
      } catch (e) { /* ignore */ }
    };
    if (document.body) start(); else document.addEventListener('DOMContentLoaded', safe(start));
    if (document.readyState !== 'complete') window.addEventListener('load', safe(function () { nativeSetTimeout(safe(function () { snapshot('load'); }), 60); }));
  }

  function stopRecording() {
    finishFill();
    stopVoice(true);
    if (armed) disarm(true);
    endSettle('stop');
    snapshot('stop');
    flush();
    S.recording = false;
    showHud(false);
    if (hud) hud.cursor.hidden = true;
  }

  function refreshState(initial) {
    return getJSON('state?page=' + pageId + '&url=' + encodeURIComponent(location.href)).then(function (st) {
      applyState(st, initial === true);
      return st;
    }).catch(function () { return null; });
  }

  // Start: ask the server whether a recording is on; tell the studio this page is ready.
  refreshState(true).then(function () {
    tell({ type: 'hello', url: location.href, title: document.title, recording: S.recording });
  });
  // Without a studio window to notify us, look for start/stop ourselves.
  if (!studioWindow()) nativeSetInterval(safe(function () { if (document.visibilityState !== 'hidden') refreshState(); }), 2000);

  window.__EXPECT__ = {
    version: '0.1.0',
    /** Add an expectation from code or the console: __EXPECT__.say('cart count should be 2') */
    say: function (text) { return submitUtterance({ text: String(text), t1: now(), source: 'typed' }); },
    arm: function () { arm('api'); },
    get recording() { return S.recording; },
    get session() { return S.session; }
  };
})();
