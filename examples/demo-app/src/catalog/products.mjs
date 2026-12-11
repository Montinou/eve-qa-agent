const PRODUCTS = [
  { id: "p-1", name: "Desk Lamp", price: "40.00" },
  { id: "p-2", name: "Notebook", price: "5.00" },
  { id: "p-3", name: "Backpack", price: "60.00" },
];

export function listProducts({ query = "", fault } = {}) {
  const needle = query.trim().toLowerCase();
  // The fault breaks search only: an empty query is the plain listing and stays intact.
  if (fault === "search-empty" && needle !== "") return [];
  return PRODUCTS.filter((p) => p.name.toLowerCase().includes(needle));
}

export function findProduct(id) {
  return PRODUCTS.find((p) => p.id === id);
}
