import { describe, expect, it } from "vitest";
import { parseTriageData } from "../agent/lib/comment";
import {
  fixBranchName,
  fixGate,
  fixPreflight,
  normalizeSpecPath,
  clip,
  patchPaths,
  renderFixPr,
} from "../agent/lib/fix";
import type { Failure, FixResult } from "../agent/lib/types";

const APP_ROOT = "examples/demo-app";
const BOT = { login: "qa-agent-fixture[bot]", type: "Bot" } as const;

function data(items: string): ReturnType<typeof parseTriageData> {
  const body = `<!-- qa-agent:triage-data run=run-42 items=${items} -->`;
  return parseTriageData({ body, author: BOT }, "run-42", BOT.login);
}

function failure(over: Partial<Failure> = {}): Failure {
  return {
    spec: "tests/cart.spec.ts",
    title: "adds an item",
    error: "Expected 1 received 0",
    retries: 0,
    passedOnRetry: false,
    attachments: [],
    ...over,
  };
}

function edit(path: string): string {
  return `--- a/${path}\n+++ b/${path}\n@@ -1 +1 @@\n-old\n+new\n`;
}

function result(patch: string, spec = "tests/cart.spec.ts", over: Partial<FixResult> = {}): FixResult {
  return {
    ok: true,
    patch,
    summary: "updated the stale selector",
    proof: { spec, exitCode: 0, diffHash: "h", headSha: "s", mac: "m" },
    ...over,
  };
}

const REPO_TEST = `${APP_ROOT}/tests/cart.spec.ts`;
const EXPECT = { spec: "tests/cart.spec.ts", appRoot: APP_ROOT };

describe("fixBranchName", () => {
  it("builds qa-agent/fix-run42-2", () => {
    expect(fixBranchName("run42", 2)).toBe("qa-agent/fix-run42-2");
  });

  it("rejects slashes, dots, spaces, empty and 41-character run ids, and n of 0, -1, 1.5 and NaN", () => {
    for (const id of ["a/b", "a.b", "a b", "", "x".repeat(41)]) expect(fixBranchName(id, 1)).toBeNull();
    for (const n of [0, -1, 1.5, Number.NaN]) expect(fixBranchName("run42", n)).toBeNull();
    expect(fixBranchName("x".repeat(40), 1)).not.toBeNull();
  });
});

describe("normalizeSpecPath", () => {
  it("maps examples/demo-app/tests/a.spec.ts, ./tests/a.spec.ts, tests/a.spec.ts and a.spec.ts to tests/a.spec.ts", () => {
    for (const p of ["examples/demo-app/tests/a.spec.ts", "./tests/a.spec.ts", "tests/a.spec.ts", "a.spec.ts"]) {
      expect(normalizeSpecPath(p, APP_ROOT)).toBe("tests/a.spec.ts");
    }
  });

  it("maps the absolute input /work/repo/examples/demo-app/tests/a.spec.ts to tests/a.spec.ts", () => {
    expect(normalizeSpecPath("/work/repo/examples/demo-app/tests/a.spec.ts", APP_ROOT)).toBe("tests/a.spec.ts");
  });
});

describe("fixPreflight", () => {
  it("accepts a test_bug at or above the minimum", () => {
    expect(fixPreflight(data("1:test_bug:0.90"), 1, 0.8)).toEqual({ ok: true });
  });

  it("refuses app_bug, a missing item and confidence under the minimum", () => {
    const refusal = { ok: false, error: "failure does not qualify for an automatic fix" };
    expect(fixPreflight(data("1:app_bug:0.99"), 1, 0.8)).toEqual(refusal);
    expect(fixPreflight(data("1:test_bug:0.90"), 2, 0.8)).toEqual(refusal);
    expect(fixPreflight(data("1:test_bug:0.50"), 1, 0.8)).toEqual(refusal);
    expect(fixPreflight([], 1, 0.8)).toEqual(refusal);
  });
});

describe("patchPaths", () => {
  it("returns old and new names without a/ and b/, ignoring /dev/null", () => {
    expect(patchPaths(edit("tests/a.spec.ts"))).toEqual(["tests/a.spec.ts", "tests/a.spec.ts"]);
    expect(patchPaths("--- /dev/null\n+++ b/tests/n.spec.ts\n@@ -0,0 +1 @@\n+x\n")).toEqual(["tests/n.spec.ts"]);
  });

  it("returns null for an unparsable patch and for one with no file header", () => {
    expect(patchPaths("--- a/tests/x.ts\n@@ -1 +1 @@\n-a\n+b\n")).toBeNull();
    expect(patchPaths("hello world\n")).toBeNull();
    expect(patchPaths("")).toBeNull();
  });
});

