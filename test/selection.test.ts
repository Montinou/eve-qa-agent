import { describe, expect, it } from "vitest";
import { applyGuardRails, matchFiles, REPO_IGNORE } from "../agent/lib/selection";
import type { Catalog, SelectionProposal } from "../agent/lib/types";

const catalog: Catalog = {
  version: 1,
  specsHash: "hash-a",
  ignore: ["fixtures/**"],
  entries: [
    { spec: "checkout.spec.ts", area: "checkout", tags: ["smoke"], covers: ["src/checkout/**"] },
    { spec: "login.spec.ts", area: "auth", tags: [], covers: ["src/auth/login.ts"] },
  ],
};

const proposal = (over: Partial<SelectionProposal> = {}): SelectionProposal => ({
  specs: ["login.spec.ts"],
  reasons: ["session shared with login"],
  confidence: 0.9,
  ...over,
});

describe("matchFiles", () => {
  it("maps src/checkout/pay.ts to the checkout specs", () => {
    const result = matchFiles(catalog, ["src/checkout/pay.ts"]);
    expect(result.mapped).toEqual({ "src/checkout/pay.ts": ["checkout.spec.ts"] });
    expect(result.uncovered).toEqual([]);
    expect(result.ignored).toEqual([]);
  });

  it("glob with ** matches nested paths and not a sibling folder prefix", () => {
    const result = matchFiles(catalog, ["src/checkout/a/b/c.ts", "src/checkout-old/x.ts"]);
    expect(result.mapped).toEqual({ "src/checkout/a/b/c.ts": ["checkout.spec.ts"] });
    expect(result.uncovered).toEqual(["src/checkout-old/x.ts"]);
  });

  it("with appRoot examples/demo-app, examples/demo-app/src/checkout/x.mjs matches the checkout specs", () => {
    const result = matchFiles(catalog, ["examples/demo-app/src/checkout/x.mjs"], "examples/demo-app");
    expect(result.mapped).toEqual({ "examples/demo-app/src/checkout/x.mjs": ["checkout.spec.ts"] });
  });

  it("catalog ignore globs are app-relative", () => {
    const inside = matchFiles(catalog, ["examples/demo-app/fixtures/x.json"], "examples/demo-app");
    expect(inside.ignored).toEqual(["examples/demo-app/fixtures/x.json"]);
    expect(inside.uncovered).toEqual([]);
    const outside = matchFiles(catalog, ["fixtures/x.json"], "examples/demo-app");
    expect(outside.uncovered).toEqual(["fixtures/x.json"]);
    expect(outside.ignored).toEqual([]);
  });

  it("appRoot ./examples/demo-app/ normalizes to the same result", () => {
    const files = ["examples/demo-app/src/checkout/x.mjs", "examples/demo-app/README.md"];
    expect(matchFiles(catalog, files, "./examples/demo-app/")).toEqual(
      matchFiles(catalog, files, "examples/demo-app"),
    );
  });

  it("REPO_IGNORE is docs/** and **/*.md", () => {
    expect(REPO_IGNORE).toEqual(["docs/**", "**/*.md"]);
  });
});

