import { h, money } from './ui.js';
import { saveCart, setQty, removeLine } from './cart-store.js';
import { subtotal, discount, total } from './pricing.js';
import { getCoupon } from './api.js';

export function renderCart(root, ctx) {
  const { cart, products } = ctx;

  if (!cart.lines.length) {
    root.replaceChildren(
      h('h1', {}, 'Your cart'),
      h('div', { class: 'empty', 'data-testid': 'cart-empty' },
        h('p', {}, 'Your cart is empty.'),
        h('a', { class: 'btn', href: './', 'data-link': true }, 'Browse the menu')));
    return;
  }

  const list = h('ul', { class: 'cart-lines', 'data-testid': 'cart-lines', 'aria-label': 'Cart items' });
  const summary = h('section', { class: 'summary', 'aria-label': 'Order summary' });

  const drawLines = () => {
    list.replaceChildren(...cart.lines.map((line) => {
      const product = products.find((p) => p.id === line.id);
      return h('li', { class: 'cart-line', 'data-testid': `cart-line-${line.id}` },
        h('div', { class: 'line-name' },
          h('strong', {}, product.name),
          h('span', { class: 'muted' }, `${money(product.price)} each`)),
        h('div', { class: 'stepper', role: 'group', 'aria-label': `Quantity of ${product.name}` },
          h('button', { type: 'button', 'aria-label': `Decrease ${product.name}`, 'data-testid': `dec-${line.id}`, onclick: () => change(line.id, line.qty - 1) }, '−'),
          h('span', { class: 'qty', 'data-testid': `qty-${line.id}` }, String(line.qty)),
          h('button', { type: 'button', 'aria-label': `Increase ${product.name}`, 'data-testid': `inc-${line.id}`, onclick: () => change(line.id, line.qty + 1) }, '+')),
        h('span', { class: 'line-total', 'data-testid': `line-total-${line.id}` }, money(product.price * line.qty)),
        h('button', { type: 'button', class: 'link-button', 'data-testid': `remove-${line.id}`, 'aria-label': `Remove ${product.name}`, onclick: () => remove(line.id) }, 'Remove'));
    }));
  };

  const row = (label, value, testid, cls = '') => h('div', { class: `summary-row ${cls}`.trim() },
    h('span', {}, label),
    h('span', { 'data-testid': testid }, value));

  const drawSummary = () => {
    const off = discount(cart, products);
    summary.replaceChildren(
      h('h2', {}, 'Order summary'),
      row('Subtotal', money(subtotal(cart, products)), 'subtotal'),
      cart.coupon ? row(`Discount (${cart.coupon.code})`, `−${money(off)}`, 'discount') : null,
      row('Total', money(total(cart, products)), 'cart-total', 'total'));
  };

  const change = (id, qty) => {
    setQty(cart, id, qty);
    saveCart(cart);
    ctx.refreshBadge();
    if (!cart.lines.length) { renderCart(root, ctx); return; }
    drawLines();
    drawSummary();
  };

  const remove = (id) => {
    removeLine(cart, id);
    saveCart(cart);
    ctx.refreshBadge();
    if (!cart.lines.length) { renderCart(root, ctx); return; }
    drawLines();
    drawSummary();
  };

  const couponInput = h('input', { id: 'coupon', name: 'coupon', placeholder: 'Coupon code', 'aria-label': 'Coupon code', 'data-testid': 'coupon', autocomplete: 'off', value: cart.coupon ? cart.coupon.code : '' });
  const couponMessage = h('p', { class: 'field-ok', 'data-testid': 'coupon-message', hidden: true });

  const applyCoupon = async (event) => {
    event.preventDefault();
    const code = couponInput.value.trim();
    if (!code) return;
    const res = await getCoupon(code);
    const data = await res.json();
    couponMessage.hidden = false;
    if (!res.ok) {
      couponMessage.className = 'field-error';
      couponMessage.textContent = data.error;
      return;
    }
    cart.coupon = { code: data.code, percent: data.percent };
    saveCart(cart);
    couponMessage.className = 'field-ok';
    couponMessage.textContent = `${data.label} applied`;
    drawSummary();
  };

  root.replaceChildren(
    h('h1', {}, 'Your cart'),
    h('div', { class: 'cart-layout' },
      h('div', {},
        list,
        h('form', { class: 'coupon-form', 'aria-label': 'Coupon', onsubmit: applyCoupon },
          couponInput,
          h('button', { class: 'btn ghost', type: 'submit', 'data-testid': 'apply-coupon' }, 'Apply')),
        couponMessage),
      h('aside', { class: 'cart-side' },
        summary,
        h('button', { class: 'btn primary', type: 'button', 'data-testid': 'go-checkout', onclick: () => ctx.navigate('/checkout') }, 'Checkout'))));
  drawLines();
  drawSummary();
}