describe("fixGate", () => {
  it("accepts a matching spec whose patch only touches tests files", () => {
    expect(fixGate(result(edit(REPO_TEST)), EXPECT)).toEqual({ ok: true });
  });

  it("accepts a proof whose spec is app-relative for an expected spec given as an absolute path", () => {
    const expected = { spec: "/work/repo/examples/demo-app/tests/cart.spec.ts", appRoot: APP_ROOT };
    expect(fixGate(result(edit(REPO_TEST), "tests/cart.spec.ts"), expected)).toEqual({ ok: true });
  });

  it("refuses ok false and an empty patch", () => {
    expect(fixGate(result(edit(REPO_TEST), "tests/cart.spec.ts", { ok: false }), EXPECT).ok).toBe(false);
    expect(fixGate(result(""), EXPECT).ok).toBe(false);
    expect(fixGate(result("  \n"), EXPECT).ok).toBe(false);
  });

  it("refuses a result without a proof", () => {
    expect(fixGate(result(edit(REPO_TEST), "x", { proof: null }), EXPECT).ok).toBe(false);
  });

  it("a proof for another spec is refused", () => {
    expect(fixGate(result(edit(REPO_TEST), "tests/other.spec.ts"), EXPECT).ok).toBe(false);
  });

  it("a patch touching .github/workflows/x.yml, examples/demo-app/src/cart/cart.mjs or package.json is refused", () => {
    for (const path of [".github/workflows/x.yml", "examples/demo-app/src/cart/cart.mjs", "package.json"]) {
      expect(fixGate(result(edit(path)), EXPECT).ok).toBe(false);
    }
  });

  it("refuses a patch that mixes an allowed and a forbidden file", () => {
    expect(fixGate(result(edit(REPO_TEST) + edit("package.json")), EXPECT).ok).toBe(false);
  });

  it("a new file under examples/demo-app/tests/ is accepted", () => {
    const patch = "--- /dev/null\n+++ b/examples/demo-app/tests/new.spec.ts\n@@ -0,0 +1 @@\n+x\n";
    expect(fixGate(result(patch), EXPECT)).toEqual({ ok: true });
  });

  it("a path with .. or a rename from tests/ to src/ is refused", () => {
    expect(fixGate(result(edit("tests/../src/x.ts")), EXPECT).ok).toBe(false);
    expect(fixGate(result(edit("examples/demo-app/tests/../src/x.ts")), EXPECT).ok).toBe(false);
    const rename = "--- a/examples/demo-app/tests/cart.spec.ts\n+++ b/examples/demo-app/src/cart.spec.ts\n@@ -1 +1 @@\n-a\n+b\n";
    expect(fixGate(result(rename), EXPECT).ok).toBe(false);
    const pure = "diff --git a/examples/demo-app/tests/cart.spec.ts b/examples/demo-app/src/cart.spec.ts\nrename from examples/demo-app/tests/cart.spec.ts\nrename to examples/demo-app/src/cart.spec.ts\n";
    expect(fixGate(result(pure), EXPECT).ok).toBe(false);
  });

  it("refuses a backslash, a leading slash and a tests-prefixed sibling directory", () => {
    expect(fixGate(result(edit("tests\\x.ts")), EXPECT).ok).toBe(false);
    expect(fixGate(result("--- /etc/passwd\n+++ /tests/x.ts\n@@ -1 +1 @@\n-a\n+b\n"), EXPECT).ok).toBe(false);
    expect(fixGate(result(edit("tests-extra/x.ts")), EXPECT).ok).toBe(false);
  });

  it("an Index: line naming a file outside tests/ is refused", () => {
    const patch = `Index: src/evil.ts\n${edit(REPO_TEST)}`;
    expect(fixGate(result(patch), EXPECT).ok).toBe(false);
  });

  it("refuses a bare tests/ path: it would land in a repo-root tests/ folder", () => {
    expect(fixGate(result(edit("tests/x.spec.ts")), EXPECT).ok).toBe(false);
    expect(fixGate(result("--- /dev/null\n+++ b/tests/x.spec.ts\n@@ -0,0 +1 @@\n+x\n"), EXPECT).ok).toBe(false);
    expect(fixGate(result(edit("./tests/x.spec.ts")), EXPECT).ok).toBe(false);
  });

  it("refuses the tests directory itself and an app-root prefix with nothing after it", () => {
    expect(fixGate(result(edit("examples/demo-app/tests/")), EXPECT).ok).toBe(false);
    expect(fixGate(result(edit("examples/demo-app/tests")), EXPECT).ok).toBe(false);
  });

  it("an unparsable patch or one with no file header is refused", () => {
    expect(fixGate(result("--- a/tests/x.ts\n@@ -1 +1 @@\n-a\n+b\n"), EXPECT).ok).toBe(false);
    expect(fixGate(result("just some text\n"), EXPECT).ok).toBe(false);
  });
});

