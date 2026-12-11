import { findProduct } from "../catalog/products.mjs";

export function createCart() {
  const quantities = new Map();

  return {
    add(productId) {
      if (!findProduct(productId)) return false;
      quantities.set(productId, (quantities.get(productId) ?? 0) + 1);
      return true;
    },
    clear() {
      quantities.clear();
    },
    view() {
      const lines = [...quantities].map(([productId, quantity]) => {
        const { name, price } = findProduct(productId);
        return { productId, name, price, quantity };
      });
      const cents = lines.reduce((sum, l) => sum + Math.round(Number(l.price) * 100) * l.quantity, 0);
      return { lines, subtotal: (cents / 100).toFixed(2) };
    },
  };
}
