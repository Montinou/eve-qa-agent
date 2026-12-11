import { describe, expect, it, vi } from "vitest";
import { connectProvider, tokenSourceFor, withToken } from "../agent/lib/connect-token";
import type { TokenRequest } from "../agent/lib/types";

vi.mock("@vercel/connect/eve", () => ({
  connect: vi.fn((options: unknown) => ({ provider: options })),
}));

type ConnectOptions = {
  connector: string;
  principalType: string;
  tokenParams: Record<string, unknown>;
};

const providerOptions = (value: unknown): ConnectOptions =>
  (value as { provider: ConnectOptions }).provider;

const SYNTHETIC_TOKEN = "synthetic-connect-token-0001";

describe("connectProvider", () => {
  it("tokenParams omits unset fields", () => {
    const options = providerOptions(connectProvider({ connector: "acme-github" }));
    expect(options.tokenParams).toStrictEqual({});
  });

  it("scopes and resources pass through", () => {
    const options = providerOptions(
      connectProvider({
        connector: "acme-github",
        scopes: ["contents:read"],
        resources: ["repo:acme/shop"],
      }),
    );
    expect(options.tokenParams).toStrictEqual({
      scopes: ["contents:read"],
      resources: ["repo:acme/shop"],
    });
  });

  it("audience is wrapped in a one-element array", () => {
    const options = providerOptions(
      connectProvider({ connector: "acme-github", audience: "https://api.example.test" }),
    );
    expect(options.tokenParams).toStrictEqual({ audience: ["https://api.example.test"] });
  });

  it("the provider always uses principalType app", () => {
    const options = providerOptions(connectProvider({ connector: "acme-github" }));
    expect(options.principalType).toBe("app");
    expect(options.connector).toBe("acme-github");
  });
});

describe("tokenSourceFor", () => {
  const req: TokenRequest = { connector: "acme-github" };

  it("an object result { token } and a string result both yield the string", async () => {
    const fromString = tokenSourceFor({ getToken: async () => SYNTHETIC_TOKEN });
    const fromObject = tokenSourceFor({ getToken: async () => ({ token: SYNTHETIC_TOKEN }) });
    await expect(fromString(req)).resolves.toBe(SYNTHETIC_TOKEN);
    await expect(fromObject(req)).resolves.toBe(SYNTHETIC_TOKEN);
  });

  it("an empty token throws connect token unavailable", async () => {
    const emptyString = tokenSourceFor({ getToken: async () => "" });
    const emptyObject = tokenSourceFor({ getToken: async () => ({ token: "" }) });
    await expect(emptyString(req)).rejects.toThrow("connect token unavailable");
    await expect(emptyObject(req)).rejects.toThrow("connect token unavailable");
  });
});

describe("withToken", () => {
  const req: TokenRequest = { connector: "acme-github" };
  const source = async () => SYNTHETIC_TOKEN;

  it("passes the resolved token to use and returns its result", async () => {
    const result = await withToken(source, req, async (token) => `used:${token.length}`);
    expect(result).toBe(`used:${SYNTHETIC_TOKEN.length}`);
  });

  it("withToken rethrows an error whose message contained the token as redacted", async () => {
    const failure = withToken(source, req, async (token) => {
      throw new Error(`upstream rejected ${token}`);
    });
    await expect(failure).rejects.toThrow("upstream rejected [redacted]");
    await expect(failure).rejects.not.toThrow(SYNTHETIC_TOKEN);
  });

  it("redacts known token shapes in a rethrown error", async () => {
    const shapes = [
      "ghp_abcdefghijklmnopqrstuvwxyz0123456789",
      "github_pat_11ABCDEFG0123456789_abcdefghijklmnop",
      "xoxb-1234567890-abcdefghij",
      "sk-abcdefghijklmnopqrstuvwx",
      "Bearer abcdefghijklmnopqrstuvwxyz",
    ];
    for (const shape of shapes) {
      const failure = withToken(source, req, async () => {
        throw new Error(`leaked ${shape}`);
      });
      await expect(failure).rejects.toThrow("leaked [redacted]");
      await expect(failure).rejects.not.toThrow(shape);
    }
  });
});
