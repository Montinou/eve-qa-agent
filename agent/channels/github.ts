import { connectGitHubCredentials } from "@vercel/connect/eve";
import {
  defaultGitHubAuth,
  githubChannel,
  type GitHubChannelConfig,
  type GitHubChannelEvents,
} from "eve/channels/github";
import { ciTurnFor } from "../lib/ci-event";
import { getConfig } from "../lib/config";
import { CI_TURN_KIND } from "../lib/types";

type CompletedHandler = NonNullable<GitHubChannelEvents["content.completed"]>;
type WorkflowRunHook = NonNullable<GitHubChannelConfig["onWorkflowRun"]>;

const GITHUB_COMMENT_LIMIT = 65536;

/**
 * Splits a reply into GitHub-comment-sized chunks. Same behavior as eve's own helper, which is
 * not exported: prefer the last newline, then the last space, past half the limit.
 */
export function splitGitHubCommentBody(text: string, limit = GITHUB_COMMENT_LIMIT): string[] {
  if (text.length <= limit) return [text];
  const chunks: string[] = [];
  let rest = text;
  while (rest.length > limit) {
    const at = findSplitIndex(rest, limit);
    chunks.push(rest.slice(0, at).trimEnd());
    rest = rest.slice(at).trimStart();
  }
  if (rest.length > 0) chunks.push(rest);
  return chunks;
}

function findSplitIndex(text: string, limit: number): number {
  const newline = text.lastIndexOf("\n", limit);
  if (newline > limit * 0.5) return newline;
  const space = text.lastIndexOf(" ", limit);
  return space > limit * 0.5 ? space : limit;
}

/**
 * Posts the reply of a finished content part, as eve's built-in handler does. A CI turn
 * (attributes.kind = ci-turn) posts nothing: its result goes to the workflow, not the thread.
 */
export async function deliverCompleted(
  event: Parameters<CompletedHandler>[0],
  ctx: Parameters<CompletedHandler>[1],
): Promise<void> {
  if (ctx.session.auth.current?.attributes?.kind === CI_TURN_KIND) return;
  const { kind, phase, value } = event.data;
  if (kind !== "text" || phase !== "reply" || typeof value !== "string" || value.length === 0) {
    return;
  }
  for (const chunk of splitGitHubCommentBody(value)) {
    await ctx.channel.thread.post(chunk);
  }
}

/**
 * Starts a triage turn for a failed run of the CI workflow on a pull request. This is the only
 * place that sets the CI turn attribute, which is what lets a non-writer turn call triage_run.
 * eve's normalized event has no workflow name; `raw` is the workflow_run object, so `raw.name`
 * carries it and no GitHub API lookup is needed.
 */
export const onWorkflowRun: WorkflowRunHook = (ctx, workflowRun) => {
  const name = workflowRun.raw.name;
  const turn = ciTurnFor(
    {
      workflowName: typeof name === "string" ? name : "",
      conclusion: workflowRun.conclusion,
      pullRequests: workflowRun.pullRequests.map((number) => ({ number })),
      workflowRunId: workflowRun.workflowRunId,
      headSha: workflowRun.headSha ?? "",
    },
    getConfig(),
  );
  if (turn === null) return null;

  const base = defaultGitHubAuth(ctx);
  return {
    // The inbound result has no prompt field and eve sends its own one-line message, so the
    // prompt travels as the first hook context string.
    context: [turn.prompt, ...turn.context],
    auth: { ...base, attributes: { ...base.attributes, kind: CI_TURN_KIND } },
  };
};

// Only content.completed is overridden. turn.settled, session.ended and interaction.opened keep
// eve's handlers: they post only failure notices and prompts, and a failed CI turn should stay
// visible on the pull request.
export default githubChannel({
  credentials: connectGitHubCredentials(getConfig().githubConnector),
  events: { "content.completed": deliverCompleted },
  onWorkflowRun,
});
