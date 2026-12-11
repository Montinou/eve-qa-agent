import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createFixturePorts } from "../agent/lib/fixture-port";
import { type Issue, GitHubPortError } from "../agent/lib/types";

const BOT = "qa-agent-fixture[bot]";
const TOKEN = "ghs_" + "a".repeat(36);
const MARKER = "<!-- qa-agent:triage run=42 -->";

let dir: string;

function put(rel: string, text: string): void {
  const file = join(dir, rel);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
}

function json(rel: string, value: unknown): void {
  put(rel, JSON.stringify(value));
}

function issue(
  number: number,
  title: string,
  labels: string[],
  state: "open" | "closed",
  updatedAt: string,
): Issue {
  return {
    number,
    title,
    body: `body ${number}`,
    state,
    labels,
    author: { login: "alice", type: "User" },
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt,
    closedAt: state === "closed" ? updatedAt : null,
  };
}

function writes(): Array<Record<string, unknown>> {
  return JSON.parse(readFileSync(join(dir, ".writes.json"), "utf8"));
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "fixture-port-"));
  json("runs/42/report.json", { suites: [], stats: { expected: 1 } });
  json("prs/7.json", {
    headRef: "feature/x",
    headSha: "abc123",
    headRepo: "example/shop",
    baseRepo: "example/shop",
    comments: [
      { id: 1, body: `${MARKER}\nbot note`, author: { login: BOT, type: "Bot" } },
      { id: 2, body: `${MARKER}\nforged`, author: { login: "mallory", type: "User" } },
    ],
  });
  put("files/policy/notes.txt", "hello");
  json("permissions.json", { default: "read", alice: "write" });
  json("issues.json", [
    issue(1, "open one", ["qa-guard"], "open", "2026-12-02T00:00:00.000Z"),
    issue(2, "closed one", ["qa-guard"], "closed", "2026-12-04T00:00:00.000Z"),
    issue(3, "other label", ["docs"], "open", "2026-12-02T00:00:00.000Z"),
  ]);
  json("comments/1.json", [
    { id: 10, body: "early", author: { login: "alice", type: "User" }, createdAt: "2026-12-01T00:00:00.000Z" },
    { id: 11, body: "late", author: { login: "alice", type: "User" }, createdAt: "2026-12-05T00:00:00.000Z" },
  ]);
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
  vi.restoreAllMocks();
});

