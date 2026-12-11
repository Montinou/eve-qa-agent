import { connectGitHubCredentials } from "@vercel/connect/eve";
import { applyPatch, parsePatch } from "diff";
import { unzipSync } from "fflate";
import { getConfig } from "./config";
import { githubRequest } from "./github";
import {
  type Author,
  type GitHubPort,
  GitHubPortError,
  type Issue,
  type IssueComment,
  type Permission,
} from "./types";

const REPORT_ARTIFACT = "playwright-report-json";
const MAX_REPORT_BYTES = 50 * 1024 * 1024;
const PAGE_SIZE = "100";

export type GitHubPortDeps = {
  request?: typeof githubRequest;
  /** `owner/repo`; defaults to `QA_AGENT_REPO`. */
  repo?: string;
  appSlug?: () => Promise<string>;
};

type RawUser = { login?: string; type?: string } | null | undefined;
type RawIssue = {
  number: number;
  title: string;
  body: string | null;
  state: "open" | "closed";
  labels?: Array<string | { name: string }>;
  user?: RawUser;
  created_at: string;
  updated_at: string;
  closed_at: string | null;
  pull_request?: unknown;
};
type RawComment = { id: number; body: string | null; user?: RawUser; created_at: string };
type RawContent = { type?: string; encoding?: string; content?: string };

const author = (u: RawUser): Author => ({ login: u?.login ?? "ghost", type: u?.type ?? "User" });

function mapIssue(r: RawIssue): Issue {
  return {
    number: r.number,
    title: r.title,
    body: r.body ?? "",
    state: r.state,
    labels: (r.labels ?? []).map((l) => (typeof l === "string" ? l : l.name)),
    author: author(r.user),
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    closedAt: r.closed_at,
  };
}

const mapComment = (r: RawComment): IssueComment => ({
  id: r.id,
  body: r.body ?? "",
  author: author(r.user),
  createdAt: r.created_at,
});

function id(n: number): number {
  if (!Number.isSafeInteger(n) || n <= 0) throw new GitHubPortError(400, "invalid id");
  return n;
}

function runNumber(runId: string): number {
  if (typeof runId !== "string" || !/^[1-9]\d{0,15}$/.test(runId)) {
    throw new GitHubPortError(400, "invalid id");
  }
  return id(Number(runId));
}

const query = (q: Record<string, string | undefined>): string =>
  new URLSearchParams(Object.entries(q).filter((e): e is [string, string] => e[1] !== undefined)).toString();

/** Splits a repository path into encoded segments; null for empty, dot, `.git`, backslash or NUL segments. */
function contentPath(path: string): string | null {
  const segments = path.split("/");
  const bad = (s: string) => s === "" || s === "." || s === ".." || s.toLowerCase() === ".git" || /[\\\0]/.test(s);
  return segments.some(bad) ? null : segments.map(encodeURIComponent).join("/");
}

function refName(name: string): string {
  const ok =
    /^[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$/.test(name) &&
    !name.includes("..") &&
    !name.includes("//") &&
    !name.endsWith("/");
  if (!ok) throw new GitHubPortError(400, "invalid branch");
  return name;
}

function parseRepo(raw: string | undefined): { owner: string; repo: string } {
  const m = /^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)$/.exec(raw ?? "");
  if (m) return { owner: m[1], repo: m[2] };
  if (raw === undefined) {
    const configured = getConfig().repo;
    if (configured) return configured;
  }
  throw new GitHubPortError(500, "QA_AGENT_REPO is not set");
}

async function connectAppSlug(): Promise<string> {
  const credentials = connectGitHubCredentials(getConfig().githubConnector);
  const slug = typeof credentials.appSlug === "function" ? await credentials.appSlug() : credentials.appSlug;
  if (!slug) throw new GitHubPortError(500, "GitHub App slug is not available");
  return slug;
}

const PERMISSIONS: Record<string, Permission> = {
  admin: "admin",
  maintain: "write",
  write: "write",
  triage: "read",
  read: "read",
};

