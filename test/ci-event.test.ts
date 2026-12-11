import { describe, expect, it } from "vitest";
import { ciTurnFor } from "../agent/lib/ci-event";

const CFG = { ciWorkflow: "Playwright" };

function run(overrides: Partial<Parameters<typeof ciTurnFor>[0]> = {}): Parameters<typeof ciTurnFor>[0] {
  return {
    workflowName: "Playwright",
    conclusion: "failure",
    pullRequests: [{ number: 123 }, { number: 456 }],
    workflowRunId: 987654,
    headSha: "abc123def456",
    ...overrides,
  };
}

describe("ciTurnFor", () => {
  it("failure of the configured workflow with a PR starts a turn naming triage_run, the run id and the PR", () => {
    const turn = ciTurnFor(run(), CFG);

    expect(turn).not.toBeNull();
    expect(turn?.prompt).toContain("triage_run");
    expect(turn?.prompt).toContain("987654");
    expect(turn?.prompt).toContain("123");
    expect(turn?.prompt).not.toContain("456");
  });

  it.each(["success", "cancelled", null])("conclusion %s returns null", (conclusion) => {
    expect(ciTurnFor(run({ conclusion }), CFG)).toBeNull();
  });

  it("another workflow name returns null", () => {
    expect(ciTurnFor(run({ workflowName: "Lint" }), CFG)).toBeNull();
  });

  it("no pull request returns null", () => {
    expect(ciTurnFor(run({ pullRequests: [] }), CFG)).toBeNull();
  });

  it("a custom ciWorkflow is honoured", () => {
    expect(ciTurnFor(run({ workflowName: "E2E" }), { ciWorkflow: "E2E" })).not.toBeNull();
    expect(ciTurnFor(run({ workflowName: "Playwright" }), { ciWorkflow: "E2E" })).toBeNull();
  });

  it("context contains the head sha", () => {
    const turn = ciTurnFor(run(), CFG);

    expect(turn?.context.join("\n")).toContain("abc123def456");
  });
});
