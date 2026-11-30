// The number shown on the cart badge in the header: every item, counting quantities.
export function cartCount(cart) {
  return cart.lines.reduce((sum, line) => sum + line.qty, 0);
}
