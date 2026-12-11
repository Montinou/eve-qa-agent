import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { defaultSlackAuth } from "eve/channels/slack";

const slackChannelMock = vi.hoisted(() => vi.fn((config: unknown) => ({ config })));

vi.mock("eve/channels/slack", async (importOriginal) => ({
  ...(await importOriginal<typeof import("eve/channels/slack")>()),
  slackChannel: slackChannelMock,
}));

const ROOT = fileURLToPath(new URL("..", import.meta.url));

function channelSource(): string {
  return readFileSync(`${ROOT}agent/channels/slack.ts`, "utf8");
}

type SlackConfig = {
  credentials: { vercelConnect?: { connector: string } };
  onAppMention: (ctx: unknown, message: unknown) => Promise<unknown>;
};

async function loadChannelConfig(): Promise<SlackConfig> {
  vi.resetModules();
  slackChannelMock.mockClear();
  await import("../agent/channels/slack");
  const call = slackChannelMock.mock.calls.at(-1);
  if (call === undefined) throw new Error("slackChannel was not called");
  return call[0] as SlackConfig;
}

function mentionFixtures() {
  const message = {
    author: {
      userId: "U1",
      userName: "ana",
      fullName: "Ana Example",
      email: "ana@example.com",
      isBot: false,
    },
    teamId: "T1",
    installationTeamId: "T1",
    actionToken: undefined,
    threadTs: "1700000000.000100",
    ts: "1700000000.000100",
  };
  const ctx = {
    slack: { channelId: "C1", threadTs: "1700000000.000100" },
  };
  return { message, ctx };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("Slack channel on Connect credentials", () => {
  it("the channel uses connectSlackCredentials with the configured connector", async () => {
    const source = channelSource();

    expect(source).toMatch(/connectSlackCredentials\(getConfig\(\)\.slackConnector\)/);
    expect(source).toMatch(/from "@vercel\/connect\/eve"/);

    const config = await loadChannelConfig();
    expect(config.credentials.vercelConnect?.connector).toBe("slack/qa-agent");
  });

  it("onMention returns defaultSlackAuth unchanged", async () => {
    // eve names this hook onAppMention; it is the mention handler in SlackChannelConfig.
    const config = await loadChannelConfig();
    const { message, ctx } = mentionFixtures();

    const result = (await config.onAppMention(ctx, message)) as {
      auth: ReturnType<typeof defaultSlackAuth>;
    };

    expect(result).toEqual({
      auth: defaultSlackAuth(message as never, ctx as never),
    });
    expect(result.auth?.authenticator).toBe("slack-webhook");
    expect(result.auth?.principalType).toBe("user");
    expect(result.auth?.attributes).toHaveProperty("team_id", "T1");
  });

  it("the file passes no botToken, signingSecret or appId", () => {
    const source = channelSource();

    expect(source).not.toMatch(/botToken|signingSecret|appId/);
    expect(source).not.toMatch(/xox[bp]-/);
  });

  it("importing the module with no connector attached makes no network call", async () => {
    vi.stubEnv("QA_AGENT_SLACK_CONNECTOR", "slack/unset");
    delete process.env.QA_AGENT_SLACK_CONNECTOR;
    const fetchSpy = vi.fn(async () => new Response("{}"));
    vi.stubGlobal("fetch", fetchSpy);
    vi.resetModules();

    slackChannelMock.mockClear();
    await import("../agent/channels/slack");

    expect(slackChannelMock).toHaveBeenCalledTimes(1);
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
