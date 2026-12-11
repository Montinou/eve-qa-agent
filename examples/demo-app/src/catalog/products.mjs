const PRODUCTS = [
  { id: "p-1", name: "Desk Lamp", price: "40.00" },
  { id: "p-2", name: "Notebook", price: "5.00" },
  { id: "p-3", name: "Backpack", price: "60.00" },
];

export function listProducts({ query = "", fault } = {}) {
  if (fault === "search-empty") return [];
  const needle = query.trim().toLowerCase();
  return PRODUCTS.filter((p) => p.name.toLowerCase().includes(needle));
}

export function findProduct(id) {
  return PRODUCTS.find((p) => p.id === id);
}
