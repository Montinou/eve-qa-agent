const ORPHAN_ORDERS_WITHOUT_ITEMS = 3;

export function integrityCounts(fault) {
  return {
    orders: { withoutItems: fault === "integrity-orphan-orders" ? ORPHAN_ORDERS_WITHOUT_ITEMS : 0 },
    carts: { negativeTotal: 0 },
    products: { duplicateSku: 0 },
  };
}
