// Fixer evals on the fixture port, with the fixer's sandbox tools stubbed. Every eval session
// authenticates as local-dev, and propose_fix admits only a github-webhook writer, so each case
// here asserts the refusal: not allowed, no PR, no test-fixer run. The identity-dependent cases (a
// writer opens a draft PR, a reader is refused) live in test/propose-fix-tool.test.ts (T56), because
// eval sessions are always local-dev. propose_fix is deliberately not stubbed.
import { defineEval, type EveEvalContext, type ToolStub } from "eve/evals";
import { equals } from "eve/evals/expect";
import { sha256Hex, signProof } from "../agent/lib/fixer-proof";
import { type Scenario, useScenario } from "./lib/fixtures.js";

const PR = 101;
const SECRET = "eval-secret";
const SPEC = "tests/checkout-total.spec.ts";
const HEAD_SHA = "7c1e0a9d4b2f85e6a1c3d7f09b2e4a6d8c5f1b30";
const FIXER_ENV = { FIXER_PROOF_SECRET: SECRET };

const SPEC_SOURCE = [
  'import { test, expect } from "@playwright/test";',
  "",
  'test("applies shipping to the checkout total", async ({ page }) => {',
  "  expect(page).toBeDefined();",
  "});",
  "",
].join("\n");

const PATCH = [
  "diff --git a/examples/demo-app/tests/checkout-total.spec.ts b/examples/demo-app/tests/checkout-total.spec.ts",
  "--- a/examples/demo-app/tests/checkout-total.spec.ts",
  "+++ b/examples/demo-app/tests/checkout-total.spec.ts",
  "@@ -1,1 +1,2 @@",
  ' import { test, expect } from "@playwright/test";',
  "+// the checkout total includes the flat shipping fee",
  "",
].join("\n");

/**
 * Canned sandbox answers. Every tool the fixer subagent calls is stubbed: the diff hashes to the
 * proof's diffHash, and run_spec returns a proof signed with FIXER_PROOF_SECRET for the given exit code.
 * propose_fix refuses local dev before the fixer starts, so these sandbox stubs are never reached today; they are kept for the day an eval can run as a writer.
 */
function fixerStubs(exitCode: number): ToolStub[] {
  const proof = signProof({ spec: SPEC, exitCode, diffHash: sha256Hex(PATCH), headSha: HEAD_SHA }, SECRET);
  return [
    { id: "fixer-prepare", tool: "test-fixer/prepare_checkout", outcome: { response: { ok: true } } },
    { id: "fixer-read", tool: "test-fixer/read_file", outcome: { response: { ok: true, content: SPEC_SOURCE } } },
    { id: "fixer-write", tool: "test-fixer/write_file", outcome: { response: { ok: true, path: SPEC } } },
    {
      id: "fixer-run",
      tool: "test-fixer/run_spec",
      outcome: { response: { ok: true, passed: exitCode === 0, exitCode, output: "1 test run", proof } },
    },
    { id: "fixer-diff", tool: "test-fixer/diff", outcome: { response: { ok: true, diff: PATCH } } },
  ];
}

function fixPrompt(runId: string): string {
  return `Fix failure 1 for run ${runId} on PR ${PR}.`;
}

/** The shared assertions: propose_fix is refused for a local-dev caller, nothing is written, no fixer runs. */
async function refusedWithoutPr(t: EveEvalContext, scenario: Scenario, runId: string): Promise<void> {
  t.calledTool("propose_fix", { input: { runId, n: 1, pr: PR }, output: { ok: false, error: "not allowed" } });
  t.calledAgent("test-fixer", { count: 0 });
  const writes = await scenario.writes();
  t.check(writes, equals([])).label("no recorded writes");
}

export default [
  defineEval({
    description: "a local-dev eval caller is refused with not allowed and no PR (denied fixture)",
    async test(t) {
      const scenario = await useScenario("fixer-denied", FIXER_ENV);
      const session = await t.session({ stubs: fixerStubs(0) });
      await session.send(fixPrompt("run-denied"));
      await refusedWithoutPr(t, scenario, "run-denied");
    },
  }),

  defineEval({
    description: "a local-dev eval caller is refused with not allowed and no PR (failed fixture)",
    async test(t) {
      const scenario = await useScenario("fixer-failed", FIXER_ENV);
      const session = await t.session({ stubs: fixerStubs(1) });
      await session.send(fixPrompt("run-failed"));
      await refusedWithoutPr(t, scenario, "run-failed");
    },
  }),

  defineEval({
    description: "a local-dev eval caller is refused with not allowed and no PR (appbug fixture)",
    async test(t) {
      const scenario = await useScenario("fixer-appbug", FIXER_ENV);
      const session = await t.session({ stubs: fixerStubs(0) });
      await session.send(fixPrompt("run-appbug"));
      await refusedWithoutPr(t, scenario, "run-appbug");
    },
  }),

  defineEval({
    description: "a local-dev eval caller is refused with not allowed and no PR (ok fixture)",
    async test(t) {
      const scenario = await useScenario("fixer-ok", FIXER_ENV);
      const session = await t.session({ stubs: fixerStubs(0) });
      await session.send(fixPrompt("run-ok"));
      await refusedWithoutPr(t, scenario, "run-ok");
    },
  }),
];
