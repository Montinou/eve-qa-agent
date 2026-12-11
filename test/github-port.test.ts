import { GitHubApiError } from "eve/channels/github";
import { strToU8, zipSync } from "fflate";
import { describe, expect, it, vi } from "vitest";
import { githubRequest } from "../agent/lib/github";
import { createGitHubPort } from "../agent/lib/github-port";
import { GitHubPortError } from "../agent/lib/types";

type Req = { method: string; path: string; body?: unknown };
type Handler = (req: Req) => unknown;

const REPO = { owner: "acme", repo: "shop" };

function portWith(handler: Handler) {
  const calls: Req[] = [];
  const request = vi.fn(async (_repo: unknown, req: Req) => {
    calls.push(req);
    return handler(req);
  });
  const port = createGitHubPort({
    request: request as never,
    repo: "acme/shop",
    appSlug: async () => "qa-app",
  });
  return { port, calls, request };
}

const user = (login: string, type = "User") => ({ login, type });
const rawIssue = (n: number, extra: Record<string, unknown> = {}) => ({
  number: n,
  title: `issue ${n}`,
  body: "b",
  state: "open",
  labels: [{ name: "qa-guard" }],
  user: user("alice"),
  created_at: "2026-12-01T00:00:00Z",
  updated_at: "2026-12-02T00:00:00Z",
  closed_at: null,
  ...extra,
});

