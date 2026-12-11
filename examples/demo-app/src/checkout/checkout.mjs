const SHIPPING_CENTS = 500;

export function checkout(cart, { fault, orderId }) {
  const { lines, subtotal } = cart.view();
  if (lines.length === 0) return null;
  const subtotalCents = Math.round(Number(subtotal) * 100);
  const shippingCents = fault === "checkout-total" ? 0 : SHIPPING_CENTS;
  return {
    orderId,
    subtotal,
    shipping: (shippingCents / 100).toFixed(2),
    total: ((subtotalCents + shippingCents) / 100).toFixed(2),
  };
}
