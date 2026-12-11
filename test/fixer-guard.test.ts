import { describe, expect, it } from "vitest";
import { resolveInRepo } from "../agent/lib/fixer-guard";

describe("resolveInRepo", () => {
  it("accepts a relative path inside the repo", () => {
    expect(resolveInRepo("tests/a.spec.ts")).toBe("/work/repo/tests/a.spec.ts");
  });

  it("rejects ../ escapes, absolute paths outside, /work/repository, NUL and empty", () => {
    expect(resolveInRepo("../etc/passwd")).toBeNull();
    expect(resolveInRepo("tests/../../etc/passwd")).toBeNull();
    expect(resolveInRepo("/etc/passwd")).toBeNull();
    expect(resolveInRepo("/work/repository/a.ts")).toBeNull();
    expect(resolveInRepo("tests/a\u0000.ts")).toBeNull();
    expect(resolveInRepo("")).toBeNull();
  });

  it("accepts /work/repo itself and nested files", () => {
    expect(resolveInRepo("/work/repo")).toBe("/work/repo");
    expect(resolveInRepo("/work/repo/examples/demo-app/tests/a.spec.ts")).toBe(
      "/work/repo/examples/demo-app/tests/a.spec.ts",
    );
  });

  it("normalizes dot segments before checking", () => {
    expect(resolveInRepo("./a/../b/./c.ts")).toBe("/work/repo/b/c.ts");
    expect(resolveInRepo("a/../../repo/x.ts")).toBe("/work/repo/x.ts");
    expect(resolveInRepo("/work/repo/a/../../../etc")).toBeNull();
    expect(resolveInRepo("tests/../../repo-evil/x.ts")).toBeNull();
  });
});
