import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { afterEach, describe, expect, it } from "vitest";
// @ts-expect-error the demo app is plain ESM without type declarations
import { createApp } from "../examples/demo-app/src/server.mjs";

type Fault = "checkout-total" | "search-empty" | "slow-cart";

const SLOW_CART_FLOOR_MS = 3500;
const SLOW_CART_TEST_TIMEOUT_MS = 15000;

const servers: Server[] = [];

async function start(fault?: Fault): Promise<string> {
  const server: Server = createApp(fault ? { fault } : undefined);
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return `http://127.0.0.1:${port}`;
}

async function postJson(url: string, body: unknown): Promise<Response> {
  return fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

afterEach(async () => {
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise<void>((resolve) => {
          server.close(() => resolve());
          server.closeAllConnections();
        }),
    ),
  );
});

describe("demo app API", () => {
  it("GET /api/products returns three seeded products", async () => {
    const base = await start();
    const res = await fetch(`${base}/api/products`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual([
      { id: "p-1", name: "Desk Lamp", price: "40.00" },
      { id: "p-2", name: "Notebook", price: "5.00" },
      { id: "p-3", name: "Backpack", price: "60.00" },
    ]);
  });

  it("GET /api/products?q=lamp filters", async () => {
    const base = await start();
    const res = await fetch(`${base}/api/products?q=lamp`);
    expect(await res.json()).toEqual([{ id: "p-1", name: "Desk Lamp", price: "40.00" }]);
  });

  it("POST /api/cart adds p-1 twice and GET /api/cart totals 80.00", async () => {
    const base = await start();
    expect((await postJson(`${base}/api/cart`, { productId: "p-1" })).status).toBe(200);
    expect((await postJson(`${base}/api/cart`, { productId: "p-1" })).status).toBe(200);
    const cart = await (await fetch(`${base}/api/cart`)).json();
    expect(cart).toEqual({
      lines: [{ productId: "p-1", name: "Desk Lamp", price: "40.00", quantity: 2 }],
      subtotal: "80.00",
    });
  });

  it("POST /api/checkout returns total subtotal plus 5.00", async () => {
    const base = await start();
    await postJson(`${base}/api/cart`, { productId: "p-1" });
    await postJson(`${base}/api/cart`, { productId: "p-1" });
    const res = await postJson(`${base}/api/checkout`, {});
    expect(res.status).toBe(200);
    const order = await res.json();
    expect(order.subtotal).toBe("80.00");
    expect(order.shipping).toBe("5.00");
    expect(order.total).toBe("85.00");
    expect(typeof order.orderId).toBe("string");
  });

  it("POST /api/reset empties the cart", async () => {
    const base = await start();
    await postJson(`${base}/api/cart`, { productId: "p-2" });
    expect((await postJson(`${base}/api/reset`, {})).status).toBe(200);
    expect(await (await fetch(`${base}/api/cart`)).json()).toEqual({ lines: [], subtotal: "0.00" });
  });

  it("fault checkout-total omits shipping", async () => {
    const base = await start("checkout-total");
    await postJson(`${base}/api/cart`, { productId: "p-1" });
    const order = await (await postJson(`${base}/api/checkout`, {})).json();
    expect(order.subtotal).toBe("40.00");
    expect(order.total).toBe("40.00");
  });

  it("fault search-empty returns [] for a non-empty query", async () => {
    const base = await start("search-empty");
    expect(await (await fetch(`${base}/api/products?q=lamp`)).json()).toEqual([]);
  });

  it("fault search-empty keeps the unfiltered list of three products", async () => {
    const base = await start("search-empty");
    expect(await (await fetch(`${base}/api/products`)).json()).toHaveLength(3);
    expect(await (await fetch(`${base}/api/products?q=`)).json()).toHaveLength(3);
    expect(await (await fetch(`${base}/api/products?q=%20`)).json()).toHaveLength(3);
  });

  it(
    "fault slow-cart delays GET /api/cart by about 4000 ms",
    async () => {
      const base = await start("slow-cart");
      const startedAt = Date.now();
      const res = await fetch(`${base}/api/cart`);
      const elapsed = Date.now() - startedAt;
      expect(res.status).toBe(200);
      expect(elapsed).toBeGreaterThanOrEqual(SLOW_CART_FLOOR_MS);
    },
    SLOW_CART_TEST_TIMEOUT_MS,
  );

  it("unknown route returns 404 JSON", async () => {
    const base = await start();
    const res = await fetch(`${base}/api/nope`);
    expect(res.status).toBe(404);
    expect(res.headers.get("content-type")).toContain("application/json");
    expect(await res.json()).toEqual({ error: "not found" });
  });

  it("malformed JSON body returns 400 not a crash", async () => {
    const base = await start();
    const res = await fetch(`${base}/api/cart`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{not json",
    });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "invalid JSON body" });
    expect((await fetch(`${base}/api/products`)).status).toBe(200);
  });
});
