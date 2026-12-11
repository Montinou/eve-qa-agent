import { escapeHtml as e, layout } from "./layout.mjs";

export function signinPage({ error } = {}) {
  const alert = error ? `<p data-testid="signin-error" role="alert">${e(error)}</p>` : "";
  return layout({
    title: "Sign in",
    body: `<h1>Sign in</h1>
${alert}
<form method="post" action="/signin">
<label>Email <input data-testid="email" name="email" type="email"></label>
<label>Password <input data-testid="password" name="password" type="password"></label>
<button data-testid="signin-submit" type="submit">Sign in</button>
</form>`,
  });
}

export function productsPage({ products, query }) {
  const items = products
    .map(
      (p) =>
        `<li data-testid="product-card"><a href="/products/${e(p.id)}">${e(p.name)}</a> <span>${e(p.price)}</span></li>`,
    )
    .join("\n");
  return layout({
    title: "Products",
    body: `<h1>Products</h1>
<form method="get" action="/products">
<input data-testid="search-input" name="q" type="search" value="${e(query)}">
<button type="submit">Search</button>
</form>
<ul>
${items}
</ul>`,
  });
}

export function productPage(product) {
  return layout({
    title: product.name,
    body: `<h1>${e(product.name)}</h1>
<p>Price: <span data-testid="product-price">${e(product.price)}</span></p>
<form method="post" action="/cart">
<input type="hidden" name="productId" value="${e(product.id)}">
<button data-testid="add-to-cart" type="submit">Add to cart</button>
</form>`,
  });
}

export function cartPage(view) {
  const rows = view.lines
    .map(
      (l) =>
        `<tr data-testid="cart-line"><td>${e(l.name)}</td><td>${e(l.quantity)}</td><td>${e(l.price)}</td></tr>`,
    )
    .join("\n");
  return layout({
    title: "Cart",
    body: `<h1>Cart</h1>
<table>
<tbody>
${rows}
</tbody>
</table>
<p>Subtotal: <span data-testid="cart-total">${e(view.subtotal)}</span></p>
<a href="/checkout">Checkout</a>`,
  });
}

export function checkoutPage() {
  return layout({
    title: "Checkout",
    body: `<h1>Checkout</h1>
<form method="post" action="/checkout">
<button data-testid="checkout-submit" type="submit">Place order</button>
</form>`,
  });
}

export function orderPage(order) {
  return layout({
    title: "Order confirmed",
    body: `<h1 data-testid="order-confirmation">Order confirmed</h1>
<p>Order ID: ${e(order.orderId)}</p>
<p>Subtotal: ${e(order.subtotal)}</p>
<p>Shipping: ${e(order.shipping)}</p>
<p>Total: <span data-testid="order-total">${e(order.total)}</span></p>`,
  });
}

export function errorPage(message) {
  return layout({ title: "Error", body: `<h1>Error</h1>\n<p>${e(message)}</p>` });
}

export function notFoundPage() {
  return layout({ title: "Not found", body: `<h1>Not found</h1>` });
}