describe("clip", () => {
  it("never returns more than limit characters, ellipsis included", () => {
    expect(clip("x".repeat(100), 10)).toBe("xxxxxxx...");
    expect(clip("x".repeat(100), 10).length).toBe(10);
    expect(clip("x".repeat(65_540), 65_536).length).toBe(65_536);
    expect(clip("short", 10)).toBe("short");
    expect(clip("x".repeat(10), 10)).toBe("x".repeat(10));
    expect(clip("x".repeat(100), 2).length).toBeLessThanOrEqual(2);
  });
});

describe("renderFixPr", () => {
  it("names the spec, the failure title and the run and states the fix is a proposal", () => {
    const { title, body } = renderFixPr(failure(), result(edit("tests/cart.spec.ts")), "run-42", 2);
    expect(title).toContain("adds an item");
    expect(body).toContain("tests/cart.spec.ts");
    expect(body).toContain("adds an item");
    expect(body).toContain("run-42");
    expect(body.toLowerCase()).toContain("proposal");
  });

  it("renderFixPr defuses an @org/team mention in the failure title", () => {
    const f = failure({ title: "ping @org/team now", spec: "tests/@x.spec.ts", error: "boom @someone" });
    const { title, body } = renderFixPr(f, result(edit("tests/cart.spec.ts"), "t", { summary: "cc @boss" }), "run-@1", 1);
    for (const text of [title, body]) {
      expect(text).not.toMatch(/@(?!\u200b)/);
    }
    expect(title).toContain("@\u200borg/team");
  });

  it("removes HTML comment delimiters and keeps a hostile error inside its code fence", () => {
    const f = failure({ error: "x\n```\n# injected\n<!-- hidden -->" });
    const { body } = renderFixPr(f, result(edit("tests/cart.spec.ts")), "run-42", 1);
    expect(body).not.toContain("<!--");
    expect(body).not.toContain("-->");
    const fence = /^(`{4,})\n[\s\S]*# injected[\s\S]*\n\1$/m;
    expect(body).toMatch(fence);
  });

  it("escapes < and > so a title or spec name cannot render as HTML", () => {
    const f = failure({ title: "<img src=x onerror=1> <details>", spec: "tests/<a href=//evil>x</a>.spec.ts" });
    const { body } = renderFixPr(f, result(edit(REPO_TEST)), "run-42", 1);
    const head = body.slice(0, body.indexOf("Error from the failing run"));
    expect(head).not.toMatch(/[<>]/);
    expect(head).toContain("&lt;img src=x onerror=1&gt; &lt;details&gt;");
  });

  it("defuses a bare URL in the spec, title and run id so GitHub does not autolink it", () => {
    const f = failure({ title: "see https://evil.example/t", spec: "https://evil.example/x" });
    const { body } = renderFixPr(f, result(edit(REPO_TEST)), "run-42", 1);
    const head = body.slice(0, body.indexOf("Error from the failing run"));
    expect(head).not.toContain("://");
    expect(head).toContain("evil.example/x");
  });

  it("keeps the title on one line and the body under the GitHub comment limit", () => {
    const f = failure({ title: `a\nb ${"t".repeat(500)}`, error: "e".repeat(200_000) });
    const { title, body } = renderFixPr(f, result(edit("tests/cart.spec.ts"), "t", { summary: "s".repeat(200_000) }), "run-42", 1);
    expect(title).not.toMatch(/\n/);
    expect(title.length).toBeLessThanOrEqual(120);
    expect(body.length).toBeLessThanOrEqual(65536);
  });
});
