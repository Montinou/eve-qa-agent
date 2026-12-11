import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

const real = vi.hoisted(() => ({ port: { sentinel: "real-github-port" } }));

vi.mock("@vercel/connect/eve", () => ({
  connectGitHubCredentials: vi.fn(() => {
    throw new Error("connectGitHubCredentials must not be called");
  }),
  connect: vi.fn(),
}));

vi.mock("../agent/lib/github-port", () => ({
  createGitHubPort: vi.fn(() => real.port),
}));

import { connectGitHubCredentials } from "@vercel/connect/eve";
import { createGitHubPort } from "../agent/lib/github-port";
import { getPorts } from "../agent/lib/ports";
import type { TokenSource } from "../agent/lib/types";

function fixtureDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "qa-ports-"));
  writeFileSync(join(dir, "issues.json"), "[]");
  return dir;
}

describe("getPorts", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("with QA_AGENT_FIXTURES set, github.botLogin is qa-agent-fixture[bot]", async () => {
    const ports = getPorts({ env: { QA_AGENT_FIXTURES: fixtureDir() } });
    await expect(ports.github.botLogin()).resolves.toBe("qa-agent-fixture[bot]");
    expect(ports.errors).toBeNull();
    expect(ports.probes).toBeNull();
    expect(ports.notify).toBeNull();
  });

  it("with QA_AGENT_FIXTURES set, connectGitHubCredentials is never called (module mock)", async () => {
    const ports = getPorts({ env: { QA_AGENT_FIXTURES: fixtureDir() } });
    await ports.github.botLogin();
    await ports.github.listIssues({ label: "qa-guard", state: "open" });
    expect(connectGitHubCredentials).not.toHaveBeenCalled();
    expect(createGitHubPort).not.toHaveBeenCalled();
  });

  it("without it, github is the real port and errors, probes, notify are null", () => {
    const ports = getPorts({ env: {} });
    expect(ports.github).toBe(real.port);
    expect(createGitHubPort).toHaveBeenCalledTimes(1);
    expect(ports.errors).toBeNull();
    expect(ports.probes).toBeNull();
    expect(ports.notify).toBeNull();
  });

  it("an empty QA_AGENT_FIXTURES selects the real port", () => {
    const ports = getPorts({ env: { QA_AGENT_FIXTURES: "" } });
    expect(ports.github).toBe(real.port);
  });

  it("ERROR_SOURCE unset gives errors null", () => {
    expect(getPorts({ env: {} }).errors).toBeNull();
  });

  it("fixture:<path> gives a fixture source", async () => {
    const dir = mkdtempSync(join(tmpdir(), "qa-ports-errors-"));
    mkdirSync(join(dir, "errors"));
    writeFileSync(
      join(dir, "errors", "events.json"),
      JSON.stringify([{ id: "a", at: "2026-12-01T00:00:00.000Z", message: "boom" }]),
    );
    const ports = getPorts({ env: { ERROR_SOURCE: `fixture:${dir}` } });
    const events = await ports.errors?.fetchSince("2026-12-01T00:00:00.000Z");
    expect(events?.map((e) => e.id)).toEqual(["a"]);
  });

  it("http without tokens gives null and with tokens calls the source with connector errors/qa-agent", async () => {
    const env = { ERROR_SOURCE: "http", ERROR_SOURCE_URL: "https://errors.example.test/feed" };
    expect(getPorts({ env }).errors).toBeNull();

    const tokens = vi.fn<TokenSource>(async () => "synthetic-token");
    const fetchMock = vi.fn(async () => new Response("[]", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    try {
      const ports = getPorts({ env, tokens });
      expect(ports.errors).not.toBeNull();
      await ports.errors?.fetchSince("2026-12-01T00:00:00.000Z");
    } finally {
      vi.unstubAllGlobals();
    }
    expect(tokens).toHaveBeenCalledTimes(1);
    expect(tokens).toHaveBeenCalledWith({ connector: "errors/qa-agent", scopes: [] });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("an http audience is passed to the token source", async () => {
    const env = {
      ERROR_SOURCE: "http",
      ERROR_SOURCE_URL: "https://errors.example.test/feed",
      ERROR_SOURCE_CONNECTOR: "errors/custom",
      ERROR_SOURCE_SCOPES: "read",
      ERROR_SOURCE_AUDIENCE: "https://errors.example.test",
    };
    const tokens = vi.fn<TokenSource>(async () => "synthetic-token");
    vi.stubGlobal("fetch", vi.fn(async () => new Response("[]", { status: 200 })));
    try {
      await getPorts({ env, tokens }).errors?.fetchSince("2026-12-01T00:00:00.000Z");
    } finally {
      vi.unstubAllGlobals();
    }
    expect(tokens).toHaveBeenCalledWith({
      connector: "errors/custom",
      scopes: ["read"],
      audience: "https://errors.example.test",
    });
  });

  it("with fixtures, errors is a fixture source only when errors/events.json exists", async () => {
    const without = fixtureDir();
    expect(getPorts({ env: { QA_AGENT_FIXTURES: without } }).errors).toBeNull();

    const withEvents = fixtureDir();
    mkdirSync(join(withEvents, "errors"));
    writeFileSync(
      join(withEvents, "errors", "events.json"),
      JSON.stringify([{ id: "a", at: "2026-12-01T00:00:00.000Z", message: "boom" }]),
    );
    const ports = getPorts({ env: { QA_AGENT_FIXTURES: withEvents } });
    const events = await ports.errors?.fetchSince("2026-12-01T00:00:00.000Z");
    expect(events?.map((e) => e.id)).toEqual(["a"]);
  });
});
