import { h, money, cupIcon } from './ui.js';
import { addItem, saveCart } from './cart-store.js';
import { matches } from './search.js';
import { openDetails } from './product-details.js';

export function renderMenu(root, ctx) {
  const { products, cart } = ctx;

  const add = (product, button) => {
    addItem(cart, product.id);
    saveCart(cart);
    ctx.refreshBadge();
    if (button) {
      button.textContent = 'Added';
      setTimeout(() => { button.textContent = 'Add to cart'; }, 900);
    }
  };

  const card = (product) => {
    const addButton = h('button', { class: 'btn', type: 'button', 'data-testid': `add-${product.id}`, onclick: () => add(product, addButton) }, 'Add to cart');
    return h('article', { class: 'product-card', 'data-testid': `product-${product.id}` },
      h('button', {
        class: 'thumb', type: 'button', style: `--hue:${product.hue}`, 'aria-label': `Details for ${product.name}`,
        'data-testid': `details-${product.id}`, onclick: () => openDetails(product, { onAdd: (p) => add(p) })
      }, cupIcon(), h('span', { class: 'tag' }, product.tag)),
      h('div', { class: 'product-info' },
        h('h3', { class: 'product-name' }, product.name),
        h('p', { class: 'product-blurb muted' }, product.blurb)),
      h('div', { class: 'product-buy' },
        h('span', { class: 'price' }, money(product.price)),
        addButton));
  };

  const search = h('input', { class: 'search', type: 'search', placeholder: 'Search the menu', 'aria-label': 'Search the menu', 'data-testid': 'search' });
  const count = h('p', { class: 'result-count muted', 'data-testid': 'result-count' });
  const grid = h('div', { class: 'product-grid', 'data-testid': 'product-grid' });

  const draw = () => {
    const list = products.filter((p) => matches(p, search.value));
    grid.replaceChildren(...list.map(card));
    count.textContent = list.length ? `${list.length} item${list.length === 1 ? '' : 's'}` : 'Nothing on the menu matches that';
  };
  search.addEventListener('input', draw);

  root.replaceChildren(
    h('div', { class: 'menu-head' },
      h('div', {},
        h('h1', {}, 'Menu'),
        h('p', { class: 'muted' }, 'Chai, coffee and something to go with it.')),
      search),
    count,
    grid);
  draw();
}
