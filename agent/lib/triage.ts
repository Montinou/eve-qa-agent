// Verdict rules for failed tests. Rules run in a fixed order and overrule the model:
// a retry that passed is flaky, a network-resolution error is environment, and a model
// verdict stands only when its quoted evidence appears verbatim in the failure output.
import type { Failure, Triage, TriageModelResult, Verdict } from "./types";

const ENVIRONMENT_TOKENS = ["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "getaddrinfo"] as const;

function ruled(index: number, failure: Failure, verdict: Verdict, evidence: string, explanation: string): Triage {
  return { index, failure, verdict, confidence: 1, evidence, explanation };
}

function unknown(index: number, failure: Failure, explanation: string): Triage {
  return { index, failure, verdict: "unknown", confidence: 0, evidence: "", explanation };
}

/** Returns one Triage per failure, in order; `index` is 1-based over `failures`. */
export function applyTriageRules(failures: Failure[], modelResult: TriageModelResult): Triage[] {
  return failures.map((failure, position) => {
    const index = position + 1;
    if (failure.passedOnRetry) {
      return ruled(index, failure, "flaky", "passed on retry", "the test passed on a retry");
    }
    const token = ENVIRONMENT_TOKENS.find((candidate) => failure.error.includes(candidate));
    if (token !== undefined) {
      return ruled(index, failure, "environment", token, `the error names ${token}`);
    }
    const item = modelResult.items.find((candidate) => candidate.index === index);
    if (item === undefined) {
      return unknown(index, failure, "the triage model returned no verdict for this failure");
    }
    if (item.evidence.length === 0 || !failure.error.includes(item.evidence)) {
      return unknown(index, failure, "the quoted evidence is not in the error output");
    }
    return {
      index,
      failure,
      verdict: item.verdict,
      confidence: item.confidence,
      evidence: item.evidence,
      explanation: item.explanation,
    };
  });
}

/** Only a test_bug at or above `min` confidence is offered a fix hint. */
export function qualifiesForFix(item: Pick<Triage, "verdict" | "confidence">, min: number): boolean {
  return item.verdict === "test_bug" && item.confidence >= min;
}
