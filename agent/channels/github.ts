import { connectGitHubCredentials } from "@vercel/connect/eve";
import { githubChannel, type GitHubChannelEvents } from "eve/channels/github";
import { getConfig } from "../lib/config";
import { CI_TURN_KIND } from "../lib/types";

type CompletedHandler = NonNullable<GitHubChannelEvents["content.completed"]>;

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
  await ctx.channel.thread.post(value);
}

export default githubChannel({
  credentials: connectGitHubCredentials(getConfig().githubConnector),
  events: { "content.completed": deliverCompleted },
});
