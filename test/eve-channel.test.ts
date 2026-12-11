import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getConfig } from "../agent/lib/config";
import { buildEveAuth, GITHUB_ACTIONS_ISSUER } from "../agent/lib/eve-auth";

// The real localDev() and routeAuth() stay in place. oidc() and vercelOidc() are replaced
// with spies that return fixed entries, so the tests check the array shape without network I/O.
const fakes = vi.hoisted(() => ({
  vercelEntry: () => ({
    attributes: {},
    authenticator: "vercel-oidc",
    principalId: "vercel-project",
    principalType: "runtime",
  }),
  oidcEntry: () => ({
    attributes: {},
    authenticator: "oidc",
    principalId: "github:repo",
    principalType: "service",
  }),
}));

const spies = vi.hoisted(() => ({
  oidc: null as unknown as ReturnType<typeof vi.fn>,
  vercelOidc: null as unknown as ReturnType<typeof vi.fn>,
}));

vi.mock("eve/channels/auth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("eve/channels/auth")>();
  spies.oidc = vi.fn(() => fakes.oidcEntry);
  spies.vercelOidc = vi.fn(() => fakes.vercelEntry);
  return { ...actual, oidc: spies.oidc, vercelOidc: spies.vercelOidc };
});

const CI_ENV = {
  QA_AGENT_CI_AUDIENCE: "qa-agent-ci",
  QA_AGENT_CI_REPOSITORY: "acme/qa-agent",
};

const ROOT = fileURLToPath(new URL("..", import.meta.url));

function read(relative: string): string {
  return readFileSync(`${ROOT}${relative}`, "utf8");
}

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("buildEveAuth", () => {
  it("with audience and repository set, the array is vercelOidc, oidc, localDev in that order", () => {
    const auth = buildEveAuth(getConfig(CI_ENV));
    expect(auth).toHaveLength(3);
    expect(auth[0]).toBe(fakes.vercelEntry);
    expect(auth[1]).toBe(fakes.oidcEntry);
    expect(spies.vercelOidc).toHaveBeenCalledTimes(1);
    expect(spies.oidc).toHaveBeenCalledTimes(1);
  });

  it("the oidc entry pins issuer, audiences [QA_AGENT_CI_AUDIENCE] and claims repository and workflow", () => {
    buildEveAuth(getConfig(CI_ENV));
    expect(spies.oidc).toHaveBeenCalledWith({
      issuer: GITHUB_ACTIONS_ISSUER,
      audiences: ["qa-agent-ci"],
      claims: { repository: ["acme/qa-agent"], workflow: ["Playwright"] },
    });
  });

  it("with QA_AGENT_CI_AUDIENCE and QA_AGENT_URL unset there is no oidc entry", () => {
    const auth = buildEveAuth(getConfig({ QA_AGENT_CI_REPOSITORY: "acme/qa-agent" }));
    expect(auth).toHaveLength(2);
    expect(auth[0]).toBe(fakes.vercelEntry);
    expect(spies.oidc).not.toHaveBeenCalled();
  });

  it("a localDev caller gets allowToolStubs true", async () => {
    vi.stubEnv("EVE_DEV", "1");
    const auth = buildEveAuth(getConfig(CI_ENV));
    const request = new Request("http://localhost:2000/eve/v1/session", { method: "POST" });
    const result = await auth[2](request);
    expect(result).toMatchObject({ authenticator: "local-dev", allowToolStubs: true });
  });

  it("an oidc or vercelOidc caller never gets allowToolStubs", async () => {
    const auth = buildEveAuth(getConfig(CI_ENV));
    const request = new Request("https://agent.example.com/eve/v1/session", { method: "POST" });
    const fromVercel = await auth[0](request);
    const fromOidc = await auth[1](request);
    expect(fromVercel).not.toHaveProperty("allowToolStubs");
    expect(fromOidc).not.toHaveProperty("allowToolStubs");
  });

  it("a request header or body claiming allowToolStubs is ignored", async () => {
    // vercelOidc (the fake) admits every request, so the walk returns its result. The request
    // claims are sent but must not reach that result.
    const { routeAuth } = await import("eve/channels/auth");
    const request = new Request("https://agent.example.com/eve/v1/session", {
      method: "POST",
      headers: { "content-type": "application/json", "x-allow-tool-stubs": "true" },
      body: JSON.stringify({ allowToolStubs: true }),
    });
    const result = await routeAuth(request, buildEveAuth(getConfig(CI_ENV)));
    expect(result).toMatchObject({ authenticator: "vercel-oidc" });
    expect(result).not.toHaveProperty("allowToolStubs");
  });
});

describe("agent/channels/eve.ts", () => {
  it("contains neither none( nor placeholderAuth(", () => {
    const source = read("agent/channels/eve.ts");
    expect(source).not.toMatch(/\bnone\(/);
    expect(source).not.toMatch(/\bplaceholderAuth\(/);
  });
});
