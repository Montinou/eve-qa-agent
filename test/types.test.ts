import { describe, expect, it } from "vitest";
import {
  CatalogEntrySchema,
  ErrorEventSchema,
  FixerInputSchema,
  GuardCommandInputSchema,
  InvestigationSchema,
  WatcherVerdictsSchema,
} from "../agent/lib/types";

describe("shared contract schemas", () => {
  it("CatalogEntrySchema accepts {spec, area, tags, covers} and rejects the T1 shape", () => {
    const entry = { spec: "login.spec.ts", area: "auth", tags: ["smoke"], covers: ["/login"] };
    expect(CatalogEntrySchema.parse(entry)).toEqual(entry);
    expect(() =>
      CatalogEntrySchema.parse({
        spec: "login.spec.ts",
        title: "Login",
        tags: [],
        files: ["src/login.ts"],
        summary: "logs in",
      }),
    ).toThrow();
  });

  it("ErrorEventSchema accepts status and clientReported", () => {
    const event = {
      id: "e1",
      at: "2026-12-11T10:00:00.000Z",
      message: "boom",
      status: 500,
      clientReported: true,
    };
    expect(ErrorEventSchema.parse(event)).toEqual(event);
  });

  it("WatcherVerdictsSchema rejects a class outside the enum", () => {
    const valid = {
      verdicts: [{ fingerprint: "f1", class: "user_facing", evidence: "x" }],
    };
    expect(WatcherVerdictsSchema.parse(valid)).toEqual(valid);
    expect(() =>
      WatcherVerdictsSchema.parse({
        verdicts: [{ fingerprint: "f1", class: "bogus", evidence: "x" }],
      }),
    ).toThrow();
  });

  it("InvestigationSchema rejects confidence 1.5", () => {
    const valid = { hypothesis: "h", evidence: ["e"], confidence: 0.5 };
    expect(InvestigationSchema.parse(valid)).toEqual(valid);
    expect(() =>
      InvestigationSchema.parse({ hypothesis: "h", evidence: [], confidence: 1.5 }),
    ).toThrow();
  });

  it("FixerInputSchema has no key matching /token|secret|key|auth/i", () => {
    const keys = Object.keys(FixerInputSchema.shape);
    expect(keys.length).toBeGreaterThan(0);
    for (const key of keys) {
      expect(key).not.toMatch(/token|secret|key|auth/i);
    }
  });

  it("GuardCommandInputSchema rejects command delete", () => {
    const valid = { command: "status" };
    expect(GuardCommandInputSchema.parse(valid)).toEqual(valid);
    expect(() => GuardCommandInputSchema.parse({ command: "delete" })).toThrow();
  });
});