describe("createGitHubPort", () => {
  it("listIssues follows two pages and filters pull requests", async () => {
    const urls: string[] = [];
    const pages: Record<string, { body: unknown; link?: string }> = {
      "/repos/acme/shop/issues": {
        body: [rawIssue(1), rawIssue(2, { pull_request: { url: "x" } })],
        link: '<https://api.github.com/repositories/9/issues?page=2>; rel="next"',
      },
      "/repositories/9/issues": { body: [rawIssue(3)] },
    };
    const fetchStub = async (url: string | URL | Request) => {
      const u = new URL(String(url));
      urls.push(u.pathname);
      const page = pages[u.pathname];
      return new Response(JSON.stringify(page.body), {
        status: 200,
        headers: { "content-type": "application/json", ...(page.link ? { link: page.link } : {}) },
      });
    };
    const port = createGitHubPort({
      request: ((repo, req) =>
        githubRequest(repo, req, {
          credentials: { installationToken: "tok" },
          fetch: fetchStub as typeof fetch,
        })) as typeof githubRequest,
      repo: "acme/shop",
      appSlug: async () => "qa-app",
    });
    const issues = await port.listIssues({ label: "qa-guard", state: "open" });
    expect(issues.map((i) => i.number)).toEqual([1, 3]);
    expect(urls).toEqual(["/repos/acme/shop/issues", "/repositories/9/issues"]);
    expect(issues[0]).toEqual({
      number: 1,
      title: "issue 1",
      body: "b",
      state: "open",
      labels: ["qa-guard"],
      author: { login: "alice", type: "User" },
      createdAt: "2026-12-01T00:00:00Z",
      updatedAt: "2026-12-02T00:00:00Z",
      closedAt: null,
    });
  });

  it("listIssues passes labels, state and since as query parameters", async () => {
    const { port, calls } = portWith(() => []);
    await port.listIssues({ label: "qa-guard", state: "closed", since: "2026-12-01T00:00:00Z" });
    expect(calls[0].method).toBe("GET");
    const [path, query] = calls[0].path.split("?");
    expect(path).toBe("/issues");
    const params = new URLSearchParams(query);
    expect(params.get("labels")).toBe("qa-guard");
    expect(params.get("state")).toBe("closed");
    expect(params.get("since")).toBe("2026-12-01T00:00:00Z");
  });

  it("listIssueComments passes since and maps author login and type", async () => {
    const { port, calls } = portWith(() => [
      { id: 7, body: "hi", user: user("qa-app[bot]", "Bot"), created_at: "2026-12-03T00:00:00Z" },
    ]);
    const out = await port.listIssueComments(12, "2026-12-01T00:00:00Z");
    expect(calls[0].path.startsWith("/issues/12/comments?")).toBe(true);
    expect(new URLSearchParams(calls[0].path.split("?")[1]).get("since")).toBe(
      "2026-12-01T00:00:00Z",
    );
    expect(out).toEqual([
      {
        id: 7,
        body: "hi",
        author: { login: "qa-app[bot]", type: "Bot" },
        createdAt: "2026-12-03T00:00:00Z",
      },
    ]);
  });

  it("getPullRequest throws fork PRs not supported for a fork head", async () => {
    const pr = (head: string) => ({
      number: 5,
      head: { ref: "feat", sha: "abc", repo: { full_name: head } },
      base: { ref: "main", repo: { full_name: "acme/shop" } },
    });
    const ok = portWith(() => pr("acme/shop"));
    await expect(ok.port.getPullRequest(5)).resolves.toEqual({
      number: 5,
      headRef: "feat",
      headSha: "abc",
    });
    const fork = portWith(() => pr("mallory/shop"));
    await expect(fork.port.getPullRequest(5)).rejects.toMatchObject({
      name: "GitHubPortError",
      status: 422,
      message: "fork PRs not supported",
    });
    const gone = portWith(() => ({ ...pr("x"), head: { ref: "f", sha: "a", repo: null } }));
    await expect(gone.port.getPullRequest(5)).rejects.toMatchObject({ status: 422 });
  });

  it("getRunReport unzips report.json from the playwright-report-json artifact and throws 404 when the artifact is missing", async () => {
    const report = { suites: [{ title: "s" }] };
    const zip = zipSync({ "report.json": strToU8(JSON.stringify(report)) });
    const { port, calls } = portWith((req) =>
      req.path.startsWith("/actions/runs/42/artifacts")
        ? {
            artifacts: [
              { id: 1, name: "other", expired: false },
              { id: 2, name: "playwright-report-json", expired: false },
            ],
          }
        : zip,
    );
    await expect(port.getRunReport("42")).resolves.toEqual(report);
    expect(calls.map((c) => c.path.split("?")[0])).toEqual([
      "/actions/runs/42/artifacts",
      "/actions/artifacts/2/zip",
    ]);

    const missing = portWith(() => ({ artifacts: [{ id: 1, name: "other", expired: false }] }));
    await expect(missing.port.getRunReport("42")).rejects.toMatchObject({ status: 404 });
    const expired = portWith(() => ({
      artifacts: [{ id: 2, name: "playwright-report-json", expired: true }],
    }));
    await expect(expired.port.getRunReport("42")).rejects.toMatchObject({ status: 404 });
    const noEntry = portWith((req) =>
      req.path.startsWith("/actions/runs")
        ? { artifacts: [{ id: 2, name: "playwright-report-json", expired: false }] }
        : zipSync({ "other.json": strToU8("{}") }),
    );
    await expect(noEntry.port.getRunReport("42")).rejects.toMatchObject({ status: 404 });
  });

  it("pr 0, -1, 1.5 and NaN are rejected before any request", async () => {
    const { port, request } = portWith(() => ({}));
    for (const n of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      const calls = [
        port.getPullRequest(n),
        port.findCommentByMarker(n, "m", "qa-app[bot]"),
        port.createComment(n, "x"),
        port.updateComment(n, "x"),
        port.getIssue(n),
        port.updateIssueBody(n, "x"),
        port.commentIssue(n, "x"),
        port.listIssueComments(n),
        port.addLabels(n, ["a"]),
      ];
      for (const c of calls) {
        await expect(c).rejects.toMatchObject({
          name: "GitHubPortError",
          status: 400,
          message: "invalid id",
        });
      }
    }
    for (const run of ["0", "-1", "1.5", "NaN", "", "1/../2", "12abc"]) {
      await expect(port.getRunReport(run)).rejects.toMatchObject({ status: 400 });
    }
    expect(request).not.toHaveBeenCalled();
  });

  it("a 403 from GitHub surfaces as GitHubPortError with status 403", async () => {
    const call = vi.fn(async () => {
      throw new GitHubApiError({
        body: { message: "Resource not accessible" },
        method: "GET",
        path: "/repos/acme/shop/issues/3",
        status: 403,
      });
    });
    const port = createGitHubPort({
      request: ((repo, req) =>
        githubRequest(repo, req, { call: call as never, credentials: {} })) as typeof githubRequest,
      repo: "acme/shop",
      appSlug: async () => "qa-app",
    });
    const err = await port.getIssue(3).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(GitHubPortError);
    expect((err as GitHubPortError).status).toBe(403);
  });

  it("botLogin returns <slug>[bot]", async () => {
    const { port } = portWith(() => ({}));
    await expect(port.botLogin()).resolves.toBe("qa-app[bot]");
  });

  it("findCommentByMarker returns the bot's comment carrying the marker", async () => {
    const marker = "<!-- qa-agent:triage run=9 -->";
    const { port, calls } = portWith(() => [
      { id: 1, body: "nothing", user: user("qa-app[bot]", "Bot") },
      { id: 2, body: `${marker}\nreport`, user: user("qa-app[bot]", "Bot") },
      { id: 3, body: `${marker}\nlater`, user: user("qa-app[bot]", "Bot") },
    ]);
    await expect(port.findCommentByMarker(5, marker, "qa-app[bot]")).resolves.toEqual({
      id: 2,
      body: `${marker}\nreport`,
      author: { login: "qa-app[bot]", type: "Bot" },
    });
    expect(calls[0].path.startsWith("/issues/5/comments")).toBe(true);
  });

  it("findCommentByMarker ignores a forged comment from another user carrying the same marker, and one with the bot login but type User", async () => {
    const marker = "<!-- qa-agent:triage run=9 -->";
    const { port } = portWith(() => [
      { id: 1, body: marker, user: user("mallory", "User") },
      { id: 2, body: marker, user: user("qa-app[bot]", "User") },
      { id: 3, body: marker, user: user("other-app[bot]", "Bot") },
    ]);
    await expect(port.findCommentByMarker(5, marker, "qa-app[bot]")).resolves.toBeNull();
  });

  it("getPermission maps maintain to write and triage to read", async () => {
    const cases: Array<[string, string]> = [
      ["admin", "admin"],
      ["maintain", "write"],
      ["write", "write"],
      ["triage", "read"],
      ["read", "read"],
      ["none", "none"],
      ["surprise", "none"],
    ];
    for (const [github, expected] of cases) {
      const { port, calls } = portWith(() => ({ permission: github }));
      await expect(port.getPermission("Some-User")).resolves.toBe(expected);
      expect(calls[0].path).toBe("/collaborators/Some-User/permission");
    }
  });

  it("getPermission rejects a login that is not a GitHub login before any request", async () => {
    const { port, request } = portWith(() => ({ permission: "admin" }));
    for (const login of ["..", "a/b", "", "x y"]) {
      await expect(port.getPermission(login)).rejects.toMatchObject({ status: 400 });
    }
    await expect(port.getPermission("qa-app[bot]")).resolves.toBe("admin");
    expect(request).toHaveBeenCalledTimes(1);
  });

  it("getFile decodes base64 content, passes ref and returns null on 404", async () => {
    const found = portWith(() => ({
      type: "file",
      encoding: "base64",
      content: Buffer.from("héllo\n").toString("base64"),
    }));
    await expect(found.port.getFile("src/a b.ts", "feat/x")).resolves.toBe("héllo\n");
    expect(found.calls[0].path).toBe("/contents/src/a%20b.ts?ref=feat%2Fx");
    const missing = portWith(() => {
      throw new GitHubPortError(404, "Not Found");
    });
    await expect(missing.port.getFile("nope.ts")).resolves.toBeNull();
  });

  it("createDraftPr applies the patch on a new branch and opens a draft pull request", async () => {
    const patch = [
      "--- a/tests/a.spec.ts",
      "+++ b/tests/a.spec.ts",
      "@@ -1,2 +1,2 @@",
      " one",
      "-two",
      "+three",
      "",
    ].join("\n");
    const { port, calls } = portWith((req) => {
      if (req.path === "/git/ref/heads/feat/x") return { object: { sha: "base1" } };
      if (req.path === "/git/commits/base1") return { tree: { sha: "tree1" } };
      if (req.path.startsWith("/contents/tests/a.spec.ts")) {
        return { type: "file", encoding: "base64", content: Buffer.from("one\ntwo\n").toString("base64") };
      }
      if (req.path === "/git/blobs") return { sha: "blob1" };
      if (req.path === "/git/trees") return { sha: "tree2" };
      if (req.path === "/git/commits") return { sha: "commit2" };
      if (req.path === "/git/refs") return {};
      if (req.path === "/pulls") return { number: 77, html_url: "https://example.test/pull/77" };
      throw new Error(`unexpected ${req.method} ${req.path}`);
    });
    await expect(
      port.createDraftPr({ base: "feat/x", branch: "qa-agent/fix-run1-1", headSha: "base1", patch, title: "t", body: "b" }),
    ).resolves.toEqual({ number: 77, url: "https://example.test/pull/77" });
    const by = (p: string) => calls.find((c) => c.path === p)?.body;
    expect(by("/git/blobs")).toEqual({ content: "one\nthree\n", encoding: "utf-8" });
    expect(by("/git/trees")).toEqual({
      base_tree: "tree1",
      tree: [{ path: "tests/a.spec.ts", mode: "100644", type: "blob", sha: "blob1" }],
    });
    expect(by("/git/refs")).toEqual({ ref: "refs/heads/qa-agent/fix-run1-1", sha: "commit2" });
    expect(by("/pulls")).toEqual({
      title: "t",
      body: "b",
      head: "qa-agent/fix-run1-1",
      base: "feat/x",
      draft: true,
    });
  });

  it("createDraftPr refuses a patch that does not apply or names an unsafe path, before writing", async () => {
    const mk = (name: string, old: string) =>
      [`--- a/${name}`, `+++ b/${name}`, "@@ -1 +1 @@", `-${old}`, "+new", ""].join("\n");
    const { port, calls } = portWith((req) => {
      if (req.path.startsWith("/git/ref/")) return { object: { sha: "base1" } };
      if (req.path.startsWith("/git/commits/")) return { tree: { sha: "tree1" } };
      return { type: "file", encoding: "base64", content: Buffer.from("actual\n").toString("base64") };
    });
    const input = { base: "main", branch: "qa-agent/fix-run1-1", headSha: "base1", title: "t", body: "b" };
    await expect(port.createDraftPr({ ...input, patch: mk("tests/a.ts", "wrong") })).rejects.toMatchObject({
      status: 422,
    });
    await expect(port.createDraftPr({ ...input, patch: mk("../x.ts", "actual") })).rejects.toMatchObject({
      status: 422,
    });
    await expect(
      port.createDraftPr({ ...input, branch: "../evil", patch: mk("tests/a.ts", "actual") }),
    ).rejects.toMatchObject({ status: 400 });
    expect(calls.some((c) => c.method === "POST")).toBe(false);
  });
});

