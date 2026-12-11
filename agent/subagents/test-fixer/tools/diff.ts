import { defineTool } from "eve/tools";
import { z } from "zod";
import { runDiff, type DiffResult } from "../../../lib/fixer-tools";
import { toErrorMessage } from "../../../lib/result";
import { containsToken } from "../../../lib/secrets";
import { FIXER_TOKEN_SHAPE_ERROR, fixerSandbox, NO_SPEC_RUNS, type SandboxSource } from "../sandbox/sandbox";

const inputSchema = z.object({});

/**
 * The diff is returned byte for byte: the signed proof hashes it, and a changed byte would no longer
 * match. So a diff carrying a token-shaped string is refused instead of redacted.
 */
export async function handleDiff(input: z.infer<typeof inputSchema>, ctx: SandboxSource): Promise<DiffResult> {
  try {
    const result = await runDiff(input, await fixerSandbox(ctx), NO_SPEC_RUNS);
    if (result.ok && containsToken(result.diff)) return { ok: false, error: FIXER_TOKEN_SHAPE_ERROR };
    return result;
  } catch (e) {
    return { ok: false, error: toErrorMessage(e) };
  }
}

export default defineTool({
  description: "Return the unified diff of every change made in the checked-out repository, including new files.",
  inputSchema,
  execute: (input, ctx) => handleDiff(input, ctx),
});
