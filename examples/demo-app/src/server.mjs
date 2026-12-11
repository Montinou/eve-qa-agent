import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import { createCart } from "./cart/cart.mjs";
import { listProducts, findProduct } from "./catalog/products.mjs";
import { checkout } from "./checkout/checkout.mjs";
import { verifyCredentials } from "./auth/session.mjs";
import { integrityCounts } from "./health/integrity.mjs";
import {
  cartPage,
  checkoutPage,
  errorPage,
  notFoundPage,
  orderPage,
  productPage,
  productsPage,
  signinPage,
} from "./ui/pages.mjs";

const SLOW_CART_DELAY_MS = 4000;

function sendJson(res, status, body) {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}

function sendHtml(res, status, html) {
  res.writeHead(status, { "content-type": "text/html; charset=utf-8" });
  res.end(html);
}

function redirect(res, status, location) {
  res.writeHead(status, { location });
  res.end();
}

async function readRaw(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  return Buffer.concat(chunks).toString("utf8");
}

async function readJson(req) {
  const raw = await readRaw(req);
  return raw === "" ? {} : JSON.parse(raw);
}

async function readForm(req) {
  return Object.fromEntries(new URLSearchParams(await readRaw(req)));
}

export function createApp(opts = {}) {
  const { fault } = opts;
  const cart = createCart();

  async function slowCart() {
    if (fault === "slow-cart") await new Promise((r) => setTimeout(r, SLOW_CART_DELAY_MS));
  }

  async function route(req, res) {
    const url = new URL(req.url ?? "/", "http://localhost");
    const key = `${req.method} ${url.pathname}`;
    const productMatch = /^\/products\/([^/]+)$/.exec(url.pathname);

    if (key === "GET /") return redirect(res, 302, "/signin");
    if (key === "GET /signin") return sendHtml(res, 200, signinPage());
    if (key === "POST /signin") {
      const form = await readForm(req);
      if (!verifyCredentials(form.email, form.password)) {
        return sendHtml(res, 401, signinPage({ error: "Invalid email or password." }));
      }
      return redirect(res, 303, "/products");
    }
    if (key === "GET /products") {
      const query = url.searchParams.get("q") ?? "";
      return sendHtml(res, 200, productsPage({ products: listProducts({ query, fault }), query }));
    }
    if (req.method === "GET" && productMatch) {
      const product = findProduct(productMatch[1]);
      if (!product) return sendHtml(res, 404, notFoundPage());
      return sendHtml(res, 200, productPage(product));
    }
    if (key === "GET /cart") {
      await slowCart();
      return sendHtml(res, 200, cartPage(cart.view()));
    }
    if (key === "POST /cart") {
      const form = await readForm(req);
      if (!cart.add(form.productId)) return sendHtml(res, 400, errorPage("Unknown product."));
      return redirect(res, 303, "/cart");
    }
    if (key === "GET /checkout") return sendHtml(res, 200, checkoutPage());
    if (key === "POST /checkout") {
      const order = checkout(cart, { fault, orderId: randomUUID() });
      if (!order) return sendHtml(res, 400, errorPage("Your cart is empty."));
      cart.clear();
      return sendHtml(res, 200, orderPage(order));
    }

    if (key === "GET /api/products") {
      return sendJson(res, 200, listProducts({ query: url.searchParams.get("q") ?? "", fault }));
    }
    if (key === "GET /api/cart") {
      await slowCart();
      return sendJson(res, 200, cart.view());
    }
    if (key === "POST /api/cart") {
      const body = await readJson(req);
      if (!cart.add(body?.productId)) return sendJson(res, 400, { error: "unknown product" });
      return sendJson(res, 200, cart.view());
    }
    if (key === "POST /api/checkout") {
      const order = checkout(cart, { fault, orderId: randomUUID() });
      if (!order) return sendJson(res, 400, { error: "cart is empty" });
      cart.clear();
      return sendJson(res, 200, order);
    }
    if (key === "GET /api/health/integrity") {
      return sendJson(res, 200, integrityCounts(fault));
    }
    if (key === "POST /api/reset") {
      cart.clear();
      return sendJson(res, 200, { ok: true });
    }
    return sendJson(res, 404, { error: "not found" });
  }

  return createServer((req, res) => {
    route(req, res).catch((err) => {
      if (res.headersSent) return res.end();
      if (err instanceof SyntaxError) return sendJson(res, 400, { error: "invalid JSON body" });
      return sendJson(res, 500, { error: "internal error" });
    });
  });
}
