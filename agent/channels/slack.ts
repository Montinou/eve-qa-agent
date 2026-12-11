import { connectSlackCredentials } from "@vercel/connect/eve";
import { defaultSlackAuth, slackChannel } from "eve/channels/slack";
import { getConfig } from "../lib/config";

/**
 * Identifies a Slack mention by the workspace-scoped Slack actor, as eve's built-in default
 * does. It adds no attributes of its own: authorizeCaller reads authenticator slack-webhook,
 * principalType user or service, and attributes.team_id from this auth.
 */
export default slackChannel({
  credentials: connectSlackCredentials(getConfig().slackConnector),
  onAppMention: (ctx, message) => ({ auth: defaultSlackAuth(message, ctx) }),
});
