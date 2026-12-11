import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { defaultGitHubAuth } from "eve/channels/github";
import { deliverCompleted, onWorkflowRun, splitGitHubCommentBody } from "../agent/channels/github";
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
    // defaultGitHubAuth. The only kind assignment in the channel file is the CI turn one.
    expect(channelSource()).not.toMatch(/onComment/);
    expect(channelSource().match(/\bkind\s*:\s*(\S+)/g)).toEqual(["kind: CI_TURN_KIND"]);

    const auth = defaultGitHubAuth({
      conversation: { kind: "issue", issueNumber: 7, pullRequestNumber: null },
      delivery: { id: "delivery-1" },
      github: { installationId: 9 },
      repository: { id: 3, fullName: "acme/web", owner: "acme" },
      sender: { id: 42, login: "octo", type: "User" },
    } as unknown as Parameters<typeof defaultGitHubAuth>[0]);

    expect(auth.attributes).not.toHaveProperty("kind");
  });

  it("deliverCompleted posts a short reply once", async () => {
    const { ctx, post } = turnCtx(undefined);

    await deliverCompleted(completed("short"), ctx);

    expect(post).toHaveBeenCalledTimes(1);
  });

  it("deliverCompleted splits a reply over 65,536 characters into ordered chunks", async () => {
    const { ctx, post } = turnCtx(undefined);
    const text = "word ".repeat(30000).trimEnd();

    await deliverCompleted(completed(text), ctx);

    const chunks = post.mock.calls.map((call) => (call as unknown as [string])[0]);
    expect(chunks.length).toBeGreaterThan(1);
    for (const chunk of chunks) expect(chunk.length).toBeLessThanOrEqual(65536);
    expect(chunks.join(" ").replace(/\s+/g, " ")).toBe(text);
  });

  it("deliverCompleted posts nothing for a CI turn even when the reply is over the limit", async () => {
    const { ctx, post } = turnCtx(CI_TURN_KIND);

    await deliverCompleted(completed("x".repeat(70000)), ctx);

    expect(post).not.toHaveBeenCalled();
  });
});

describe("splitGitHubCommentBody", () => {
  it("returns the text unchanged when it is within the limit", () => {
    expect(splitGitHubCommentBody("abc", 10)).toEqual(["abc"]);
    expect(splitGitHubCommentBody("a".repeat(10), 10)).toEqual(["a".repeat(10)]);
  });

  it("prefers a newline past half the limit", () => {
    const text = `${"a".repeat(7)}\n${"b".repeat(8)}`;

    expect(splitGitHubCommentBody(text, 10)).toEqual(["a".repeat(7), "b".repeat(8)]);
  });

  it("falls back to a space past half the limit, then to the limit", () => {
    expect(splitGitHubCommentBody(`${"a".repeat(7)} ${"b".repeat(8)}`, 10)).toEqual([
      "a".repeat(7),
      "b".repeat(8),
    ]);
    expect(splitGitHubCommentBody("a".repeat(25), 10)).toEqual(["a".repeat(10), "a".repeat(10), "a".repeat(5)]);
  });

  it("ignores a newline at or before half the limit", () => {
    const text = `ab\n${"c".repeat(20)}`;

    expect(splitGitHubCommentBody(text, 10)[0]).toBe(text.slice(0, 10));
  });
});

describe("onWorkflowRun", () => {
  function inbound() {
    return {
      conversation: { kind: "pull_request", issueNumber: null, pullRequestNumber: 123 },
      delivery: { id: "delivery-2" },
      github: { installationId: 9 },
      repository: { id: 3, fullName: "acme/web", owner: "acme" },
      sender: { id: 42, login: "octo", type: "User" },
    } as unknown as Parameters<typeof onWorkflowRun>[0];
  }

  function workflowRun(overrides: Record<string, unknown> = {}) {
    return {
      action: "completed",
      app: { slug: "github-actions" },
      conclusion: "failure",
      headSha: "abc123",
      pullRequests: [123],
      raw: { name: "Playwright" },
      status: "completed",
      workflowRunId: 555,
      ...overrides,
    } as unknown as Parameters<typeof onWorkflowRun>[1];
  }

  it("onWorkflowRun's auth carries attributes.kind ci-turn next to the default attributes", async () => {
    const result = await onWorkflowRun(inbound(), workflowRun());
    const base = defaultGitHubAuth(inbound());

    expect(result).not.toBeNull();
    expect(result?.auth?.attributes?.kind).toBe(CI_TURN_KIND);
    expect(result?.auth).toMatchObject({ ...base, attributes: { ...base.attributes, kind: CI_TURN_KIND } });
    // ChannelInboundResult has no prompt field: eve's own message is "Workflow run completed: <id>",
    // so the prompt travels as the first hook context string.
    expect(result?.context?.[0]).toContain("triage_run");
    expect(result?.context?.[0]).toContain("555");
    expect(result?.context?.join("\n")).toContain("abc123");
  });

  it("onWorkflowRun returns null for a green run, another workflow or no PR", async () => {
    expect(await onWorkflowRun(inbound(), workflowRun({ conclusion: "success" }))).toBeNull();
    expect(await onWorkflowRun(inbound(), workflowRun({ raw: { name: "Lint" } }))).toBeNull();
    expect(await onWorkflowRun(inbound(), workflowRun({ pullRequests: [] }))).toBeNull();
    expect(await onWorkflowRun(inbound(), workflowRun({ raw: {} }))).toBeNull();
  });

  it("only onWorkflowRun may set kind: the channel file has one kind assignment and no onComment", () => {
    const source = channelSource();

    expect(source).not.toMatch(/onComment/);
    expect(source.match(/\bkind\s*:\s*(\S+)/g)).toEqual(["kind: CI_TURN_KIND"]);
  });
});
