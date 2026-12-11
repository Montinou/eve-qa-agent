export function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export function layout({ title, body }) {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>${escapeHtml(title)} | Demo Shop</title>
</head>
<body>
<header>
<nav><a href="/products">Products</a> <a href="/cart">Cart</a> <a href="/checkout">Checkout</a></nav>
</header>
<main>
${body}
</main>
</body>
</html>
`;
}
