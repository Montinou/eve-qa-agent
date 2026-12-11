import { describe, expect, it } from "vitest";
import { isEvidence } from "../agent/lib/guard-classify";
import { inputHaystacks, investigatorInput, verifyInvestigation } from "../agent/lib/investigate";
import type { GuardCluster, Investigation } from "../agent/lib/types";

const cluster: GuardCluster = {
  fingerprint: "fp1",
  events: [],
  count: 3,
  routes: ["/api/items"],
  messages: ["TypeError: cannot read properties of undefined (reading 'id')"],
  stack: "at handler (items.ts:12:5)",
  status: 500,
  clientReported: false,
  release: "r1",
};

const inv = (evidence: string[]): Investigation => ({
  hypothesis: "missing item",
  evidence,
  confidence: 0.5,
});

describe("investigator input", () => {
  it("builds the input from a cluster", () => {
    expect(investigatorInput(cluster, "r1", [])).toEqual({
      cluster: {
        fingerprint: "fp1",
        count: 3,
        routes: ["/api/items"],
        messages: cluster.messages,
        stack: cluster.stack,
      },
      release: "r1",
      history: [],
    });
  });

  it("keeps a quote taken from a message", () => {
    const input = investigatorInput(cluster, null, []);
    const out = verifyInvestigation(inv(["reading 'id'"]), input);
    expect(out?.evidence).toEqual(["reading 'id'"]);
  });

  it("drops a quote that appears nowhere", () => {
    const input = investigatorInput(cluster, null, []);
    const out = verifyInvestigation(inv(["reading 'id'", "invented text"]), input);
    expect(out?.evidence).toEqual(["reading 'id'"]);
  });

  it("all quotes dropped gives null", () => {
    const input = investigatorInput(cluster, null, []);
    expect(verifyInvestigation(inv(["invented text"]), input)).toBeNull();
  });

  it("history entries count as inputs", () => {
    const input = investigatorInput(cluster, null, ["spec checkout failed twice"]);
    expect(inputHaystacks(input)).toContain("spec checkout failed twice");
    const out = verifyInvestigation(inv(["failed twice"]), input);
    expect(out?.evidence).toEqual(["failed twice"]);
  });

  it("an empty quote is dropped", () => {
    const input = investigatorInput(cluster, null, []);
    expect(verifyInvestigation(inv(["", "items.ts:12"]), input)?.evidence).toEqual([
      "items.ts:12",
    ]);
    expect(verifyInvestigation(inv([""]), input)).toBeNull();
  });

  // A single space is a substring of the messages, so isEvidence alone accepts
  // it; only the trim check in verifyInvestigation drops it.
  it("a whitespace-only quote is dropped", () => {
    const input = investigatorInput(cluster, null, []);
    expect(isEvidence(" ", inputHaystacks(input))).toBe(true);
    expect(verifyInvestigation(inv([" ", "items.ts:12"]), input)?.evidence).toEqual([
      "items.ts:12",
    ]);
    expect(verifyInvestigation(inv([" "]), input)).toBeNull();
  });
});
