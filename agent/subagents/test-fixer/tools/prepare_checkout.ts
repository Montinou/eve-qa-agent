import { defineWorkflowTool, type WorkflowStepToolContext } from "eve/tools";
import { z } from "zod";
import { tokenSourceFor } from "../../../lib/connect-token";
import { getConfig } from "../../../lib/config";
import { isPublicRepo, openPolicy, runPrepareCheckout, tokenPermissions } from "../../../lib/fixer-network";
import { toErrorMessage, type Failed } from "../../../lib/result";
import { redact } from "../../../lib/secrets";
import { environment, toSandboxLike } from "../sandbox/sandbox";

const inputSchema = z.object({ repoUrl: z.string(), sha: z.string() });

export type PrepareCheckoutOutput = { ok: true } | Failed;

type LeaseSession = { setNetworkPolicy(policy: unknown, options: { persist: false }): Promise<void> };

function hasNetworkPolicy(session: object): session is LeaseSession {
  return typeof (session as { setNetworkPolicy?: unknown }).setNetworkPolicy === "function";
}

// Only a Vercel session enforces domain rules and header transforms: it has a name, and Docker does not.
function enforcesDomainPolicy(session: object): boolean {
  return hasNetworkPolicy(session) && typeof (session as { name?: unknown }).name === "string";
}

/**
 * Checks out the repository in the fixer sandbox. The token is minted, checked and applied inside this
 * step only; the output is serializable and carries no token.
 */
export async function prepareCheckout(
  ctx: WorkflowStepToolContext,
  input: { repoUrl: string; sha: string },
): Promise<PrepareCheckoutOutput> {
  "use step";
  try {
    const cfg = getConfig();
    const session = await ctx.getSandbox(environment);
    const leasable = enforcesDomainPolicy(session) ? (session as unknown as LeaseSession) : null;
    const result = await runPrepareCheckout(input, toSandboxLike(session), {
      isPublic: (url) => isPublicRepo(url, fetch),
      isLocalSandbox: leasable === null,
      tokens: tokenSourceFor(ctx),
      tokenPermissions: (token) => tokenPermissions(token),
      cfg,
      async setLease(policy, options) {
        if (leasable === null) throw new Error("this sandbox cannot apply a network policy");
        try {
          await leasable.setNetworkPolicy(policy, options);
        } catch (e) {
          // A policy that failed part way may have left the lease on the VM: reset to the open policy, best effort.
          await leasable.setNetworkPolicy(openPolicy(), options).catch(() => undefined);
          throw e;
        }
      },
    });
    return result.ok ? { ok: true } : { ok: false, error: redact(result.error) };
  } catch (e) {
    return { ok: false, error: toErrorMessage(e) };
  }
}

export default defineWorkflowTool({
  description:
    "Check out the repository at a commit in the sandbox. Takes the repository URL (https://github.com/<owner>/<repo>) and the commit sha. Call it once, before reading or running anything.",
  inputSchema,
  async execute(input, ctx): Promise<PrepareCheckoutOutput> {
    "use workflow";
    return await prepareCheckout(ctx, input);
  },
});
