// Pins what the fixer tool wrappers add around the guarded logic: sandbox adaptation, output
// hygiene, and the checkout step's lease handling. The guard, cap and lease rules themselves are
// pinned in fixer-tools.test.ts and fixer-network.test.ts.
import { afterEach, describe, expect, it, vi } from "vitest";
import { openPolicy } from "../agent/lib/fixer-network";
import { FIXER_FILE_TOKEN_SHAPE_ERROR, FIXER_TOKEN_SHAPE_ERROR, sanitiseOutput, toSandboxLike } from "../agent/subagents/test-fixer/sandbox/sandbox";
import { handleDiff } from "../agent/subagents/test-fixer/tools/diff";
import { prepareCheckout } from "../agent/subagents/test-fixer/tools/prepare_checkout";
import { handleReadFile } from "../agent/subagents/test-fixer/tools/read_file";
import { handleRunSpec } from "../agent/subagents/test-fixer/tools/run_spec";
import { handleWriteFile } from "../agent/subagents/test-fixer/tools/write_file";

const TOKEN = "ghs_0123456789abcdefghijklmnopqrstuvwxyz";
const REPO_URL = "https://github.com/acme/app";
const SHA = "0123456789abcdef0123456789abcdef01234567";

type Session = Parameters<typeof toSandboxLike>[0];

// A fake eve session. `files` backs read/write; `run` answers every command with exit code 0.
function fakeSession(opts: { files?: Record<string, string>; stdout?: string; exitCode?: number } = {}) {
  const files = opts.files ?? {};
  const commands: string[] = [];
  const session = {
    commands,
    files,
    async readTextFile({ path }: { path: string }) {
      return path in files ? files[path] : null;
    },
    async writeTextFile({ path, content }: { path: string; content: string }) {
      files[path] = content;
    },
    async run({ command }: { command: string }) {
      commands.push(command);
      return { exitCode: opts.exitCode ?? 0, stdout: opts.stdout ?? "", stderr: "" };
    },
  };
  return session as typeof session & Session;
}

function ctxFor(session: unknown) {
  return { getSandbox: async () => session } as unknown as Parameters<typeof handleReadFile>[1];
}

describe("sanitiseOutput", () => {
  it("redacts token shapes and neutralises mentions and comment delimiters", () => {
    const out = sanitiseOutput(`${TOKEN} <!-- hi --> @octocat`);
    expect(out).not.toContain(TOKEN);
    expect(out).not.toContain("<!--");
    expect(out).not.toContain("-->");
    expect(out).not.toContain("@octocat");
  });
});

describe("toSandboxLike", () => {
  it("turns a missing file into a thrown error so the pure logic returns ok:false", async () => {
    const like = toSandboxLike(fakeSession());
    await expect(like.readTextFile({ path: "/work/repo/missing.ts" })).rejects.toThrow(/not found/);
  });
});

describe("read_file / write_file", () => {
  it("returns a normal file unchanged", async () => {
    const session = fakeSession({ files: { "/work/repo/a.ts": 'const t = "plain";\n' } });
    const result = await handleReadFile({ path: "a.ts" }, ctxFor(session));
    expect(result).toEqual({ ok: true, content: 'const t = "plain";\n' });
  });

  it("refuses a file holding a token-shaped literal instead of returning it redacted", async () => {
    const session = fakeSession({ files: { "/work/repo/a.ts": `const t = "${TOKEN}";` } });
    const result = await handleReadFile({ path: "a.ts" }, ctxFor(session));
    expect(result).toEqual({ ok: false, error: FIXER_FILE_TOKEN_SHAPE_ERROR });
    expect(JSON.stringify(result)).not.toContain("[redacted]");
    expect(JSON.stringify(result)).not.toContain(TOKEN);
  });

  it("returns ok:false for a missing file and for a path outside the repo", async () => {
    const session = fakeSession();
    expect(await handleReadFile({ path: "nope.ts" }, ctxFor(session))).toMatchObject({ ok: false });
    expect(await handleReadFile({ path: "../etc/passwd" }, ctxFor(session))).toEqual({
      ok: false,
      error: "path is outside the repo",
    });
  });

  it("writes through the guard and reports the absolute path", async () => {
    const session = fakeSession();
    const result = await handleWriteFile({ path: "examples/demo-app/tests/a.spec.ts", content: "x" }, ctxFor(session));
    expect(result).toEqual({ ok: true, path: "/work/repo/examples/demo-app/tests/a.spec.ts" });
    expect(session.files["/work/repo/examples/demo-app/tests/a.spec.ts"]).toBe("x");
  });

  it("confines writes to the configured app's tests directory", async () => {
    const session = fakeSession();
    for (const path of ["examples/demo-app/node_modules/@playwright/test/cli.js", "examples/demo-app/.env", "tests/a.spec.ts"]) {
      const result = await handleWriteFile({ path, content: "x" }, ctxFor(session));
      expect(result.ok, path).toBe(false);
    }
    expect(session.files).toEqual({});
  });

  it("returns ok:false instead of throwing when the sandbox cannot be opened", async () => {
    const broken = { getSandbox: async () => { throw new Error("no sandbox"); } };
    const result = await handleWriteFile({ path: "a.ts", content: "x" }, broken as never);
    expect(result).toEqual({ ok: false, error: "no sandbox" });
  });
});