describe("applyGuardRails", () => {
  it("ignored files only gives none", () => {
    const selection = applyGuardRails(catalog, ["docs/a.md", "README.md"]);
    expect(selection.mode).toBe("none");
    expect(selection.specs).toEqual([]);
  });

  it("empty file list gives none", () => {
    const selection = applyGuardRails(catalog, []);
    expect(selection.mode).toBe("none");
    expect(selection.specs).toEqual([]);
  });

  it("a docs-only change (docs/a.md, README.md, examples/demo-app/README.md) gives none", () => {
    const selection = applyGuardRails(catalog, [
      "docs/a.md",
      "README.md",
      "examples/demo-app/README.md",
    ]);
    expect(selection.mode).toBe("none");
  });

  it("uncovered file without proposal gives all", () => {
    const selection = applyGuardRails(catalog, ["src/payments/card.ts"]);
    expect(selection.mode).toBe("all");
    expect(selection.reasons).toEqual(["fallback: no proposal"]);
  });

  it("proposal below 0.7 gives all", () => {
    const selection = applyGuardRails(catalog, ["src/payments/card.ts"], proposal({ confidence: 0.4 }));
    expect(selection.mode).toBe("all");
    expect(selection.reasons).toEqual(["fallback: confidence 0.4 below 0.7"]);
  });

  it("opts.minConfidence raises the bar", () => {
    const files = ["src/payments/card.ts"];
    expect(applyGuardRails(catalog, files, proposal({ confidence: 0.8 })).mode).toBe("subset");
    const raised = applyGuardRails(catalog, files, proposal({ confidence: 0.8 }), {
      minConfidence: 0.9,
    });
    expect(raised.mode).toBe("all");
    expect(raised.reasons).toEqual(["fallback: confidence 0.8 below 0.9"]);
  });

  it("proposal naming an unknown spec gives all", () => {
    const selection = applyGuardRails(
      catalog,
      ["src/payments/card.ts"],
      proposal({ specs: ["payments.spec.ts"] }),
    );
    expect(selection.mode).toBe("all");
    expect(selection.reasons).toEqual(["fallback: unknown spec"]);
  });

  it("stale specsHash gives all even when every file maps", () => {
    const selection = applyGuardRails(catalog, ["src/checkout/pay.ts"], undefined, {
      currentSpecsHash: "hash-b",
    });
    expect(selection.mode).toBe("all");
    expect(selection.reasons).toEqual(["fallback: stale catalog"]);
  });

  it("valid proposal for an uncovered file gives subset with mapped plus proposed specs", () => {
    const selection = applyGuardRails(
      catalog,
      ["src/checkout/pay.ts", "src/payments/card.ts"],
      proposal({ specs: ["login.spec.ts"], confidence: 0.9 }),
    );
    expect(selection.mode).toBe("subset");
    expect(selection.specs).toEqual(["checkout.spec.ts", "login.spec.ts"]);
    expect(selection.confidence).toBe(0.9);
  });

  it("no uncovered file gives subset with the mapped specs and confidence 1", () => {
    const selection = applyGuardRails(catalog, ["src/checkout/pay.ts", "docs/a.md"]);
    expect(selection.mode).toBe("subset");
    expect(selection.specs).toEqual(["checkout.spec.ts"]);
    expect(selection.confidence).toBe(1);
  });

  it("all lists every catalog spec", () => {
    const selection = applyGuardRails(catalog, ["src/payments/card.ts"]);
    expect(selection.specs).toEqual(["checkout.spec.ts", "login.spec.ts"]);
  });

  it("a file outside appRoot that REPO_IGNORE does not match is uncovered and gives all", () => {
    const selection = applyGuardRails(catalog, ["src/checkout/pay.ts"], undefined, {
      appRoot: "examples/demo-app",
    });
    expect(selection.mode).toBe("all");
    expect(selection.reasons).toEqual(["fallback: no proposal"]);
  });

  it("every all result has a reason starting with fallback: and the low-confidence case names both numbers", () => {
    const allCases: Array<ReturnType<typeof applyGuardRails>> = [
      applyGuardRails(catalog, ["src/payments/card.ts"]),
      applyGuardRails(catalog, ["src/payments/card.ts"], proposal({ confidence: 0.4 })),
      applyGuardRails(catalog, ["src/payments/card.ts"], proposal({ specs: ["x.spec.ts"] })),
      applyGuardRails(catalog, ["src/checkout/pay.ts"], undefined, { currentSpecsHash: "hash-b" }),
    ];
    for (const selection of allCases) {
      expect(selection.mode).toBe("all");
      expect(selection.reasons).toHaveLength(1);
      expect(selection.reasons[0].startsWith("fallback: ")).toBe(true);
    }
    expect(allCases[1].reasons[0]).toContain("0.4");
    expect(allCases[1].reasons[0]).toContain("0.7");
  });
});
