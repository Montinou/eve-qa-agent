import { defineTool } from "eve/tools";
import { defineState } from "eve/context";
import { z } from "zod";
import { getConfig } from "../../../lib/config";
import { createRunLimiter, runSpec, type SpecResult } from "../../../lib/fixer-tools";
import { toErrorMessage } from "../../../lib/result";
import { fixerSandbox, sanitiseOutput, type SandboxSource } from "../sandbox/sandbox";

const inputSchema = z.object({ path: z.string() });

// Fresh for each subagent session (state never crosses the parent/child boundary), so the cap is per fix attempt.
const specRuns = defineState("fixer-run-spec-count", () => 0);

type Counter = { get(): number; set(n: number): void };

const sessionCounter: Counter = {
  get: () => specRuns.get(),
  set: (n) => specRuns.update(() => n),
};

/** Runner output is sandbox text that may reach a comment, so it is redacted and neutralised; the proof is left as signed. */
export async function handleRunSpec(
  input: z.infer<typeof inputSchema>,
  ctx: SandboxSource,
  counter: Counter = sessionCounter,
): Promise<SpecResult> {
  try {
    const cfg = getConfig();
    const result = await runSpec(input, await fixerSandbox(ctx), {
      appRoot: cfg.appRoot,
      proofSecret: cfg.fixerProofSecret,
      runLimiter: createRunLimiter(cfg.fixerMaxSpecRuns, counter),
    });
    return result.ok ? { ...result, output: sanitiseOutput(result.output) } : { ok: false, error: sanitiseOutput(result.error) };
  } catch (e) {
    return { ok: false, error: sanitiseOutput(toErrorMessage(e)) };
  }
}

export default defineTool({
  description:
    "Run one Playwright spec in the checked-out repository, with the path relative to the app directory (for example tests/login.spec.ts). The number of runs is capped. A passing run returns a signed proof for the current diff.",
  inputSchema,
  execute: (input, ctx) => handleRunSpec(input, ctx),
});
