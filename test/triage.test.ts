import { describe, expect, it } from "vitest";
import type { Failure, TriageModelResult } from "../agent/lib/types";
import { applyTriageRules } from "../agent/lib/triage";

function failure(over: Partial<Failure> = {}): Failure {
  return {
    spec: "checkout.spec.ts",
    title: "pays with a card",
    error: "Expected total 45.00 but received 40.00",
    retries: 0,
    passedOnRetry: false,
    attachments: [],
    ...over,
  };
}

function model(items: TriageModelResult["items"]): TriageModelResult {
  return { items };
}

describe("applyTriageRules", () => {
  it("passed on retry is flaky even if the model says app_bug", () => {
    const [t] = applyTriageRules(
      [failure({ passedOnRetry: true, retries: 1 })],
      model([{ index: 1, verdict: "app_bug", confidence: 0.9, evidence: "received 40.00", explanation: "x" }]),
    );
    expect(t.verdict).toBe("flaky");
    expect(t.confidence).toBe(1);
  });

  it("ECONNREFUSED is environment", () => {
    const [t] = applyTriageRules(
      [failure({ error: "connect ECONNREFUSED 127.0.0.1:4173" })],
      model([{ index: 1, verdict: "app_bug", confidence: 0.8, evidence: "ECONNREFUSED", explanation: "x" }]),
    );
    expect(t.verdict).toBe("environment");
    expect(t.confidence).toBe(1);
  });

  it("DNS errors are environment", () => {
    const dns = [
      "getaddrinfo ENOTFOUND api.example.test",
      "getaddrinfo EAI_AGAIN api.example.test",
      "Error: getaddrinfo failed",
    ];
    const triage = applyTriageRules(
      dns.map((error) => failure({ error })),
      model([]),
    );
    expect(triage.map((t) => t.verdict)).toEqual(["environment", "environment", "environment"]);
    expect(triage.every((t) => t.confidence === 1)).toBe(true);
  });

  it("a substring quote keeps the model verdict", () => {
    const [t] = applyTriageRules(
      [failure()],
      model([{ index: 1, verdict: "test_bug", confidence: 0.85, evidence: "Expected total 45.00", explanation: "x" }]),
    );
    expect(t.verdict).toBe("test_bug");
    expect(t.confidence).toBe(0.85);
    expect(t.evidence).toBe("Expected total 45.00");
  });

  it("a quote not in the output becomes unknown", () => {
    const [t] = applyTriageRules(
      [failure()],
      model([{ index: 1, verdict: "app_bug", confidence: 0.9, evidence: "500 Internal Server Error", explanation: "x" }]),
    );
    expect(t.verdict).toBe("unknown");
    expect(t.confidence).toBe(0);
  });

  it("an empty quote becomes unknown", () => {
    const [t] = applyTriageRules(
      [failure()],
      model([{ index: 1, verdict: "app_bug", confidence: 0.9, evidence: "", explanation: "x" }]),
    );
    expect(t.verdict).toBe("unknown");
    expect(t.confidence).toBe(0);
  });

  it("missing model item becomes unknown", () => {
    const [t] = applyTriageRules([failure()], model([]));
    expect(t.verdict).toBe("unknown");
    expect(t.confidence).toBe(0);
  });

  it("rule verdicts carry confidence 1 and unknown carries 0", () => {
    const triage = applyTriageRules(
      [
        failure({ passedOnRetry: true }),
        failure({ error: "connect ECONNREFUSED" }),
        failure(),
      ],
      model([]),
    );
    expect(triage[0].confidence).toBe(1);
    expect(triage[1].confidence).toBe(1);
    expect(triage[2].verdict).toBe("unknown");
    expect(triage[2].confidence).toBe(0);
  });

  it("indexes are 1-based", () => {
    const triage = applyTriageRules(
      [failure({ title: "first" }), failure({ title: "second" })],
      model([{ index: 2, verdict: "test_bug", confidence: 0.9, evidence: "45.00", explanation: "x" }]),
    );
    expect(triage.map((t) => t.index)).toEqual([1, 2]);
    expect(triage[0].failure.title).toBe("first");
    expect(triage[1].failure.title).toBe("second");
    expect(triage[1].verdict).toBe("test_bug");
  });
});