describe("createFixturePorts", () => {
  it("exposes the fixture bot login, null errors and the fixture probes and notify", async () => {
    const ports = createFixturePorts(dir);
    expect(await ports.github.botLogin()).toBe(BOT);
    expect(ports.errors).toBeNull();
    expect(ports.probes).not.toBeNull();
    expect(ports.notify).not.toBeNull();
  });

  it("getRunReport reads runs/<id>/report.json", async () => {
    const ports = createFixturePorts(dir);
    expect(await ports.github.getRunReport("42")).toEqual({ suites: [], stats: { expected: 1 } });
  });

  it("a missing run is a 404 GitHubPortError", async () => {
    const ports = createFixturePorts(dir);
    const err = await ports.github.getRunReport("999").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(GitHubPortError);
    expect((err as GitHubPortError).status).toBe(404);
  });

  it("getPullRequest reads prs/<n>.json and rejects a fork", async () => {
    const ports = createFixturePorts(dir);
    expect(await ports.github.getPullRequest(7)).toEqual({ number: 7, headRef: "feature/x", headSha: "abc123" });
    json("prs/9.json", { headRef: "x", headSha: "y", headRepo: "fork/shop", baseRepo: "example/shop", comments: [] });
    const err = await ports.github.getPullRequest(9).catch((e: unknown) => e);
    expect((err as GitHubPortError).status).toBe(422);
  });

  it("findCommentByMarker returns the bot comment with its author", async () => {
    const ports = createFixturePorts(dir);
    expect(await ports.github.findCommentByMarker(7, MARKER, BOT)).toEqual({
      id: 1,
      body: `${MARKER}\nbot note`,
      author: { login: BOT, type: "Bot" },
    });
  });

  it("findCommentByMarker ignores a forged comment from another user", async () => {
    json("prs/8.json", {
      headRef: "x",
      headSha: "y",
      headRepo: "example/shop",
      baseRepo: "example/shop",
      comments: [{ id: 3, body: `${MARKER}\nforged`, author: { login: "mallory", type: "User" } }],
    });
    const ports = createFixturePorts(dir);
    expect(await ports.github.findCommentByMarker(8, MARKER, BOT)).toBeNull();
  });

  it("createIssue then listIssues finds the new issue", async () => {
    const ports = createFixturePorts(dir);
    const created = await ports.github.createIssue({ title: "new", body: "b", labels: ["qa-guard"] });
    expect(created.number).toBe(4);
    const found = await ports.github.listIssues({ label: "qa-guard", state: "open" });
    expect(found.map((i) => i.number)).toContain(4);
  });

  it("listIssues filters state closed and since", async () => {
    const ports = createFixturePorts(dir);
    const closed = await ports.github.listIssues({ label: "qa-guard", state: "closed" });
    expect(closed.map((i) => i.number)).toEqual([2]);
    const recentOnly = await ports.github.listIssues({
      label: "qa-guard",
      state: "open",
      since: "2026-12-03T00:00:00.000Z",
    });
    expect(recentOnly).toEqual([]);
    const all = await ports.github.listIssues({
      label: "qa-guard",
      state: "open",
      since: "2026-12-01T00:00:00.000Z",
    });
    expect(all.map((i) => i.number)).toEqual([1]);
  });

  it("listIssueComments reads comments/<n>.json and filters since", async () => {
    const ports = createFixturePorts(dir);
    expect((await ports.github.listIssueComments(1)).map((c) => c.id)).toEqual([10, 11]);
    expect((await ports.github.listIssueComments(1, "2026-12-03T00:00:00.000Z")).map((c) => c.id)).toEqual([11]);
  });

  it("getFile reads files/<path>, returns null when absent and rejects traversal", async () => {
    const ports = createFixturePorts(dir);
    expect(await ports.github.getFile("policy/notes.txt")).toBe("hello");
    expect(await ports.github.getFile("policy/missing.txt")).toBeNull();
    const err = await ports.github.getFile("../secrets.txt").catch((e: unknown) => e);
    expect((err as GitHubPortError).status).toBe(400);
  });

  it("getPermission falls back to default", async () => {
    const ports = createFixturePorts(dir);
    expect(await ports.github.getPermission("alice")).toBe("write");
    expect(await ports.github.getPermission("bob")).toBe("read");
  });

  it("each write op is appended to .writes.json in order", async () => {
    const ports = createFixturePorts(dir);
    const gh = ports.github;
    await gh.createComment(7, "c1");
    await gh.updateComment(10, "u1");
    await gh.commentIssue(1, "x");
    await gh.addLabels(1, ["qa-guard"]);
    await gh.updateIssueBody(1, "b");
    await gh.createIssue({ title: "t", body: "b", labels: ["qa-guard"] });
    await gh.createDraftPr({ base: "main", branch: "qa/fix", headSha: "a".repeat(40), patch: "p", title: "t", body: "b" });
    const ops = writes().map((w) => w.op);
    expect(ops).toEqual([
      "createComment",
      "updateComment",
      "commentIssue",
      "addLabels",
      "updateIssueBody",
      "createIssue",
      "createDraftPr",
    ]);
    expect(writes()[0]).toEqual({ op: "createComment", pr: 7, body: "c1" });
  });

  it("a write containing ghs_ plus 36 chars throws and records nothing", async () => {
    const ports = createFixturePorts(dir);
    await ports.github.createComment(7, "first");
    await expect(ports.github.createComment(7, `leak ${TOKEN}`)).rejects.toThrow("token-shaped value in write");
    expect(writes()).toHaveLength(1);
    expect(writes()[0]).toEqual({ op: "createComment", pr: 7, body: "first" });
  });

  it("token leak: with console.log, console.warn and console.error spied, a refused token-shaped write and a 404 leave no captured log line containing the token", async () => {
    const logs = [
      vi.spyOn(console, "log").mockImplementation(() => {}),
      vi.spyOn(console, "warn").mockImplementation(() => {}),
      vi.spyOn(console, "error").mockImplementation(() => {}),
    ];
    const ports = createFixturePorts(dir);
    const refused = await ports.github.createComment(7, TOKEN).catch((e: unknown) => e);
    const missing = await ports.github.getRunReport(TOKEN).catch((e: unknown) => e);
    expect(String(refused)).not.toContain(TOKEN);
    expect(String(missing)).not.toContain(TOKEN);
    const captured = logs.flatMap((spy) => spy.mock.calls.map((args) => args.map(String).join(" ")));
    expect(captured.some((line) => line.includes(TOKEN))).toBe(false);
  });
});
