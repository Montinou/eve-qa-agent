import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  MAX_EVENTS,
  fixtureSource,
  httpJsonSource,
  sanitizeEvents,
  sanitizeVolume,
} from "../agent/lib/error-source";

const BEARER = "ghp_abcdefghijklmnopqrstuvwxyz0123456789";

function ev(id: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return { id, at: "2026-12-01T00:00:00.000Z", message: `boom ${id}`, ...extra };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

describe("sanitizeEvents", () => {
  it("thousands of events are capped at 500 newest", () => {
    const raw = Array.from({ length: 2000 }, (_, i) =>
      ev(`e${i}`, { at: new Date(Date.UTC(2026, 0, 1) + i * 1000).toISOString() }),
    );
    const out = sanitizeEvents(raw);
    expect(MAX_EVENTS).toBe(500);
    expect(out).toHaveLength(500);
    const ids = new Set(out.map((e) => e.id));
    expect(ids.has("e1999")).toBe(true);
    expect(ids.has("e1500")).toBe(true);
    expect(ids.has("e1499")).toBe(false);
    expect(ids.has("e0")).toBe(false);
  });

  it("duplicate ids are dropped", () => {
    const out = sanitizeEvents([ev("a"), ev("b"), ev("a", { message: "later copy" })]);
    expect(out.map((e) => e.id)).toEqual(["a", "b"]);
    expect(out[0].message).toBe("boom a");
  });

  it('counts of -3, NaN, "7" and 1e12 become 1, 1, 1 and 1000000', () => {
    const out = sanitizeEvents([
      ev("a", { count: -3 }),
      ev("b", { count: Number.NaN }),
      ev("c", { count: "7" }),
      ev("d", { count: 1e12 }),
      ev("e", { count: 4 }),
      ev("f", { count: 2.9 }),
      ev("g"),
    ]);
    expect(out.map((e) => e.count)).toEqual([1, 1, 1, 1000000, 4, 2, undefined]);
  });

  it("invalid items are dropped, valid ones kept", () => {
    const out = sanitizeEvents([
      ev("a"),
      null,
      "text",
      42,
      [],
      { id: "no-message", at: "2026-12-01T00:00:00.000Z" },
      { id: 7, at: "x", message: "m" },
      ev("b", { status: "500" }),
      ev("c", { route: "/api/x", status: 500 }),
    ]);
    expect(out.map((e) => e.id)).toEqual(["a", "c"]);
  });

  it("a non-array input gives an empty list", () => {
    expect(sanitizeEvents({ id: "a" })).toEqual([]);
    expect(sanitizeEvents(null)).toEqual([]);
    expect(sanitizeEvents(undefined)).toEqual([]);
  });
});

describe("sanitizeVolume", () => {
  it("keeps only non-negative finite integers", () => {
    expect(
      sanitizeVolume({ "/a": 5, "/b": -1, "/c": 1.5, "/d": "9", "/e": Number.NaN, "/f": 0, "/g": null }),
    ).toEqual({ "/a": 5, "/f": 0 });
  });

  it("non-objects give an empty map and __proto__ stays an own key", () => {
    expect(sanitizeVolume(null)).toEqual({});
    expect(sanitizeVolume([1, 2])).toEqual({});
    expect(sanitizeVolume("x")).toEqual({});
    const polluted = sanitizeVolume(JSON.parse('{"__proto__": 3, "/a": 1}'));
    expect(Object.getPrototypeOf(polluted)).toBe(Object.prototype);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(polluted["/a"]).toBe(1);
  });
});

describe("fixtureSource", () => {
  function dirWith(files: Record<string, unknown>): string {
    const dir = mkdtempSync(join(tmpdir(), "qa-errsrc-"));
    mkdirSync(join(dir, "errors"));
    for (const [name, body] of Object.entries(files)) {
      writeFileSync(join(dir, "errors", name), JSON.stringify(body));
    }
    return dir;
  }

  it("reads events.json through sanitizeEvents and volume.json when present", async () => {
    const src = fixtureSource(dirWith({ "events.json": [ev("a", { count: -1 }), { bad: true }], "volume.json": { "/a": 3, "/b": -2 } }));
    const events = await src.fetchSince("2026-01-01T00:00:00.000Z");
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ id: "a", count: 1 });
    await expect(src.volumeSince?.("2026-01-01T00:00:00.000Z")).resolves.toEqual({ "/a": 3 });
  });

  it("volumeSince is {} without volume.json", async () => {
    const src = fixtureSource(dirWith({ "events.json": [ev("a")] }));
    await expect(src.volumeSince?.("2026-01-01T00:00:00.000Z")).resolves.toEqual({});
  });

  it("an invalid events.json throws without echoing its content", async () => {
    const dir = mkdtempSync(join(tmpdir(), "qa-errsrc-"));
    mkdirSync(join(dir, "errors"));
    writeFileSync(join(dir, "errors", "events.json"), `not json ${BEARER}`);
    await expect(fixtureSource(dir).fetchSince("x")).rejects.toThrow(/not valid JSON/);
    await expect(fixtureSource(dir).fetchSince("x")).rejects.not.toThrow(BEARER);
  });
});

