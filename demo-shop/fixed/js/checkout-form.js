import { h, money, showToast } from './ui.js';
import { clearCart, saveCart } from './cart-store.js';
import { total } from './pricing.js';
import { placeOrder } from './api.js';

export function renderCheckout(root, ctx) {
  const { cart, products } = ctx;

  if (!cart.lines.length) {
    root.replaceChildren(
      h('h1', {}, 'Checkout'),
      h('div', { class: 'empty' },
        h('p', {}, 'There is nothing to check out yet.'),
        h('a', { class: 'btn', href: './', 'data-link': true }, 'Browse the menu')));
    return;
  }

  const field = (id, label, attrs = {}, tag = 'input') => h('div', { class: 'field' },
    h('label', { for: id }, label),
    h(tag, { id, name: id, required: true, ...attrs }),
    h('p', { class: 'field-error', 'data-testid': `error-${id}`, hidden: true }));

  const payment = (value, label, checked) => h('label', { class: 'radio' },
    h('input', { type: 'radio', name: 'payment', value, checked }),
    label);

  const button = h('button', { class: 'btn primary', type: 'submit', 'data-testid': 'place-order' }, 'Place order');

  const form = h('form', { id: 'checkout-form', class: 'checkout-form', novalidate: true, 'aria-label': 'Delivery details' },
    h('h2', {}, 'Delivery details'),
    field('name', 'Full name', { autocomplete: 'name', minlength: '2' }),
    field('email', 'Email', { type: 'email', autocomplete: 'email' }),
    field('address', 'Delivery address', { rows: '2', minlength: '5' }, 'textarea'),
    field('pincode', 'PIN code', { inputmode: 'numeric', pattern: '[0-9]{6}', maxlength: '6' }),
    h('fieldset', { class: 'payment' },
      h('legend', {}, 'Payment method'),
      payment('upi', 'UPI', true),
      payment('card', 'Card', false),
      payment('cod', 'Cash on delivery', false)),
    h('section', { class: 'summary', 'aria-label': 'Order summary' },
      h('h2', {}, 'Order summary'),
      ...cart.lines.map((line) => {
        const product = products.find((p) => p.id === line.id);
        return h('div', { class: 'summary-row' }, h('span', {}, `${product.name} × ${line.qty}`), h('span', {}, money(product.price * line.qty)));
      }),
      h('div', { class: 'summary-row total' }, h('span', {}, 'Total'), h('span', { 'data-testid': 'order-total' }, money(total(cart, products))))),
    button);

  // The order can only be placed once every required field is filled in correctly.
  const updateSubmitState = () => {
    button.disabled = !form.checkValidity();
  };
  form.addEventListener('input', updateSubmitState);

  const showFieldErrors = (fields) => {
    for (const input of form.querySelectorAll('input[id], textarea[id]')) {
      const message = form.querySelector('[data-testid="error-' + input.id + '"]');
      const text = fields[input.id];
      if (!message) continue;
      message.textContent = text || '';
      message.hidden = !text;
      if (text) input.setAttribute('aria-invalid', 'true'); else input.removeAttribute('aria-invalid');
    }
  };
  form.addEventListener('input', () => showFieldErrors({}));

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    button.disabled = true;
    button.textContent = 'Placing order…';
    const data = new FormData(form);
    const res = await placeOrder({
      items: cart.lines,
      coupon: cart.coupon ? cart.coupon.code : null,
      payment: data.get('payment'),
      customer: { name: data.get('name'), email: data.get('email'), address: data.get('address'), pincode: data.get('pincode') }
    });
    const body = await res.json();
    if (!res.ok) {
      showFieldErrors(body.fields || {});
      showToast(body.error || 'We could not place your order', 'error');
      button.textContent = 'Place order';
      updateSubmitState();
      return;
    }
    showToast('Order placed!', 'success');
    const orderId = body.order.id;
    clearCart(cart);
    saveCart(cart);
    ctx.refreshBadge();
    ctx.navigate(`/orders/${orderId}`);
  });

  root.replaceChildren(h('h1', {}, 'Checkout'), form);
  updateSubmitState();
}
