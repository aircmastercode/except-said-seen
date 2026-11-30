import { getProducts, setBuild } from './api.js';
import { loadCart, resetCart } from './cart-store.js';
import { cartCount } from './cart-count.js';
import { renderMenu } from './menu-view.js';
import { renderCart } from './cart-view.js';
import { renderCheckout } from './checkout-form.js';
import { renderOrder } from './order-view.js';
import { closeDetails } from './product-details.js';
import { h } from './ui.js';

// The app can be served from any URL prefix; routes are relative to <base>.
const base = new URL('.', document.baseURI).pathname;
const view = document.getElementById('view');

// "?fresh=1" starts with an empty cart (handy for demos and tests).
if (new URLSearchParams(location.search).has('fresh')) {
  resetCart();
  history.replaceState({}, '', location.pathname);
}

const ctx = { products: [], cart: loadCart(), navigate, refreshBadge };

function currentRoute() {
  const path = location.pathname.startsWith(base) ? location.pathname.slice(base.length) : location.pathname.replace(/^\/+/, '');
  return '/' + path.replace(/\/+$/, '');
}

function navigate(path) {
  history.pushState({}, '', base + String(path).replace(/^\/+/, ''));
  render();
}

function refreshBadge() {
  document.querySelector('[data-testid="cart-count"]').textContent = String(cartCount(ctx.cart));
}

function render() {
  closeDetails();
  const route = currentRoute();
  const order = /^\/orders\/(\d+)$/.exec(route);
  if (route === '/cart') {
    document.title = 'Your cart - Tapri';
    renderCart(view, ctx);
  } else if (route === '/checkout') {
    document.title = 'Checkout - Tapri';
    renderCheckout(view, ctx);
  } else if (order) {
    document.title = 'Order confirmed - Tapri';
    renderOrder(view, ctx, order[1]);
  } else {
    document.title = 'Tapri - chai and snacks, delivered';
    renderMenu(view, ctx);
  }
  window.scrollTo(0, 0);
}

document.addEventListener('click', (event) => {
  const link = event.target.closest('a[data-link]');
  if (!link || event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey) return;
  event.preventDefault();
  navigate(link.getAttribute('href').replace(/^\.\//, ''));
});
window.addEventListener('popstate', render);
document.querySelector('[data-testid="cart-button"]').addEventListener('click', () => navigate('/cart'));

// Footer: switch between the released build and the one with the fixes.
const switcher = document.querySelector('[data-testid="switch-build"]');
const fixed = switcher.dataset.build === 'fixed';
switcher.textContent = fixed ? 'Roll back to v1.4.2' : 'Deploy the fix (v1.4.3)';
switcher.addEventListener('click', async () => {
  await setBuild(fixed ? 'buggy' : 'fixed');
  location.reload();
});

getProducts()
  .then((products) => {
    ctx.products = products;
    refreshBadge();
    render();
  })
  .catch(() => {
    view.replaceChildren(h('p', { class: 'field-error' }, 'The menu could not be loaded. Please refresh the page.'));
  });
