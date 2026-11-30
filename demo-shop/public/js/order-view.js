import { h, money } from './ui.js';
import { getOrder } from './api.js';

export async function renderOrder(root, ctx, id) {
  root.replaceChildren(h('h1', {}, 'Order confirmed'), h('p', { class: 'muted' }, 'Loading your order…'));
  const order = await getOrder(id);
  if (!order) {
    root.replaceChildren(
      h('h1', {}, 'Order not found'),
      h('p', { class: 'field-error' }, `We could not find order #${id}.`),
      h('a', { class: 'btn', href: './', 'data-link': true }, 'Back to the menu'));
    return;
  }
  root.replaceChildren(
    h('h1', {}, 'Order confirmed'),
    h('div', { class: 'confirmation', 'data-testid': 'confirmation' },
      h('p', { 'data-testid': 'order-id' }, `Order #${order.id}`),
      h('p', {}, `Thanks ${order.customer.name}, your order is on its way.`),
      h('p', { 'data-testid': 'order-paid' }, `Total paid: ${money(order.total)}`)),
    h('a', { class: 'btn', href: './', 'data-link': true }, 'Back to the menu'));
}
