import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { afterEach, describe, expect, it } from "vitest";
// @ts-expect-error the demo app is plain ESM without type declarations
import { createApp } from "../examples/demo-app/src/server.mjs";

type Fault = "checkout-total" | "search-empty" | "slow-cart" | "integrity-orphan-orders";

const ZERO_COUNTS = {
  orders: { withoutItems: 0 },
  carts: { negativeTotal: 0 },
  products: { duplicateSku: 0 },
};

const servers: Server[] = [];

async function start(fault?: Fault): Promise<string> {
  const server: Server = createApp(fault ? { fault } : undefined);
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return `http://127.0.0.1:${port}`;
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

describe("demo app integrity endpoint", () => {
  it("GET /api/health/integrity returns all zero counts with no fault", async () => {
    const base = await start();
    const res = await fetch(`${base}/api/health/integrity`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("application/json");
    expect(await res.json()).toEqual(ZERO_COUNTS);
  });

  it("with fault integrity-orphan-orders orders.withoutItems is 3 and the others stay 0", async () => {
    const base = await start("integrity-orphan-orders");
    const res = await fetch(`${base}/api/health/integrity`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      orders: { withoutItems: 3 },
      carts: { negativeTotal: 0 },
      products: { duplicateSku: 0 },
    });
  });

  it("the other faults leave the counts at 0", async () => {
    for (const fault of ["checkout-total", "search-empty", "slow-cart"] as const) {
      const base = await start(fault);
      const res = await fetch(`${base}/api/health/integrity`);
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual(ZERO_COUNTS);
    }
  });
});
