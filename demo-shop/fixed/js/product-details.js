import { h, money } from './ui.js';

let open = null;

export function closeDetails() {
  if (!open) return;
  open.remove();
  open = null;
}

export function openDetails(product, { onAdd }) {
  closeDetails();
  const made = product.ingredients && product.ingredients.length
    ? 'Made with ' + product.ingredients.join(', ').toLowerCase() + '.'
    : 'Ask us what goes into this one.';
  const dialog = h('div', { class: 'modal', role: 'dialog', 'aria-modal': 'true', 'aria-label': product.name, 'data-testid': 'product-dialog' },
    h('div', { class: 'modal-card' },
      h('h2', {}, product.name),
      h('p', { class: 'muted' }, product.blurb),
      h('p', { class: 'ingredients', 'data-testid': 'ingredients' }, made),
      h('p', { class: 'price' }, money(product.price)),
      h('div', { class: 'modal-actions' },
        h('button', { class: 'btn', type: 'button', 'data-testid': 'dialog-add', onclick: () => { onAdd(product); closeDetails(); } }, 'Add to cart'),
        h('button', { class: 'btn ghost', type: 'button', 'data-testid': 'dialog-close', onclick: closeDetails }, 'Close')
      )
    )
  );
  dialog.addEventListener('click', (event) => { if (event.target === dialog) closeDetails(); });
  document.body.append(dialog);
  open = dialog;
}
