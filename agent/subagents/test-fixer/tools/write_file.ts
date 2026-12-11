import { defineTool } from "eve/tools";
import { z } from "zod";
import { getConfig } from "../../../lib/config";
import { runWriteFile, type WriteResult } from "../../../lib/fixer-tools";
import { toErrorMessage } from "../../../lib/result";
import { fixerSandbox, NO_SPEC_RUNS, type SandboxSource } from "../sandbox/sandbox";

const inputSchema = z.object({ path: z.string(), content: z.string() });

export async function handleWriteFile(input: z.infer<typeof inputSchema>, ctx: SandboxSource): Promise<WriteResult> {
  try {
    return await runWriteFile(input, await fixerSandbox(ctx), { ...NO_SPEC_RUNS, appRoot: getConfig().appRoot });
  } catch (e) {
    return { ok: false, error: toErrorMessage(e) };
  }
}

export default defineTool({
  description:
    "Write a text file under the app's tests directory in the checked-out repository, replacing it. The path is relative to the repository root (for example examples/demo-app/tests/login.spec.ts); any other path is refused.",
  inputSchema,
  execute: (input, ctx) => handleWriteFile(input, ctx),
});
