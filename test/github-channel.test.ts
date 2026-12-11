import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { defaultGitHubAuth } from "eve/channels/github";
import { deliverCompleted } from "../agent/channels/github";
import { CI_TURN_KIND } from "../agent/lib/types";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

function channelSource(): string {
  return readFileSync(`${ROOT}agent/channels/github.ts`, "utf8");
}

type Completed = Parameters<typeof deliverCompleted>[0];
type DeliverCtx = Parameters<typeof deliverCompleted>[1];

function completed(value: string, phase = "reply"): Completed {
  return {
    type: "content.completed",
    data: { partId: "part-1", kind: "text", phase, value },
  } as unknown as Completed;
}

function turnCtx(kind: string | undefined) {
  const post = vi.fn(async () => ({ id: 1 }));
  const attributes: Record<string, string> = kind === undefined ? {} : { kind };
  const ctx = {
    session: {
      id: "session-1",
      auth: {
        current: {
          attributes,
          authenticator: "github-webhook",
          principalId: "github:42",
          principalType: "user",
        },
        initiator: null,
      },
    },
    channel: { thread: { post } },
  };
  return { ctx: ctx as unknown as DeliverCtx, post };
}

describe("GitHub channel delivery", () => {
  it("deliverCompleted posts the reply for a comment turn", async () => {
    const { ctx, post } = turnCtx(undefined);

    await deliverCompleted(completed("Here is the answer."), ctx);

    expect(post).toHaveBeenCalledTimes(1);
    expect(post).toHaveBeenCalledWith("Here is the answer.");
  });

  it("deliverCompleted posts nothing for a turn whose attributes.kind is ci-turn", async () => {
    const { ctx, post } = turnCtx(CI_TURN_KIND);

    await deliverCompleted(completed("CI summary, not for the thread."), ctx);

    expect(post).not.toHaveBeenCalled();
  });

  it("the channel file passes no experimental.subscriptions", () => {
    expect(channelSource()).not.toMatch(/experimental|subscriptions/);
  });

  it("the channel uses connectGitHubCredentials with the configured connector and no privateKey, appId or webhookSecret", () => {
    const source = channelSource();

    expect(source).toMatch(/connectGitHubCredentials\(getConfig\(\)\.githubConnector\)/);
    expect(source).toMatch(/from "@vercel\/connect\/eve"/);
    expect(source).not.toMatch(/privateKey|appId|webhookSecret/);
  });

  it("onComment never sets attributes.kind", () => {
    // The channel passes no onComment, so the default mention gate dispatches with
    // defaultGitHubAuth. The channel file must never write a kind attribute itself.
    expect(channelSource()).not.toMatch(/\bkind\s*:/);

    const auth = defaultGitHubAuth({
      conversation: { kind: "issue", issueNumber: 7, pullRequestNumber: null },
      delivery: { id: "delivery-1" },
      github: { installationId: 9 },
      repository: { id: 3, fullName: "acme/web", owner: "acme" },
      sender: { id: 42, login: "octo", type: "User" },
    } as unknown as Parameters<typeof defaultGitHubAuth>[0]);

    expect(auth.attributes).not.toHaveProperty("kind");
  });
});
