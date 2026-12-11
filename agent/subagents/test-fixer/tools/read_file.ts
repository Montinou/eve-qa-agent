import { defineTool } from "eve/tools";
import { z } from "zod";
import { runReadFile, type ReadResult } from "../../../lib/fixer-tools";
import { toErrorMessage } from "../../../lib/result";
import { containsToken } from "../../../lib/secrets";
import { FIXER_FILE_TOKEN_SHAPE_ERROR, fixerSandbox, NO_SPEC_RUNS, type SandboxSource } from "../sandbox/sandbox";

const inputSchema = z.object({ path: z.string() });

/**
 * The file is returned exactly as it is, or refused when it holds a token-shaped string. Redacting would
 * hand the model altered content that it could write back, replacing the real literal with "[redacted]".
 */
export async function handleReadFile(input: z.infer<typeof inputSchema>, ctx: SandboxSource): Promise<ReadResult> {
  try {
    const result = await runReadFile(input, await fixerSandbox(ctx), NO_SPEC_RUNS);
    if (result.ok && containsToken(result.content)) return { ok: false, error: FIXER_FILE_TOKEN_SHAPE_ERROR };
    return result;
  } catch (e) {
    return { ok: false, error: toErrorMessage(e) };
  }
}

export default defineTool({
  description: "Read a text file from the checked-out repository. The path is relative to the repository root.",
  inputSchema,
  execute: (input, ctx) => handleReadFile(input, ctx),
});
