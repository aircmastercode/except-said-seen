// All requests are relative to the page's <base>, so the shop works at any URL prefix.
const base = new URL('.', document.baseURI);
const url = (path) => new URL(path, base).toString();

export async function getProducts() {
  const res = await fetch(url('api/products'));
  const data = await res.json();
  return data.products;
}

export function getCoupon(code) {
  return fetch(url('api/coupons/' + encodeURIComponent(code)));
}

export function placeOrder(order) {
  return fetch(url('api/orders'), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(order)
  });
}

export async function getOrder(id) {
  const res = await fetch(url('api/orders/' + encodeURIComponent(id)));
  return res.ok ? (await res.json()).order : null;
}

export async function setBuild(build) {
  await fetch(url('api/build'), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ build })
  });
}
