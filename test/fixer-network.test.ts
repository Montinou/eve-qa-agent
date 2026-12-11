import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import {
  ALLOWED_HOSTS,
  PREPARE_COMMANDS,
  assertReadOnly,
  checkoutCommands,
  checkoutLease,
  checkoutTokenRequest,
  isPublicRepo,
  openPolicy,
  runPrepareCheckout,
  tokenPermissions,
} from "../agent/lib/fixer-network";
import type { SandboxLike } from "../agent/lib/fixer-tools";

const TOKEN = "ghs_0123456789abcdefghijklmnopqrstuvwxyz";
const REPO_URL = "https://github.com/acme/app";
const REPO = "acme/app";
const SHA = "0123456789abcdef0123456789abcdef01234567";
const cfg = { githubConnector: "github/qa-agent" };

type Deps = Parameters<typeof runPrepareCheckout>[2];

// When an order array is given, every command is recorded as run:<command> in it.
function fakeSandbox(exitCode = 0, output = "", order?: string[]) {
  const commands: string[] = [];
  const sandbox: SandboxLike & { commands: string[] } = {
    commands,
    async readTextFile() {
      throw new Error("unused");
    },
    async writeTextFile() {
      throw new Error("unused");
    },
    async run({ command }) {
      commands.push(command);
      order?.push(`run:${command}`);
      return { exitCode, stdout: output, stderr: "" };
    },
  };
  return sandbox;
}

function hasLeaseTransform(policy: unknown): boolean {
  return (policy as { allow: Record<string, Rule[]> }).allow["github.com"][0]?.transform !== undefined;
}

// Records each setLease call as setLease:lease or setLease:open into the shared order array.
function recordLease(order: string[]): Deps["setLease"] {
  return vi.fn(async (policy: unknown, _options: { persist: false }) => {
    order.push(hasLeaseTransform(policy) ? "setLease:lease" : "setLease:open");
  });
}

function deps(overrides: Partial<Deps> = {}) {
  return {
    isPublic: vi.fn(async (_url: string) => false),
    isLocalSandbox: false,
    tokens: vi.fn(async (_req: unknown) => TOKEN),
    tokenPermissions: vi.fn(async (_token: string) => ({ contents: "read" })),
    setLease: vi.fn(async (_policy: unknown, _options: { persist: false }) => {}),
    cfg,
    ...overrides,
  };
}

type Rule = { transform?: { headers: Record<string, string> }[] };

