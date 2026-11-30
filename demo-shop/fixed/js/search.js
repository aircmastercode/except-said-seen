// Menu search: does a product match what was typed? Case does not matter.
export function matches(product, query) {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  return [product.name, product.tag, product.blurb].some((text) => text.toLowerCase().includes(q));
}