describe("diff", () => {
  it("returns the diff byte for byte, so it still matches the signed proof", async () => {
    const diff = "diff --git a/x b/x\n@@ -1 +1 @@\n-a\n+@b\n";
    const result = await handleDiff({}, ctxFor(fakeSession({ stdout: diff })));
    expect(result).toEqual({ ok: true, diff });
  });

  it("refuses a diff that carries a token-shaped string instead of altering it", async () => {
    const result = await handleDiff({}, ctxFor(fakeSession({ stdout: `+const t = "${TOKEN}";\n` })));
    expect(result).toEqual({ ok: false, error: FIXER_TOKEN_SHAPE_ERROR });
  });
});

describe("run_spec", () => {
  const dir = "/work/repo/examples/demo-app";
  const counter = (used = 0) => {
    let n = used;
    return { get: () => n, set: (v: number) => void (n = v) };
  };

  it("takes one run from the shared counter and neutralises the runner output", async () => {
    const session = fakeSession({ stdout: `1 passed <!-- x --> @octocat ${TOKEN}` });
    const state = counter();
    const result = await handleRunSpec({ path: "tests/a.spec.ts" }, ctxFor(session), state);
    expect(state.get()).toBe(1);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.passed).toBe(true);
    expect(result.output).not.toContain(TOKEN);
    expect(result.output).not.toContain("<!--");
    expect(result.output).not.toContain("@octocat");
    expect(session.commands[0]).toContain(`cd ${dir} && npx --no-install playwright test -- tests/a.spec.ts`);
  });

  it("refuses once the counter is at the configured cap", async () => {
    const session = fakeSession();
    const result = await handleRunSpec({ path: "tests/a.spec.ts" }, ctxFor(session), counter(3));
    expect(result).toEqual({ ok: false, error: "spec run limit reached" });
    expect(session.commands).toEqual([]);
  });
});

describe("prepare_checkout step", () => {
  afterEach(() => vi.unstubAllGlobals());

  // A Vercel-shaped session: has a name and setNetworkPolicy.
  function leaseSession(failOn?: (policy: unknown, call: number) => boolean) {
    const policies: { policy: unknown; options: unknown }[] = [];
    const session = Object.assign(fakeSession(), {
      name: "sbx",
      async setNetworkPolicy(policy: unknown, options: unknown) {
        policies.push({ policy, options });
        if (failOn?.(policy, policies.length)) throw new Error(`policy refused for ${TOKEN}`);
      },
    });
    return { session, policies };
  }

  function stepCtx(session: unknown) {
    return {
      getSandbox: async () => session,
      getToken: async () => ({ token: TOKEN }),
    } as unknown as Parameters<typeof prepareCheckout>[0];
  }

  function stubGitHub(isPrivate: boolean, perms = { pull: true, push: false }) {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        if (url.endsWith("/installation/repositories")) {
          return new Response(JSON.stringify({ repositories: [{ permissions: perms }] }), { status: 200 });
        }
        return new Response(JSON.stringify({ private: isPrivate }), { status: isPrivate ? 404 : 200 });
      }),
    );
  }

  it("clones a public repo without a lease and returns only { ok: true }", async () => {
    stubGitHub(false);
    const { session, policies } = leaseSession();
    const result = await prepareCheckout(stepCtx(session), { repoUrl: REPO_URL, sha: SHA });
    expect(result).toEqual({ ok: true });
    expect(policies).toEqual([]);
    expect(session.commands[0]).toBe(`git clone ${REPO_URL} /work/repo`);
  });

  it("leases a private repo, then withdraws the lease; the token never appears in the output", async () => {
    stubGitHub(true);
    const { session, policies } = leaseSession();
    const result = await prepareCheckout(stepCtx(session), { repoUrl: REPO_URL, sha: SHA });
    expect(result).toEqual({ ok: true });
    expect(policies).toHaveLength(2);
    expect(policies.map((p) => p.options)).toEqual([{ persist: false }, { persist: false }]);
    expect(policies[1].policy).toEqual(openPolicy());
    expect(JSON.stringify(result)).not.toContain(TOKEN);
  });

  it("resets to the open policy when applying the lease throws, and redacts the error", async () => {
    stubGitHub(true);
    const { session, policies } = leaseSession((_policy, call) => call === 1);
    const result = await prepareCheckout(stepCtx(session), { repoUrl: REPO_URL, sha: SHA });
    expect(result.ok).toBe(false);
    expect(JSON.stringify(result)).not.toContain(TOKEN);
    expect(policies).toHaveLength(2);
    expect(policies[1]).toEqual({ policy: openPolicy(), options: { persist: false } });
    expect(session.commands).toEqual([]);
  });

  it("refuses a private repo on a sandbox that cannot enforce a network policy", async () => {
    stubGitHub(true);
    const result = await prepareCheckout(stepCtx(fakeSession()), { repoUrl: REPO_URL, sha: SHA });
    expect(result).toEqual({ ok: false, error: "private repositories need the Vercel sandbox" });
  });

  it("returns ok:false instead of throwing when the sandbox cannot be opened", async () => {
    const ctx = { getSandbox: async () => { throw new Error("no sandbox"); }, getToken: async () => TOKEN };
    const result = await prepareCheckout(ctx as never, { repoUrl: REPO_URL, sha: SHA });
    expect(result).toEqual({ ok: false, error: "no sandbox" });
  });

  it("redacts a token-shaped string in an unexpected error", async () => {
    const ctx = { getSandbox: async () => { throw new Error(`boom ${TOKEN}`); }, getToken: async () => TOKEN };
    const result = await prepareCheckout(ctx as never, { repoUrl: REPO_URL, sha: SHA });
    expect(result).toEqual({ ok: false, error: "boom [redacted]" });
  });
});
