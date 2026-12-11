import { connectSlackCredentials } from "@vercel/connect/eve";
import { callSlackApi } from "eve/channels/slack";
import { getConfig } from "./config";
import { redact } from "./secrets";
import type { NotifyPort } from "./types";

type Credentials = { botToken?: Parameters<typeof callSlackApi>[0]["botToken"] };

export type SlackNotifyDeps = {
  call?: typeof callSlackApi;
  credentials?: Credentials;
};

const MAX_ERROR_CHARS = 100;

/**
 * Posts to one channel with `chat.postMessage`, outside any Slack turn: `callSlackApi` signs the
 * request with the bot token from `connectSlackCredentials`, so no token lives in the project.
 *
 * The text is posted as given. The caller passes text it already neutralised for Slack, so the
 * port does not escape again (a second pass would turn `&amp;` into `&amp;amp;`). Link and media
 * unfurling is off so a URL inside untrusted text is not fetched by Slack.
 */
export function slackNotifyPort(channel: string, deps: SlackNotifyDeps = {}): NotifyPort {
  const call = deps.call ?? callSlackApi;
  return {
    async post(text) {
      const credentials = deps.credentials ?? connectSlackCredentials(getConfig().slackConnector);
      try {
        const response = await call({
          botToken: credentials.botToken,
          operation: "chat.postMessage",
          body: { channel, text, unfurl_links: false, unfurl_media: false },
        });
        if (!response.ok) {
          const code = typeof response.error === "string" ? response.error : "unknown";
          throw new Error(`slack notify failed: ${code}`);
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : "slack notify failed";
        throw new Error(redact(message).slice(0, MAX_ERROR_CHARS));
      }
    },
  };
}