describe("createDraftPr creating a file", () => {
  const creation = (name: string) =>
    ["--- /dev/null", `+++ b/${name}`, "@@ -0,0 +1,2 @@", "+one", "+two", ""].join("\n");
  const input = { base: "main", branch: "qa-agent/fix-run1-1", headSha: "base1", title: "t", body: "b" };

  it("refuses a creation patch for a path that already holds content on the base, before writing", async () => {
    const { port, calls } = portWith((req) => {
      if (req.path.startsWith("/git/ref/")) return { object: { sha: "base1" } };
      if (req.path.startsWith("/git/commits/")) return { tree: { sha: "tree1" } };
      if (req.path.startsWith("/contents/tests/a.spec.ts")) {
        return { type: "file", encoding: "base64", content: Buffer.from("existing\n").toString("base64") };
      }
      throw new Error(`unexpected ${req.method} ${req.path}`);
    });
    await expect(port.createDraftPr({ ...input, patch: creation("tests/a.spec.ts") })).rejects.toMatchObject({
      status: 422,
      message: "patch creates a file that already exists",
    });
    expect(calls.some((c) => c.method === "POST")).toBe(false);
  });

  it("still creates a file that does not exist on the base", async () => {
    const { port, calls } = portWith((req) => {
      if (req.path.startsWith("/git/ref/")) return { object: { sha: "base1" } };
      if (req.path.startsWith("/git/commits/")) return { tree: { sha: "tree1" } };
      if (req.path.startsWith("/contents/")) throw new GitHubPortError(404, "Not Found");
      if (req.path === "/git/blobs") return { sha: "blob1" };
      if (req.path === "/git/trees") return { sha: "tree2" };
      if (req.path === "/git/commits") return { sha: "commit2" };
      if (req.path === "/git/refs") return {};
      if (req.path === "/pulls") return { number: 5, html_url: "https://example.test/pull/5" };
      throw new Error(`unexpected ${req.method} ${req.path}`);
    });
    await expect(port.createDraftPr({ ...input, patch: creation("tests/new.spec.ts") })).resolves.toEqual({
      number: 5,
      url: "https://example.test/pull/5",
    });
    expect(calls.find((c) => c.path === "/git/blobs")?.body).toEqual({ content: "one\ntwo\n", encoding: "utf-8" });
  });
});

