import { describe, expect, it } from "vitest";
import type { ErrorEvent } from "../agent/lib/types";
import { clusterEvents, fingerprint, normalizeMessage, topAppFrame } from "../agent/lib/fingerprint";

const stackWith = (...frames: string[]) => ["Error: boom", ...frames.map((f) => `    at ${f}`)].join("\n");

const ev = (over: Partial<ErrorEvent> = {}): ErrorEvent => ({
  id: "e1",
  at: "2026-12-11T10:00:00.000Z",
  message: "boom",
  ...over,
});

describe("normalizeMessage", () => {
  it("replaces numbers, uuids, hex runs and quoted values with placeholders", () => {
    const out = normalizeMessage(
      `User 42 failed id 123e4567-e89b-12d3-a456-426614174000 token deadbeef12 name "Alice" path 'x/y' tag \`z\``,
    );
    expect(out).not.toMatch(/42|Alice|deadbeef|123e4567|x\/y/);
    expect(out).toContain("User");
  });
});

describe("topAppFrame", () => {
  it("keeps frames whose path merely contains internal/ or node: inside the app", () => {
    expect(topAppFrame(stackWith("run (/app/src/internal/jobs.ts:3:4)"))).toBe("at run (/app/src/internal/jobs.ts)");
    expect(topAppFrame(stackWith("/app/src/internal/x.ts:1:2"))).toBe("at /app/src/internal/x.ts");
  });

  it("returns null for no stack or no app frame", () => {
    expect(topAppFrame(undefined)).toBeNull();
    expect(topAppFrame(stackWith("a (/x/node_modules/lib/i.js:1:2)", "node:internal/process:3:4"))).toBeNull();
  });

  it("strips line and column", () => {
    expect(topAppFrame(stackWith("handler (/app/src/cart.ts:10:20)"))).toBe("at handler (/app/src/cart.ts)");
    expect(topAppFrame(stackWith("/app/src/cart.ts:10:20"))).toBe("at /app/src/cart.ts");
  });
});

describe("fingerprint", () => {
  it("same message with different numbers, ids, hex and quoted values gives one fingerprint", () => {
    const a = ev({ message: `Order 12 for "bob" failed: 123e4567-e89b-12d3-a456-426614174000 0xdeadbeef` });
    const b = ev({ message: `Order 9876 for "carol" failed: 00000000-0000-4000-8000-000000000001 0xabcdef12` });
    expect(fingerprint(a)).toBe(fingerprint(b));
    expect(fingerprint(a)).toMatch(/^[0-9a-f]{64}$/);
  });

  it("a number gets one placeholder whatever its digit count", () => {
    expect(fingerprint(ev({ message: "Order 12 not found" }))).toBe(fingerprint(ev({ message: "Order 1234567 not found" })));
    expect(normalizeMessage("Order 1234567 not found")).toBe("Order <n> not found");
    expect(normalizeMessage("id 0x123456 and deadbeef12")).toBe("id <hex> and <hex>");
  });

  it("different messages give different fingerprints", () => {
    expect(fingerprint(ev({ message: "cart empty" }))).not.toBe(fingerprint(ev({ message: "cart full" })));
  });

  it("a different top app frame gives a different fingerprint", () => {
    const a = ev({ stack: stackWith("a (/app/src/a.ts:1:1)") });
    const b = ev({ stack: stackWith("b (/app/src/b.ts:1:1)") });
    expect(fingerprint(a)).not.toBe(fingerprint(b));
  });

  it("node_modules frames are skipped", () => {
    const a = ev({ stack: stackWith("x (/app/node_modules/lib/i.js:1:1)", "a (/app/src/a.ts:5:6)") });
    const b = ev({ stack: stackWith("y (/app/node_modules/other/j.js:9:9)", "a (/app/src/a.ts:7:8)") });
    expect(fingerprint(a)).toBe(fingerprint(b));
  });
});

describe("clusterEvents", () => {
  it("sums counts and keeps at most 5 messages", () => {
    const events: ErrorEvent[] = [
      ev({ id: "1", message: "alpha", count: 3, route: "/api/a", status: 503 }),
      ev({ id: "2", message: "alpha", route: "/api/a" }),
      ev({ id: "3", message: "alpha", count: 2, route: "/api/b", clientReported: true }),
    ];
    const [c, ...rest] = clusterEvents(events);
    expect(rest).toHaveLength(0);
    expect(c?.count).toBe(6);
    expect(c?.routes).toEqual(["/api/a", "/api/b"]);
    expect(c?.messages).toEqual(["alpha"]);
    expect(c?.status).toBe(503);
    expect(c?.clientReported).toBe(true);
    expect(c?.events).toHaveLength(3);

    // same top app frame, messages that normalise to the same text but differ raw
    const many = Array.from({ length: 8 }, (_, i) => ev({ id: `m${i}`, message: `failed "v${i}"` }));
    const [m] = clusterEvents(many);
    expect(m?.messages).toHaveLength(5);
    expect(m?.count).toBe(8);
  });

  it("splits events with different fingerprints", () => {
    const cs = clusterEvents([ev({ message: "a" }), ev({ message: "b" })]);
    expect(cs).toHaveLength(2);
    expect(cs[0]?.stack).toBeNull();
    expect(cs[0]?.release).toBeNull();
  });
});
