// The cart lives in localStorage: { lines: [{ id, qty }], coupon: { code, percent } | null }
const KEY = 'tapri.cart.v1';

export function loadCart() {
  try {
    const cart = JSON.parse(localStorage.getItem(KEY));
    if (cart && Array.isArray(cart.lines)) return cart;
  } catch {
    // corrupt or unavailable storage: start with an empty cart
  }
  return { lines: [], coupon: null };
}

export function saveCart(cart) {
  try { localStorage.setItem(KEY, JSON.stringify(cart)); } catch { /* private mode */ }
}

export function resetCart() {
  try { localStorage.removeItem(KEY); } catch { /* private mode */ }
}

export function addItem(cart, id) {
  const line = cart.lines.find((l) => l.id === id);
  if (line) line.qty += 1;
  else cart.lines.push({ id, qty: 1 });
}

export function removeLine(cart, id) {
  cart.lines = cart.lines.filter((l) => l.id !== id);
}

export function setQty(cart, id, qty) {
  const line = cart.lines.find((l) => l.id === id);
  if (!line) return;
  if (qty <= 0) removeLine(cart, id);
  else line.qty = Math.min(qty, 20);
}

export function clearCart(cart) {
  cart.lines = [];
  cart.coupon = null;
}
