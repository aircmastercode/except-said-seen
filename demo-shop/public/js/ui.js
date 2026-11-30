export const money = (amount) => '₹' + Number(amount).toLocaleString('en-IN');

/** Tiny DOM builder: h('button', { class: 'btn', onclick }, 'Label') */
export function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs || {})) {
    if (value === false || value == null) continue;
    if (key.startsWith('on') && typeof value === 'function') el.addEventListener(key.slice(2), value);
    else if (key === 'class') el.className = value;
    else if (value === true) el.setAttribute(key, '');
    else el.setAttribute(key, value);
  }
  for (const child of children.flat()) {
    if (child == null || child === false) continue;
    el.append(child.nodeType ? child : document.createTextNode(String(child)));
  }
  return el;
}

let toastTimer;

export function showToast(message, kind = 'success') {
  const toast = document.querySelector('[data-testid="toast"]');
  toast.textContent = message;
  toast.className = `toast ${kind}`;
  toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { toast.hidden = true; }, 3500);
}

export function cupIcon() {
  const wrap = document.createElement('span');
  wrap.innerHTML = '<svg viewBox="0 0 48 48" width="44" height="44" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10 18h22v10a11 11 0 0 1-22 0z"/><path d="M32 21h4a5 5 0 0 1 0 10h-4"/><path d="M16 6c0 3 3 3 3 6M23 6c0 3 3 3 3 6"/><path d="M8 42h28"/></svg>';
  return wrap.firstChild;
}