describe("fixer network policy", () => {
  it("openPolicy lists exactly ALLOWED_HOSTS with no transform", () => {
    const allow = openPolicy().allow as Record<string, Rule[]>;
    expect(Object.keys(allow).sort()).toEqual([...ALLOWED_HOSTS].sort());
    for (const host of ALLOWED_HOSTS) expect(allow[host]).toEqual([]);
  });

  it("checkoutLease adds the Basic authorization transform to github.com only and keeps every other allowed host", () => {
    const allow = checkoutLease(TOKEN).allow as Record<string, Rule[]>;
    expect(Object.keys(allow).sort()).toEqual([...ALLOWED_HOSTS].sort());
    expect(allow["github.com"]).toEqual([
      { transform: [{ headers: { authorization: expect.stringMatching(/^Basic /) } }] },
    ]);
    for (const host of ALLOWED_HOSTS.filter((h) => h !== "github.com")) {
      expect(allow[host]).toEqual([]);
    }
  });

  it("the Basic value decodes to x-access-token:<token>", () => {
    const allow = checkoutLease(TOKEN).allow as Record<string, Rule[]>;
    const header = allow["github.com"][0].transform![0].headers.authorization;
    const decoded = Buffer.from(header.replace(/^Basic /, ""), "base64").toString("utf8");
    expect(decoded).toBe(`x-access-token:${TOKEN}`);
  });

  it("checkoutTokenRequest has no scope containing write and names only the one repository", () => {
    const req = checkoutTokenRequest(cfg, REPO);
    expect(req).not.toBeNull();
    expect(req!.scopes!.some((s) => s.includes("write"))).toBe(false);
    expect(req!.resources).toEqual([REPO]);
    expect(req!.connector).toBe("github/qa-agent");
    expect(checkoutTokenRequest(cfg, REPO, null)).toBeNull();
  });

  it("with READ_ONLY_SCOPE null a public repository still checks out with no token and a private one is refused with the no read-only scope reason, before any token request", async () => {
    const pub = deps({ readOnlyScope: null, isPublic: async () => true });
    expect(await runPrepareCheckout({ repoUrl: REPO_URL, sha: SHA }, fakeSandbox(), pub)).toEqual({ ok: true });
    expect(pub.tokens).not.toHaveBeenCalled();
    expect(pub.setLease).not.toHaveBeenCalled();

    const priv = deps({ readOnlyScope: null });
    expect(await runPrepareCheckout({ repoUrl: REPO_URL, sha: SHA }, fakeSandbox(), priv)).toEqual({
      ok: false,
      error: "no read-only GitHub scope confirmed; private repositories are not supported",
    });
    expect(priv.tokens).not.toHaveBeenCalled();
    expect(priv.setLease).not.toHaveBeenCalled();
  });

  it("a minted token reporting contents:write is refused and no lease is set", async () => {
    const d = deps({ tokenPermissions: async () => ({ contents: "write" }) });
    expect(await runPrepareCheckout({ repoUrl: REPO_URL, sha: SHA }, fakeSandbox(), d)).toEqual({
      ok: false,
      error: "checkout token is not read-only",
    });
    expect(d.setLease).not.toHaveBeenCalled();
  });

  it("a token whose permissions map is null or holds any write permission besides contents is refused", async () => {
    const maps: (Record<string, string> | null)[] = [
      null,
      {},
      { contents: "read", issues: "write" },
      { contents: "read", administration: "admin" },
    ];
    for (const perms of maps) {
      const d = deps({ tokenPermissions: async () => perms });
      const result = await runPrepareCheckout({ repoUrl: REPO_URL, sha: SHA }, fakeSandbox(), d);
      expect(result).toEqual({ ok: false, error: "checkout token is not read-only" });
      expect(d.setLease).not.toHaveBeenCalled();
    }
    expect(assertReadOnly(null)).toEqual({ ok: false, error: "token permissions unknown" });
  });

  it("a token reporting contents:read only sets the lease, then withdraws it", async () => {
    const d = deps({ tokenPermissions: async () => ({ contents: "read", metadata: "read" }) });
    expect(await runPrepareCheckout({ repoUrl: REPO_URL, sha: SHA }, fakeSandbox(), d)).toEqual({ ok: true });
    expect(d.setLease).toHaveBeenCalledTimes(2);
    const [policy, options] = vi.mocked(d.setLease).mock.calls[0];
    expect((policy as { allow: Record<string, Rule[]> }).allow["github.com"][0].transform![0].headers.authorization).toMatch(
      /^Basic /,
    );
    expect(options).toEqual({ persist: false });
  });

  it("a private checkout withdraws the lease after the clone commands, with persist false", async () => {
    const order: string[] = [];
    const d = deps({ setLease: recordLease(order) });
    expect(await runPrepareCheckout({ repoUrl: REPO_URL, sha: SHA }, fakeSandbox(0, "", order), d)).toEqual({ ok: true });
    expect(order).toEqual([
      "setLease:lease",
      ...checkoutCommands(REPO_URL, SHA).map((c) => `run:${c}`),
      "setLease:open",
    ]);
    expect(d.setLease).toHaveBeenLastCalledWith(openPolicy(), { persist: false });
  });

  it("a failing command still withdraws the lease, and the command error is returned", async () => {
    const order: string[] = [];
    const d = deps({ setLease: recordLease(order) });
    const result = await runPrepareCheckout({ repoUrl: REPO_URL, sha: SHA }, fakeSandbox(1, "denied", order), d);
    expect(result.ok).toBe(false);
    expect(result).toMatchObject({ error: expect.stringContaining("exited with 1") });
    expect(order).toEqual(["setLease:lease", `run:${checkoutCommands(REPO_URL, SHA)[0]}`, "setLease:open"]);
    expect(d.setLease).toHaveBeenLastCalledWith(openPolicy(), { persist: false });
  });

  it("a lease that fails to apply returns ok:false, runs no command and never exposes the token", async () => {
    const d = deps({
      setLease: vi.fn(async () => {
        throw new Error(`refused ${TOKEN}`);
      }),
    });
    const sb = fakeSandbox();
    const result = await runPrepareCheckout({ repoUrl: REPO_URL, sha: SHA }, sb, d);
    expect(result.ok).toBe(false);
    expect(JSON.stringify(result)).not.toContain(TOKEN);
    expect(sb.commands).toEqual([]);
  });

  it("a withdrawal that fails returns ok:false even when every command succeeded", async () => {
    const d = deps({
      setLease: vi.fn(async (policy: unknown) => {
        if (!hasLeaseTransform(policy)) throw new Error(`reset refused ${TOKEN}`);
      }),
    });
    const result = await runPrepareCheckout({ repoUrl: REPO_URL, sha: SHA }, fakeSandbox(), d);
    expect(result.ok).toBe(false);
    expect(result).toMatchObject({ error: expect.stringContaining("reset refused") });
    expect(JSON.stringify(result)).not.toContain(TOKEN);
  });

  it("the prepare step carries no use-step marker, so its sandbox and deps are never serialized", () => {
    const source = readFileSync(resolve(fileURLToPath(new URL(".", import.meta.url)), "../agent/lib/fixer-network.ts"), "utf8");
    expect(source).not.toMatch(/["']use step["']/);
  });

  it("checkoutCommands contains no --with-deps and runs npm ci --ignore-scripts", () => {
    const commands = checkoutCommands(REPO_URL, SHA);
    expect(commands.join("\n")).not.toContain("--with-deps");
    expect(commands.some((c) => c.startsWith("git clone "))).toBe(true);
    expect(commands.some((c) => c.includes(`git checkout ${SHA}`))).toBe(true);
    expect(commands.some((c) => c.includes("npm ci --ignore-scripts"))).toBe(true);
    expect(commands.some((c) => c.includes("npx playwright install chromium"))).toBe(true);
    expect(PREPARE_COMMANDS.join("\n")).not.toContain("--with-deps");
  });

  it("runPrepareCheckout rejects a non-https url, another host and a short sha", async () => {
    const bad = [
      "http://github.com/acme/app",
      "https://gitlab.com/acme/app",
      "https://github.com/acme/app/../x",
      "https://github.com/acme/app.git",
      "https://github.com/acme",
    ];
    for (const repoUrl of bad) {
      const d = deps();
      const sb = fakeSandbox();
      const result = await runPrepareCheckout({ repoUrl, sha: SHA }, sb, d);
      expect(result.ok).toBe(false);
      expect(d.isPublic).not.toHaveBeenCalled();
      expect(sb.commands).toEqual([]);
    }
    const shortSha = deps();
    expect((await runPrepareCheckout({ repoUrl: REPO_URL, sha: "abc123" }, fakeSandbox(), shortSha)).ok).toBe(false);
    expect(shortSha.tokens).not.toHaveBeenCalled();
  });

  it("a public repository resolves no token and sets no lease", async () => {
    const d = deps({ isPublic: async () => true });
    const sb = fakeSandbox();
    expect(await runPrepareCheckout({ repoUrl: REPO_URL, sha: SHA }, sb, d)).toEqual({ ok: true });
    expect(d.tokens).not.toHaveBeenCalled();
    expect(d.setLease).not.toHaveBeenCalled();
    expect(sb.commands.length).toBe(checkoutCommands(REPO_URL, SHA).length);
  });

  it("a private repository on the local sandbox is refused before any token request", async () => {
    const d = deps({ isLocalSandbox: true });
    expect(await runPrepareCheckout({ repoUrl: REPO_URL, sha: SHA }, fakeSandbox(), d)).toEqual({
      ok: false,
      error: "private repositories need the Vercel sandbox",
    });
    expect(d.tokens).not.toHaveBeenCalled();
  });

  it("a private repository on the Vercel sandbox sets the lease with persist false", async () => {
    const d = deps();
    expect(await runPrepareCheckout({ repoUrl: REPO_URL, sha: SHA }, fakeSandbox(), d)).toEqual({ ok: true });
    expect(d.tokens).toHaveBeenCalledWith({ connector: "github/qa-agent", scopes: ["contents:read"], resources: [REPO] });
    expect(d.setLease).toHaveBeenCalledWith(expect.objectContaining({ allow: expect.any(Object) }), { persist: false });
  });

  it("the result and any error never contain the token", async () => {
    const leaky = deps({ tokenPermissions: async () => { throw new Error(`boom ${TOKEN}`); } });
    const failed = await runPrepareCheckout({ repoUrl: REPO_URL, sha: SHA }, fakeSandbox(), leaky);
    expect(JSON.stringify(failed)).not.toContain(TOKEN);

    const echoing = deps();
    const result = await runPrepareCheckout(
      { repoUrl: REPO_URL, sha: SHA },
      fakeSandbox(1, `clone failed with ${TOKEN}`),
      echoing,
    );
    expect(result.ok).toBe(false);
    expect(JSON.stringify(result)).not.toContain(TOKEN);
  });

  it("isPublicRepo is true only for a 200 with private false, and anything else is private", async () => {
    const reply = (status: number, body: unknown) =>
      (async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;
    expect(await isPublicRepo(REPO_URL, reply(200, { private: false }))).toBe(true);
    expect(await isPublicRepo(REPO_URL, reply(200, { private: true }))).toBe(false);
    expect(await isPublicRepo(REPO_URL, reply(404, {}))).toBe(false);
    expect(
      await isPublicRepo(REPO_URL, (async () => {
        throw new Error("offline");
      }) as unknown as typeof fetch),
    ).toBe(false);
  });

  it("tokenPermissions maps the repository role flags of the installation repositories to contents", async () => {
    const reply = (repositories: unknown) =>
      (async () => new Response(JSON.stringify({ repositories }), { status: 200 })) as unknown as typeof fetch;
    expect(await tokenPermissions(TOKEN, reply([{ permissions: { pull: true, push: false } }]))).toEqual({
      contents: "read",
    });
    expect(await tokenPermissions(TOKEN, reply([{ permissions: { pull: true, push: true } }]))).toEqual({
      contents: "write",
    });
    expect(await tokenPermissions(TOKEN, reply([]))).toBeNull();
    expect(await tokenPermissions(TOKEN, reply([{}]))).toBeNull();
  });
});