describe("httpJsonSource", () => {
  const since = "2026-12-01T00:00:00.000Z";

  it("an array body and an { events, volume } body both parse", async () => {
    const arrayFetch = vi.fn(async () => jsonResponse([ev("a"), ev("b")]));
    const a = httpJsonSource("https://errors.example.test/feed", async () => "t", { fetch: arrayFetch as unknown as typeof fetch });
    expect((await a.fetchSince(since)).map((e) => e.id)).toEqual(["a", "b"]);

    const objFetch = vi.fn(async () => jsonResponse({ events: [ev("c")], volume: { "/x": 4, "/y": -1 } }));
    const b = httpJsonSource("https://errors.example.test/feed", async () => "t", { fetch: objFetch as unknown as typeof fetch });
    expect((await b.fetchSince(since)).map((e) => e.id)).toEqual(["c"]);
    await expect(b.volumeSince?.(since)).resolves.toEqual({ "/x": 4 });
  });

  it("volumeSince returns {} when the body has no volume", async () => {
    const f = vi.fn(async () => jsonResponse([ev("a")]));
    const src = httpJsonSource("https://errors.example.test/feed", async () => "t", { fetch: f as unknown as typeof fetch });
    await expect(src.volumeSince?.(since)).resolves.toEqual({});
    const g = vi.fn(async () => jsonResponse({ events: [ev("a")] }));
    const src2 = httpJsonSource("https://errors.example.test/feed", async () => "t", { fetch: g as unknown as typeof fetch });
    await expect(src2.volumeSince?.(since)).resolves.toEqual({});
  });

  it("the bearer is sent and a 500 response throws with no token text", async () => {
    const f = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      void init;
      return new Response(`upstream said ${BEARER}`, { status: 500, statusText: `Bad ${BEARER}` });
    });
    const src = httpJsonSource("https://errors.example.test/feed?x=1", async () => BEARER, { fetch: f as unknown as typeof fetch });
    const err = await src.fetchSince(since).then(
      () => null,
      (e: unknown) => e as Error,
    );
    expect(err).toBeInstanceOf(Error);
    expect(err?.message).toContain("500");
    expect(err?.message).not.toContain(BEARER);
    expect(String(err?.stack)).not.toContain(BEARER);
    const [url, init] = f.mock.calls[0];
    const u = new URL(String(url));
    expect(u.searchParams.get("since")).toBe(since);
    expect(u.searchParams.get("x")).toBe("1");
    const headers = new Headers(init?.headers);
    expect(headers.get("authorization")).toBe(`Bearer ${BEARER}`);
    expect(init?.method).toBe("GET");
    expect(init?.redirect).toBe("error");
  });

  it("a failing bearer or fetch surfaces a generic error with no token text", async () => {
    const f = vi.fn(async () => {
      throw new Error(`socket closed for ${BEARER}`);
    });
    const a = httpJsonSource("https://errors.example.test/feed", async () => "t", { fetch: f as unknown as typeof fetch });
    await expect(a.fetchSince(since)).rejects.not.toThrow(BEARER);
    const b = httpJsonSource("https://errors.example.test/feed", async () => {
      throw new Error(`no token ${BEARER}`);
    }, { fetch: f as unknown as typeof fetch });
    await expect(b.fetchSince(since)).rejects.not.toThrow(BEARER);
    expect(f).toHaveBeenCalledTimes(1);
  });

  it("a non-JSON 200 body throws a generic error", async () => {
    const f = vi.fn(async () => new Response(`<html>${BEARER}</html>`, { status: 200 }));
    const src = httpJsonSource("https://errors.example.test/feed", async () => "t", { fetch: f as unknown as typeof fetch });
    const err = await src.fetchSince(since).then(() => null, (e: unknown) => e as Error);
    expect(err?.message).toMatch(/invalid JSON/);
    expect(err?.message).not.toContain(BEARER);
  });

  it("a fetch that never resolves throws after timeoutMs", async () => {
    const f = vi.fn(() => new Promise<Response>(() => {}));
    const src = httpJsonSource("https://errors.example.test/feed", async () => "t", {
      fetch: f as unknown as typeof fetch,
      timeoutMs: 25,
    });
    const started = Date.now();
    await expect(src.fetchSince(since)).rejects.toThrow(/timed out/);
    expect(Date.now() - started).toBeLessThan(2000);
  });
});
