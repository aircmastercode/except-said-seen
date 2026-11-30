// Menu search: does a product match what was typed?
export function matches(product, query) {
  const q = query.trim();
  if (!q) return true;
  return product.name.includes(q) || product.tag.includes(q) || product.blurb.includes(q);
}
