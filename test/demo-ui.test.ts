import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { afterEach, describe, expect, it } from "vitest";
// @ts-expect-error the demo app is plain ESM without type declarations
import { createApp } from "../examples/demo-app/src/server.mjs";

const servers: Server[] = [];

async function start(): Promise<string> {
  const server: Server = createApp();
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

async function postForm(url: string, fields: Record<string, string>): Promise<Response> {
  return fetch(url, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(fields).toString(),
    redirect: "manual",
  });
}

function testIdCount(html: string, id: string): number {
  return html.split(`data-testid="${id}"`).length - 1;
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

describe("demo app pages", () => {
  it("GET / redirects to /signin", async () => {
    const base = await start();
    const res = await fetch(`${base}/`, { redirect: "manual" });
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("/signin");
  });

  it("/signin has email, password and signin-submit", async () => {
    const base = await start();
    const res = await fetch(`${base}/signin`);
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain('data-testid="email"');
    expect(html).toContain('data-testid="password"');
    expect(html).toContain('data-testid="signin-submit"');
  });

  it("POST /signin with the demo credentials redirects to /products", async () => {
    const base = await start();
    const res = await postForm(`${base}/signin`, {
      email: "demo@example.test",
      password: "demo-pass",
    });
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("/products");
  });

  it("POST /signin with a wrong password stays on the sign-in page", async () => {
    const base = await start();
    const res = await postForm(`${base}/signin`, {
      email: "demo@example.test",
      password: "wrong",
    });
    expect(res.status).toBe(401);
    const html = await res.text();
    expect(html).toContain('data-testid="signin-submit"');
    expect(html).toContain('data-testid="signin-error"');
  });

  it("/products lists product-card three times and has search-input", async () => {
    const base = await start();
    const res = await fetch(`${base}/products`);
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(testIdCount(html, "product-card")).toBe(3);
    expect(html).toContain('data-testid="search-input"');
  });

  it("/products/p-1 has add-to-cart", async () => {
    const base = await start();
    const res = await fetch(`${base}/products/p-1`);
    expect(res.status).toBe(200);
    expect(await res.text()).toContain('data-testid="add-to-cart"');
  });

  it("unknown product id returns 404 page", async () => {
    const base = await start();
    const res = await fetch(`${base}/products/p-999`);
    expect(res.status).toBe(404);
    expect(res.headers.get("content-type")).toContain("text/html");
    expect(await res.text()).toContain("Not found");
  });

  it("/cart shows cart-line and cart-total after an API add", async () => {
    const base = await start();
    await postJson(`${base}/api/cart`, { productId: "p-1" });
    const res = await fetch(`${base}/cart`);
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(testIdCount(html, "cart-line")).toBe(1);
    expect(html).toContain('data-testid="cart-total"');
    expect(html).toContain("40.00");
  });

  it("/checkout has checkout-submit; submitting shows order-confirmation and order-total", async () => {
    const base = await start();
    await postJson(`${base}/api/cart`, { productId: "p-1" });
    const page = await fetch(`${base}/checkout`);
    expect(await page.text()).toContain('data-testid="checkout-submit"');

    const res = await postForm(`${base}/checkout`, {});
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain('data-testid="order-confirmation"');
    expect(html).toContain('data-testid="order-total"');
    expect(html).toContain("45.00");
  });

  it("HTML escapes the q parameter", async () => {
    const base = await start();
    const payload = '"><script>alert(1)</script>';
    const res = await fetch(`${base}/products?q=${encodeURIComponent(payload)}`);
    const html = await res.text();
    expect(html).not.toContain("<script>alert(1)</script>");
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
  });
});
