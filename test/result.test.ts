import { describe, expect, it } from "vitest";
import { guard, toErrorMessage } from "../agent/lib/result";

describe("guard", () => {
  it("guard returns ok with value", async () => {
    const r = await guard(async () => 42);
    expect(r).toEqual({ ok: true, value: 42 });
  });

  it("guard turns a thrown Error into {ok:false,error:message}", async () => {
    const r = await guard(async () => {
      throw new Error("boom");
    });
    expect(r).toEqual({ ok: false, error: "boom" });
  });

  it("guard never includes a stack", async () => {
    const r = await guard(async () => {
      throw new Error("boom");
    });
    expect(JSON.stringify(r)).not.toContain("    at ");
    expect(Object.keys(r).sort()).toEqual(["error", "ok"]);
  });

  it("guard handles synchronous throws and non-Error values", async () => {
    const sync = await guard((() => {
      throw new Error("sync");
    }) as () => Promise<never>);
    expect(sync).toEqual({ ok: false, error: "sync" });
    expect(toErrorMessage("plain")).toBe("plain");
  });
});
