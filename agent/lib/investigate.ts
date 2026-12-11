import { isEvidence } from "./guard-classify";
import type { GuardCluster, Investigation } from "./types";

export type InvestigatorInput = {
  cluster: {
    fingerprint: string;
    count: number;
    routes: string[];
    messages: string[];
    stack: string | null;
  };
  release: string | null;
  history: string[];
};

export function investigatorInput(
  c: GuardCluster,
  release: string | null,
  history: string[],
): InvestigatorInput {
  return {
    cluster: {
      fingerprint: c.fingerprint,
      count: c.count,
      routes: c.routes,
      messages: c.messages,
      stack: c.stack,
    },
    release,
    history,
  };
}

export function inputHaystacks(input: InvestigatorInput): string[] {
  const { messages, stack } = input.cluster;
  return [...messages, ...(stack === null ? [] : [stack]), ...input.history];
}

// Keeps only evidence quotes found verbatim in the input. isEvidence accepts a
// whitespace-only quote, so those are dropped here. No quote left gives null.
export function verifyInvestigation(
  inv: Investigation,
  input: InvestigatorInput,
): Investigation | null {
  const haystacks = inputHaystacks(input);
  const evidence = inv.evidence.filter(
    (q) => q.trim() !== "" && isEvidence(q, haystacks),
  );
  return evidence.length === 0 ? null : { ...inv, evidence };
}
