// Cart arithmetic. Amounts are whole rupees.

export function subtotal(cart, products) {
  return cart.lines.reduce((sum, line) => {
    const product = products.find((p) => p.id === line.id);
    return sum + (product ? product.price * line.qty : 0);
  }, 0);
}

export function discount(cart, products) {
  if (!cart.coupon) return 0;
  return Math.min(cart.coupon.percent, subtotal(cart, products));
}

export function total(cart, products) {
  return subtotal(cart, products) - discount(cart, products);
}
