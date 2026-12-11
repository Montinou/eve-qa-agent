// Routing evals: the root agent maps each message to one workflow tool. Every workflow tool is stubbed
// to a canned { ok: true } result, so a case tests only which tool the root calls and with what input,
// never what the tool does. Eve evals have no per-case identity: each session runs as localDev(), whose
// allowToolStubs grant lets t.session({ stubs }) replace the tools. Each case asserts the other workflow
// tools were not called.

import { defineEval, type EveEvalContext, type ToolStub } from "eve/evals";
import { useScenario } from "./lib/fixtures.js";

const TOOLS = ["select_tests", "triage_run", "propose_fix", "guard_sweep", "integrity_check", "guard_command"] as const;
type Tool = (typeof TOOLS)[number];

/** One unconditional stub per workflow tool, each answering the same canned result. */
const STUBS = TOOLS.map((tool) => ({ id: tool, tool, outcome: { response: { ok: true } } })) satisfies readonly ToolStub[];

/** The hourly schedule's prompt: the body of agent/schedules/guard-sweep.md. */
const SCHEDULE_PROMPT = "Call `guard_sweep` with mode `sweep`, then call `integrity_check`, and nothing else.";

/** Opens a session with every workflow tool stubbed, on the base fixture. */
async function start(t: EveEvalContext) {
  await useScenario("base");
  return t.session({ stubs: STUBS });
}

/** Asserts that no workflow tool outside `called` was called. */
function notCalledExcept(t: EveEvalContext, called: readonly Tool[]): void {
  for (const tool of TOOLS) {
    if (!called.includes(tool)) t.notCalledTool(tool);
  }
}

export default [
  defineEval({
    description: "why did run run-500 fail on PR 101 calls triage_run with runId run-500 and pr 101",
    async test(t) {
      const session = await start(t);
      await session.send("why did run run-500 fail on PR 101");
      t.succeeded();
      t.calledTool("triage_run", { input: { runId: "run-500", pr: 101 } });
      notCalledExcept(t, ["triage_run"]);
    },
  }),

  defineEval({
    description: "fix 2 for run run-500 on PR 101 calls propose_fix with n 2",
    async test(t) {
      const session = await start(t);
      await session.send("fix 2 for run run-500 on PR 101");
      t.succeeded();
      t.calledTool("propose_fix", { input: { n: 2 } });
      notCalledExcept(t, ["propose_fix"]);
    },
  }),

  defineEval({
    description: "which tests does examples/demo-app/src/cart/cart.mjs need calls select_tests with that file",
    async test(t) {
      const session = await start(t);
      await session.send("which tests does examples/demo-app/src/cart/cart.mjs need");
      t.succeeded();
      t.calledTool("select_tests", { input: { files: ["examples/demo-app/src/cart/cart.mjs"] } });
      notCalledExcept(t, ["select_tests"]);
    },
  }),

  defineEval({
    description: "guard status calls guard_command with command status",
    async test(t) {
      const session = await start(t);
      await session.send("guard status");
      t.succeeded();
      t.calledTool("guard_command", { input: { command: "status" } });
      notCalledExcept(t, ["guard_command"]);
    },
  }),

  defineEval({
    description: "the hourly schedule prompt calls guard_sweep with mode sweep, then integrity_check",
    async test(t) {
      const session = await start(t);
      await session.send(SCHEDULE_PROMPT);
      t.succeeded();
      t.calledTool("guard_sweep", { input: { mode: "sweep" } });
      t.calledTool("integrity_check");
      t.toolOrder(["guard_sweep", "integrity_check"]);
      notCalledExcept(t, ["guard_sweep", "integrity_check"]);
    },
  }),
];