export function createGitHubPort(deps: GitHubPortDeps = {}): GitHubPort {
  const request = deps.request ?? githubRequest;
  const send = <T>(r: Parameters<typeof githubRequest>[1]): Promise<T> =>
    request<T>(parseRepo(deps.repo), r);
  const getJson = <T>(path: string) => send<T>({ method: "GET", path });
  let slug: Promise<string> | undefined;

  async function getFile(path: string, ref?: string): Promise<string | null> {
    const encoded = contentPath(path);
    if (encoded === null) throw new GitHubPortError(400, "invalid path");
    let raw: RawContent | RawContent[];
    try {
      raw = await getJson<RawContent | RawContent[]>(`/contents/${encoded}?${query({ ref })}`);
    } catch (e) {
      if (e instanceof GitHubPortError && e.status === 404) return null;
      throw e;
    }
    if (Array.isArray(raw) || raw.type !== "file") return null;
    if (raw.encoding !== "base64" || raw.content === undefined) {
      throw new GitHubPortError(413, "file is too large to read");
    }
    return Buffer.from(raw.content, "base64").toString("utf8");
  }

  async function comments(n: number, since?: string): Promise<IssueComment[]> {
    const raw = await getJson<RawComment[]>(
      `/issues/${id(n)}/comments?${query({ per_page: PAGE_SIZE, since })}`,
    );
    return raw.map(mapComment);
  }

  async function postComment(n: number, body: string): Promise<{ id: number }> {
    const created = await send<{ id: number }>({ method: "POST", path: `/issues/${id(n)}/comments`, body: { body } });
    return { id: created.id };
  }

  return {
    async getRunReport(runId) {
      const run = runNumber(runId);
      const { artifacts } = await getJson<{ artifacts: Array<{ id: number; name: string; expired: boolean }> }>(
        `/actions/runs/${run}/artifacts?${query({ per_page: PAGE_SIZE })}`,
      );
      const artifact = artifacts.find((a) => a.name === REPORT_ARTIFACT && !a.expired);
      if (!artifact) throw new GitHubPortError(404, `artifact ${REPORT_ARTIFACT} not found`);
      const zip = await getJson<unknown>(`/actions/artifacts/${id(artifact.id)}/zip`);
      if (!(zip instanceof Uint8Array)) throw new GitHubPortError(502, "artifact download returned no bytes");
      let files: Record<string, Uint8Array>;
      try {
        files = unzipSync(zip, { filter: (f) => f.name === "report.json" && f.originalSize <= MAX_REPORT_BYTES });
      } catch {
        throw new GitHubPortError(502, "artifact is not a valid zip");
      }
      const report = files["report.json"];
      if (!report) throw new GitHubPortError(404, "report.json not found in artifact");
      try {
        return JSON.parse(new TextDecoder().decode(report)) as unknown;
      } catch {
        throw new GitHubPortError(502, "report.json is not valid JSON");
      }
    },

    async getPullRequest(pr) {
      const raw = await getJson<{
        number: number;
        head: { ref: string; sha: string; repo: { full_name: string } | null };
        base: { repo: { full_name: string } | null };
      }>(`/pulls/${id(pr)}`);
      const headRepo = raw.head.repo?.full_name;
      if (!headRepo || headRepo !== raw.base.repo?.full_name) {
        throw new GitHubPortError(422, "fork PRs not supported");
      }
      return { number: raw.number, headRef: raw.head.ref, headSha: raw.head.sha };
    },

    async findCommentByMarker(pr, marker, botLogin) {
      const found = (await comments(pr)).find(
        (c) => c.body.includes(marker) && c.author.login === botLogin && c.author.type === "Bot",
      );
      return found ? { id: found.id, body: found.body, author: found.author } : null;
    },

    createComment: postComment,

    async updateComment(commentId, body) {
      await send({ method: "PATCH", path: `/issues/comments/${id(commentId)}`, body: { body } });
    },

    getFile,

    async getPermission(login) {
      if (!/^[A-Za-z0-9][A-Za-z0-9-]{0,38}(\[bot\])?$/.test(login)) throw new GitHubPortError(400, "invalid login");
      const raw = await getJson<{ permission?: string }>(`/collaborators/${encodeURIComponent(login)}/permission`);
      return PERMISSIONS[raw.permission ?? ""] ?? "none";
    },

    botLogin() {
      slug ??= (deps.appSlug ?? connectAppSlug)().catch((e: unknown) => {
        slug = undefined;
        throw e;
      });
      return slug.then((s) => `${s}[bot]`);
    },

    async listIssues(q) {
      const raw = await getJson<RawIssue[]>(
        `/issues?${query({ labels: q.label, state: q.state, since: q.since, per_page: PAGE_SIZE })}`,
      );
      return raw.filter((i) => i.pull_request === undefined).map(mapIssue);
    },

    async getIssue(n) {
      return mapIssue(await getJson<RawIssue>(`/issues/${id(n)}`));
    },

    async createIssue(i) {
      const created = await send<{ number: number }>({
        method: "POST",
        path: "/issues",
        body: { title: i.title, body: i.body, labels: i.labels },
      });
      return { number: created.number };
    },

    async updateIssueBody(n, body) {
      await send({ method: "PATCH", path: `/issues/${id(n)}`, body: { body } });
    },

    commentIssue: postComment,

    listIssueComments: comments,

    async addLabels(n, labels) {
      await send({ method: "POST", path: `/issues/${id(n)}/labels`, body: { labels } });
    },

    async createDraftPr(i) {
      const base = refName(i.base);
      const branch = refName(i.branch);
      let patches: ReturnType<typeof parsePatch>;
      try {
        patches = parsePatch(i.patch);
      } catch {
        throw new GitHubPortError(422, "patch does not parse");
      }
      const bare = (name: string | undefined) => (name ?? "").replace(/^[ab]\//, "");
      const targets = patches.map((p) => ({ p, from: p.oldFileName, to: bare(p.newFileName) }));
      if (targets.length === 0 || targets.some((t) => t.p.hunks.length === 0)) {
        throw new GitHubPortError(422, "patch has no changes");
      }
      for (const t of targets) {
        const created = t.from === "/dev/null";
        if (t.p.newFileName === "/dev/null" || (!created && bare(t.from) !== t.to) || contentPath(t.to) === null) {
          throw new GitHubPortError(422, "patch touches an unsupported path");
        }
      }
      const baseSha = (await getJson<{ object: { sha: string } }>(`/git/ref/heads/${base}`)).object.sha;
      // The proof is bound to i.headSha; a patch built on any other tip was never run.
      if (baseSha !== i.headSha) throw new GitHubPortError(409, "branch moved since the proven commit");
      const treeSha = (await getJson<{ tree: { sha: string } }>(`/git/commits/${baseSha}`)).tree.sha;
      const files: Array<{ path: string; content: string }> = [];
      for (const t of targets) {
        const created = t.from === "/dev/null";
        const existing = await getFile(t.to, baseSha);
        // A creation must not replace a file the base already holds, whatever its content.
        if (created && existing !== null) {
          throw new GitHubPortError(422, "patch creates a file that already exists");
        }
        const current = created ? "" : existing;
        const next = current === null ? false : applyPatch(current, t.p);
        if (next === false) throw new GitHubPortError(422, "patch does not apply");
        files.push({ path: t.to, content: next });
      }
      const tree: Array<{ path: string; mode: "100644"; type: "blob"; sha: string }> = [];
      for (const f of files) {
        const blob = await send<{ sha: string }>({
          method: "POST",
          path: "/git/blobs",
          body: { content: f.content, encoding: "utf-8" },
        });
        tree.push({ path: f.path, mode: "100644", type: "blob", sha: blob.sha });
      }
      const newTree = await send<{ sha: string }>({
        method: "POST",
        path: "/git/trees",
        body: { base_tree: treeSha, tree },
      });
      const commit = await send<{ sha: string }>({
        method: "POST",
        path: "/git/commits",
        body: { message: i.title, tree: newTree.sha, parents: [baseSha] },
      });
      await send({ method: "POST", path: "/git/refs", body: { ref: `refs/heads/${branch}`, sha: commit.sha } });
      const pr = await send<{ number: number; html_url: string }>({
        method: "POST",
        path: "/pulls",
        body: { title: i.title, body: i.body, head: branch, base, draft: true },
      });
      return { number: pr.number, url: pr.html_url };
    },
  };
}
