import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import { createCart } from "./cart/cart.mjs";
import { listProducts } from "./catalog/products.mjs";
import { checkout } from "./checkout/checkout.mjs";

const SLOW_CART_DELAY_MS = 4000;

function sendJson(res, status, body) {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}

async function readJson(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const raw = Buffer.concat(chunks).toString("utf8");
  return raw === "" ? {} : JSON.parse(raw);
}

export function createApp(opts = {}) {
  const { fault } = opts;
  const cart = createCart();

  async function route(req, res) {
    const url = new URL(req.url ?? "/", "http://localhost");
    const key = `${req.method} ${url.pathname}`;

    if (key === "GET /api/products") {
      return sendJson(res, 200, listProducts({ query: url.searchParams.get("q") ?? "", fault }));
    }
    if (key === "GET /api/cart") {
      if (fault === "slow-cart") await new Promise((r) => setTimeout(r, SLOW_CART_DELAY_MS));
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
