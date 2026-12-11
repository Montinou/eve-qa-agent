import { mkdtempSync, writeFileSync } from "node:fs";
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
});