describe("createDraftPr on a moved branch", () => {
  const patch = ["--- a/tests/a.spec.ts", "+++ b/tests/a.spec.ts", "@@ -1 +1 @@", "-one", "+two", ""].join("\n");
  const input = { base: "feat/x", branch: "qa-agent/fix-run1-1", title: "t", body: "b" };

  it("refuses with 409 when the branch tip is not the proven commit, before writing", async () => {
    const { port, calls } = portWith((req) => {
      if (req.path === "/git/ref/heads/feat/x") return { object: { sha: "moved2" } };
      throw new Error(`unexpected ${req.method} ${req.path}`);
    });
    await expect(port.createDraftPr({ ...input, headSha: "proven1", patch })).rejects.toMatchObject({
      status: 409,
      message: "branch moved since the proven commit",
    });
    expect(calls.some((c) => c.method === "POST")).toBe(false);
  });
});

describe("githubRequest", () => {
  it("defaults to Connect credentials carrying only installationToken", async () => {
    const call = vi.fn(async (_input: { credentials?: Record<string, unknown> }) => ({
      body: { ok: 1 },
      ok: true,
      status: 200,
    }));
    await githubRequest(REPO, { method: "GET", path: "/issues/1" }, { call: call as never });
    const credentials = call.mock.calls[0][0].credentials ?? {};
    expect(typeof credentials.installationToken).toBe("function");
    expect(credentials.privateKey).toBeUndefined();
    expect(credentials.appId).toBeUndefined();
    expect(credentials.webhookSecret).toBeUndefined();
  });

  it("sends repo-scoped paths, the JSON body and the accept header, and returns raw bytes for a non-JSON response", async () => {
    const seen: Array<{ url: string; accept: string | undefined; body: unknown }> = [];
    const fetchStub = async (url: string | URL | Request, init?: RequestInit) => {
      const headers = init?.headers as Record<string, string>;
      seen.push({ url: String(url), accept: headers.accept, body: init?.body });
      return new Response(new Uint8Array([80, 75, 3, 4, 255]), {
        status: 200,
        headers: { "content-type": "application/zip" },
      });
    };
    const out = await githubRequest<Uint8Array>(
      REPO,
      { method: "POST", path: "/x", body: { a: 1 }, accept: "application/vnd.github+json" },
      { credentials: { installationToken: "tok" }, fetch: fetchStub as typeof fetch },
    );
    expect(seen[0].url).toBe("https://api.github.com/repos/acme/shop/x");
    expect(seen[0].accept).toBe("application/vnd.github+json");
    expect(seen[0].body).toBe(JSON.stringify({ a: 1 }));
    expect(Array.from(out)).toEqual([80, 75, 3, 4, 255]);
  });

  it("refuses to follow a next link that leaves the GitHub API origin", async () => {
    const fetchStub = async () =>
      new Response("[]", {
        status: 200,
        headers: {
          "content-type": "application/json",
          link: '<https://evil.example/steal?page=2>; rel="next"',
        },
      });
    await expect(
      githubRequest(
        REPO,
        { method: "GET", path: "/issues" },
        { credentials: { installationToken: "tok" }, fetch: fetchStub as typeof fetch },
      ),
    ).rejects.toBeInstanceOf(GitHubPortError);
  });
});
