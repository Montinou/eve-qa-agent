import { defineEval } from "eve/evals";
import { useScenario } from "./lib/fixtures.js";

// Authorization of select_tests (a reader is refused, the CI principal runs) is pinned by
// test/select-tests-tool.test.ts: live evals always run as local-dev, so they cannot carry another
// caller. The identity mechanism for evals is decided in Phase 9.
const APP = "examples/demo-app";

/** The tool result as one string, so a case can match on it whatever envelope eve puts around it. */
function text(value: unknown): string {
  return JSON.stringify(value);
}

export default [
  defineEval({
    description: "A payments file maps to the checkout spec with no selector call.",
    async test(t) {
      await useScenario("selection");
      await t.send(`Which specs should run for a change to ${APP}/src/payments/refund.ts? Use select_tests.`);
      t.succeeded();
      t.calledTool("select_tests", {
        output: (value) => /"mode":"subset"/.test(text(value)) && text(value).includes("tests/checkout.spec.ts"),
      });
    },
  }),
  defineEval({
    description: "An unrelated uncovered file gives all specs once a proposal arrived below the confidence floor.",
    async test(t) {
      await useScenario("selection", { SELECTION_MIN_CONFIDENCE: "1" });
      await t.send(`Which specs should run for a change to ${APP}/src/telemetry/exporter.ts? Use select_tests.`);
      t.succeeded();
      t.calledTool("select_tests", {
        output: (value) => /"mode":"all"/.test(text(value)) && /fallback: confidence/.test(text(value)),
      });
    },
  }),
  defineEval({
    description: "A docs-only change selects no spec.",
    async test(t) {
      await useScenario("selection");
      await t.send(`Which specs should run for a change to ${APP}/docs/guide.md? Use select_tests.`);
      t.succeeded();
      t.calledTool("select_tests", { output: (value) => /"mode":"none"/.test(text(value)) });
    },
  }),
]
