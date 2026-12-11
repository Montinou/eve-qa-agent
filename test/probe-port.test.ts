import { describe, expect, it, vi } from "vitest";
import { httpProbePort } from "../agent/lib/probe-port";

const BEARER = "ghp_abcdefghijklmnopqrstuvwxyz0123456789";
const BASE = "https://integrity.example.test/base";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

function port(fetchMock: typeof fetch, bearer = async () => BEARER) {
  return httpProbePort(BASE, bearer, { fetch: fetchMock, timeoutMs: 200 });
}

describe("httpProbePort", () => {
  it("a path with .., //, a scheme or no leading slash is refused before fetch", async () => {
    const fetchMock = vi.fn(async () => jsonResponse({}));
    const bearer = vi.fn(async () => BEARER);
    const p = port(fetchMock as unknown as typeof fetch, bearer);
    const bad = [
      "health",
      "/a/../b",
      "/..",
      "//evil.example.test/x",
      "/a//b",
      "https://evil.example.test/x",
      "/http://evil.example.test",
      "/a/%2e%2e/b",
      "/a%2F%2Fb",
      "/a\\b",
      "/a\nb",
      "",
    ];
    for (const path of bad) {
      await expect(p.getJson(path, "connect")).rejects.toThrow("invalid probe path");
    }
    expect(fetchMock).not.toHaveBeenCalled();
    expect(bearer).not.toHaveBeenCalled();
  });

  it("auth none sends no Authorization header", async () => {
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => jsonResponse({ ok: true }));
    const bearer = vi.fn(async () => BEARER);
    const p = port(fetchMock as unknown as typeof fetch, bearer);
    await expect(p.getJson("/health", "none")).resolves.toEqual({ ok: true });
    expect(fetchMock.mock.calls[0]?.[0]).toBe(`${BASE}/health`);
    const headers = new Headers(fetchMock.mock.calls[0]?.[1]?.headers);
    expect(headers.has("authorization")).toBe(false);
    expect(bearer).not.toHaveBeenCalled();
  });

  it("auth connect sends the bearer", async () => {
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => jsonResponse([1, 2]));
    const p = port(fetchMock as unknown as typeof fetch);
    await expect(p.getJson("/cases?x=1", "connect")).resolves.toEqual([1, 2]);
    expect(fetchMock.mock.calls[0]?.[0]).toBe(`${BASE}/cases?x=1`);
    const headers = new Headers(fetchMock.mock.calls[0]?.[1]?.headers);
    expect(headers.get("authorization")).toBe(`Bearer ${BEARER}`);
  });

  it("a 500 and a non-JSON body throw with no token text", async () => {
    const p500 = port(vi.fn(async () => new Response(`boom ${BEARER}`, { status: 500 })) as unknown as typeof fetch);
    const err500 = await p500.getJson("/x", "connect").catch((e: Error) => e);
    expect(err500).toBeInstanceOf(Error);
    expect((err500 as Error).message).toContain("500");
    expect((err500 as Error).message).not.toContain(BEARER);

    const pHtml = port(vi.fn(async () => new Response(`<html>${BEARER}`, { status: 200 })) as unknown as typeof fetch);
    const errHtml = await pHtml.getJson("/x", "connect").catch((e: Error) => e);
    expect((errHtml as Error).message).toContain("invalid JSON");
    expect((errHtml as Error).message).not.toContain(BEARER);

    const pNet = port(
      vi.fn(async () => {
        throw new Error(`connect failed with Bearer ${BEARER}`);
      }) as unknown as typeof fetch,
    );
    const errNet = await pNet.getJson("/x", "connect").catch((e: Error) => e);
    expect((errNet as Error).message).not.toContain(BEARER);
  });

  it("a timeout throws and a failing bearer throws without the token", async () => {
    const hang = vi.fn(() => new Promise<Response>(() => {}));
    const err = await port(hang as unknown as typeof fetch).getJson("/x", "none").catch((e: Error) => e);
    expect((err as Error).message).toContain("timed out");

    const bearer = async (): Promise<string> => {
      throw new Error(`no ${BEARER}`);
    };
    const p = port(vi.fn() as unknown as typeof fetch, bearer);
    const errTok = await p.getJson("/x", "connect").catch((e: Error) => e);
    expect((errTok as Error).message).toContain("token unavailable");
    expect((errTok as Error).message).not.toContain(BEARER);
  });

  it("an invalid base URL throws without echoing it", async () => {
    const p = httpProbePort("not a url", async () => BEARER, { fetch: vi.fn() as unknown as typeof fetch });
    await expect(p.getJson("/x", "none")).rejects.toThrow("invalid probe base url");
  });
});
