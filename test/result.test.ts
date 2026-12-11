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

  it("guard turns an Error whose message holds ghs_... into a redacted error", async () => {
    const token = `ghs_${"m".repeat(36)}`;
    const r = await guard(async () => {
      throw new Error(`install token ${token} rejected`);
    });
    expect(r).toEqual({ ok: false, error: "install token [redacted] rejected" });
    expect(JSON.stringify(r)).not.toContain(token);
  });
});

describe("toErrorMessage", () => {
  it("toErrorMessage redacts a Bearer header", () => {
    const header = "Bearer Z9y8X7w6V5u4T3s2R1q0P";
    const message = toErrorMessage(new Error(`request had ${header}`));
    expect(message).toBe("request had [redacted]");
    expect(message).not.toContain("Z9y8X7w6V5u4T3s2R1q0P");
  });
});
