import { describe, expect, it, vi } from "vitest";
import { slackNotifyPort } from "../agent/lib/notify-port";

const TOKEN = "xoxb-123456789012-abcdefghijklmnop";

describe("slackNotifyPort", () => {
  it("post calls chat.postMessage on the configured channel with the text", async () => {
    const call = vi.fn(async (_input: Record<string, unknown>) => ({ ok: true }));
    const credentials = { botToken: "synthetic" };
    const port = slackNotifyPort("C0123456789", { call: call as never, credentials });
    await port.post("hello &amp; team");
    expect(call).toHaveBeenCalledTimes(1);
    const input = call.mock.calls[0]?.[0];
    expect(input).toMatchObject({
      operation: "chat.postMessage",
      botToken: "synthetic",
      body: { channel: "C0123456789", text: "hello &amp; team" },
    });
  });

  it("a Slack error response throws a redacted error", async () => {
    const call = vi.fn(async () => ({ ok: false, error: `channel_not_found ${TOKEN}` }));
    const port = slackNotifyPort("C1", { call: call as never, credentials: { botToken: "x" } });
    const err = await port.post("hi").catch((e: Error) => e);
    expect((err as Error).message).toContain("channel_not_found");
    expect((err as Error).message).not.toContain(TOKEN);
  });

  it("a thrown transport error is redacted", async () => {
    const call = vi.fn(async () => {
      throw new Error(`boom ${TOKEN}`);
    });
    const port = slackNotifyPort("C1", { call: call as never, credentials: { botToken: "x" } });
    const err = await port.post("hi").catch((e: Error) => e);
    expect((err as Error).message).not.toContain(TOKEN);
  });
});
