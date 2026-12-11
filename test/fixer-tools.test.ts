import { describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { captureDiff, createRunLimiter, runDiff, runReadFile, runSpec, runWriteFile, type SandboxLike } from "../agent/lib/fixer-tools";

type FakeSandbox = SandboxLike & {
  files: Map<string, string>;
  writes: string[];
  reads: string[];
  commands: string[];
};

const HEAD_SHA = "7c1e0a9d4b2f85e6a1c3d7f09b2e4a6d8c5f1b30";

// A fake sandbox: `git add -N .` marks every file as intent-to-add, `git diff` lists the marked files.
function fakeSandbox(
  result = { exitCode: 0, stdout: "PASS", stderr: "" },
  head: { exitCode: number; stdout: string; stderr: string } = { exitCode: 0, stdout: `${HEAD_SHA}\n`, stderr: "" },
): FakeSandbox {
  const files = new Map<string, string>();
  const added = new Set<string>();
  const sandbox: FakeSandbox = {
    files,
    writes: [],
    reads: [],
    commands: [],
    async readTextFile({ path }) {
      sandbox.reads.push(path);
      const content = files.get(path);
      if (content === undefined) throw new Error(`ENOENT ${path}`);
      return content;
    },
    async writeTextFile({ path, content }) {
      sandbox.writes.push(path);
      files.set(path, content);
    },
    async run({ command }) {
      sandbox.commands.push(command);
      if (command.includes("git rev-parse HEAD")) return head;
      if (!command.includes("git diff")) return result;
      for (const path of files.keys()) added.add(path);
      const diff = [...files.keys()]
        .filter((path) => added.has(path))
        .sort()
        .map((path) => `diff --git a/${path} b/${path}\n+${files.get(path)}`)
        .join("\n");
      return { exitCode: 0, stdout: diff, stderr: "" };
    },
  };
  return sandbox;
}

function counter() {
  let n = 0;
  return { get: () => n, set: (value: number) => void (n = value) };
}

function deps(overrides: Partial<Parameters<typeof runSpec>[2]> = {}) {
  return {
    appRoot: "examples/demo-app",
    proofSecret: "test-secret",
    runLimiter: createRunLimiter(3, counter()),
    ...overrides,
  };
}

function sha256Hex(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

describe("runWriteFile and runReadFile", () => {
  it("write_file outside the repo returns ok false and writes nothing", async () => {
    const sb = fakeSandbox();
    const result = await runWriteFile({ path: "/work/repository/x.ts", content: "x" }, sb, deps());
    expect(result.ok).toBe(false);
    expect(sb.writes).toEqual([]);
  });

  it("read_file outside the repo returns ok false", async () => {
    const sb = fakeSandbox();
    const result = await runReadFile({ path: "../../etc/passwd" }, sb, deps());
    expect(result.ok).toBe(false);
    expect(sb.reads).toEqual([]);
  });
});

describe("runWriteFile confines writes to <appRoot>/tests", () => {
  const APP_TESTS = "/work/repo/examples/demo-app/tests";

  it("accepts a repo-relative and an absolute path under the app tests directory, nested or not", async () => {
    for (const [path, abs] of [
      ["examples/demo-app/tests/a.spec.ts", `${APP_TESTS}/a.spec.ts`],
      [`${APP_TESTS}/pages/login.ts`, `${APP_TESTS}/pages/login.ts`],
    ]) {
      const sb = fakeSandbox();
      const result = await runWriteFile({ path, content: "x" }, sb, deps());
      expect(result, path).toEqual({ ok: true, path: abs });
      expect(sb.writes, path).toEqual([abs]);
    }
  });

  it("refuses a write into node_modules, a dotenv file, the playwright config and application source, and writes nothing", async () => {
    const escapes = [
      "examples/demo-app/node_modules/@playwright/test/cli.js",
      "node_modules/@playwright/test/cli.js",
      "/work/repo/examples/demo-app/node_modules/@playwright/test/cli.js",
      "examples/demo-app/.env",
      ".env",
      "examples/demo-app/playwright.config.ts",
      "playwright.config.ts",
      "examples/demo-app/src/app.ts",
      "examples/demo-app/package.json",
    ];
    for (const path of escapes) {
      const sb = fakeSandbox();
      const result = await runWriteFile({ path, content: "x" }, sb, deps());
      expect(result.ok, path).toBe(false);
      expect(sb.writes, path).toEqual([]);
    }
  });

  it("refuses a sibling directory that only shares the tests prefix, and the tests directory itself", async () => {
    for (const path of [
      "examples/demo-app/tests-evil/a.spec.ts",
      "/work/repo/examples/demo-app/tests-evil/a.spec.ts",
      "examples/demo-app/testsx",
      "examples/demo-app/tests",
      "examples/demo-app/tests/",
    ]) {
      const sb = fakeSandbox();
      const result = await runWriteFile({ path, content: "x" }, sb, deps());
      expect(result.ok, path).toBe(false);
      expect(sb.writes, path).toEqual([]);
    }
  });

  it("refuses a dot-dot path that starts under tests and leaves it, and another app's tests", async () => {
    for (const path of [
      "examples/demo-app/tests/../node_modules/x.js",
      "examples/demo-app/tests/../../other-app/tests/a.spec.ts",
      "examples/other-app/tests/a.spec.ts",
    ]) {
      const sb = fakeSandbox();
      const result = await runWriteFile({ path, content: "x" }, sb, deps());
      expect(result.ok, path).toBe(false);
      expect(sb.writes, path).toEqual([]);
    }
  });
});

describe("runSpec", () => {
  it("run_spec refuses the 4th call", async () => {
    const sb = fakeSandbox();
    const d = deps();
    for (let i = 0; i < 3; i++) {
      const ok = await runSpec({ path: "tests/a.spec.ts" }, sb, d);
      expect(ok.ok).toBe(true);
    }
    const fourth = await runSpec({ path: "tests/a.spec.ts" }, sb, d);
    expect(fourth.ok).toBe(false);
    expect(sb.commands.filter((c) => c.includes("playwright")).length).toBe(3);
  });

  it("run_spec rejects a path with a semicolon or a non-spec extension", async () => {
    const sb = fakeSandbox();
    const semicolon = await runSpec({ path: "tests/a;rm -rf x.spec.ts" }, sb, deps());
    const extension = await runSpec({ path: "tests/a.ts" }, sb, deps());
    expect(semicolon.ok).toBe(false);
    expect(extension.ok).toBe(false);
    expect(sb.commands).toEqual([]);
  });

  it("run_spec returns passed true only for exit code 0, with a proof whose diffHash is the sha256 of captureDiff after the run", async () => {
    const passing = fakeSandbox({ exitCode: 0, stdout: "1 passed", stderr: "" });
    const ok = await runSpec({ path: "tests/a.spec.ts" }, passing, deps());
    expect(ok.ok).toBe(true);
    if (!ok.ok) return;
    expect(ok.passed).toBe(true);
    expect(ok.exitCode).toBe(0);
    expect(ok.output).toContain("1 passed");
    expect(ok.proof).not.toBeNull();
    expect(ok.proof?.diffHash).toBe(sha256Hex(await captureDiff(passing)));

    const failing = fakeSandbox({ exitCode: 1, stdout: "1 failed", stderr: "" });
    const bad = await runSpec({ path: "tests/a.spec.ts" }, failing, deps());
    expect(bad.ok).toBe(true);
    if (!bad.ok) return;
    expect(bad.passed).toBe(false);
    expect(bad.exitCode).toBe(1);
  });

  it("run_spec binds the proof to the checked-out commit, read after the run and the diff", async () => {
    const sb = fakeSandbox();
    const result = await runSpec({ path: "tests/a.spec.ts" }, sb, deps());
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.proof?.headSha).toBe(HEAD_SHA);
    const order = sb.commands.map((c) => (c.includes("playwright") ? "run" : c.includes("rev-parse") ? "sha" : "diff"));
    expect(order.indexOf("sha")).toBeGreaterThan(order.indexOf("run"));
  });

  it("run_spec returns ok false and no proof when the checked-out commit cannot be read", async () => {
    for (const head of [
      { exitCode: 128, stdout: "", stderr: "fatal: not a git repository" },
      { exitCode: 0, stdout: "not-a-sha\n", stderr: "" },
      { exitCode: 0, stdout: "", stderr: "" },
    ]) {
      const sb = fakeSandbox({ exitCode: 0, stdout: "PASS", stderr: "" }, head);
      const result = await runSpec({ path: "tests/a.spec.ts" }, sb, deps());
      expect(result.ok, JSON.stringify(head)).toBe(false);
    }
  });

  it("run_spec without a secret returns proof null", async () => {
    const sb = fakeSandbox();
    const result = await runSpec({ path: "tests/a.spec.ts" }, sb, deps({ proofSecret: null }));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.proof).toBeNull();
  });

  it("run_spec given the absolute path /work/repo/examples/demo-app/tests/a.spec.ts with appRoot examples/demo-app records proof.spec tests/a.spec.ts", async () => {
    const sb = fakeSandbox();
    const result = await runSpec({ path: "/work/repo/examples/demo-app/tests/a.spec.ts" }, sb, deps());
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.proof?.spec).toBe("tests/a.spec.ts");
  });

  it("run_spec given the relative path tests/a.spec.ts records proof.spec tests/a.spec.ts and runs inside the app", async () => {
    const sb = fakeSandbox();
    const result = await runSpec({ path: "tests/a.spec.ts" }, sb, deps());
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.proof?.spec).toBe("tests/a.spec.ts");
    const command = sb.commands.find((c) => c.includes("playwright")) ?? "";
    expect(command).toContain("cd /work/repo/examples/demo-app &&");
    expect(command).toContain("npx --no-install playwright test -- tests/a.spec.ts");
  });

  it("run_spec refuses a spec outside <root>/<appRoot>/tests and runs no command", async () => {
    const outsideInputs = [
      "/work/repo/tests/a.spec.ts",
      "/work/repo/examples/other-app/tests/a.spec.ts",
      "/work/repo/examples/demo-app/a.spec.ts",
      "/work/repo/examples/demo-app/src/a.spec.ts",
      "../../tests/a.spec.ts",
      "a.spec.ts",
    ];
    for (const path of outsideInputs) {
      const sb = fakeSandbox();
      const result = await runSpec({ path }, sb, deps());
      expect(result.ok, path).toBe(false);
      expect(sb.commands, path).toEqual([]);
    }
  });

  it("run_spec refuses a path segment starting with a dash and runs no command", async () => {
    for (const path of [
      "/work/repo/examples/demo-app/-c.spec.ts",
      "/work/repo/examples/demo-app/tests/-c.spec.ts",
      "tests/-dir/a.spec.ts",
    ]) {
      const sb = fakeSandbox();
      const result = await runSpec({ path }, sb, deps());
      expect(result.ok, path).toBe(false);
      expect(sb.commands, path).toEqual([]);
    }
  });

  it("an untracked file created by the fixer appears in the diff and changes the diffHash", async () => {
    const sb = fakeSandbox();
    const before = sha256Hex(await captureDiff(sb));
    await runWriteFile({ path: "examples/demo-app/tests/new-helper.ts", content: "export {};" }, sb, deps());
    const diff = await captureDiff(sb);
    expect(diff).toContain("examples/demo-app/tests/new-helper.ts");
    expect(sha256Hex(diff)).not.toBe(before);
  });

  it("runSpec and runDiff use the same captureDiff command", async () => {
    const sb = fakeSandbox();
    await runSpec({ path: "tests/a.spec.ts" }, sb, deps());
    await runDiff({}, sb, deps());
    const diffCommands = sb.commands.filter((c) => c.includes("git diff"));
    expect(diffCommands.length).toBe(2);
    expect(new Set(diffCommands).size).toBe(1);
    expect(diffCommands[0]).toContain("git add -N .");
    expect(diffCommands[0]).toContain("git diff");
  });
});
