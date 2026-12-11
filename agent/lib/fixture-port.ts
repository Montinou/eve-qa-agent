import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fixtureSource } from "./error-source";
import { containsToken } from "./secrets";
import {
  type Author,
  type GitHubPort,
  GitHubPortError,
  type Issue,
  type IssueComment,
  type NotifyPort,
  type Permission,
  type Ports,
  type ProbePort,
} from "./types";

export const FIXTURE_BOT_LOGIN = "qa-agent-fixture[bot]";

const WRITES_FILE = ".writes.json";
const SEGMENT = /^[A-Za-z0-9_.-]+$/;

type PrFixture = {
  headRef: string;
  headSha: string;
  headRepo?: string;
  baseRepo?: string;
  comments: Array<{ id: number; body: string; author: Author }>;
};

// Ids are path segments; a dot-only or separator-bearing id can never leave the fixture dir.
function segment(s: string): string {
  if (!SEGMENT.test(s) || /^\.+$/.test(s)) throw new GitHubPortError(400, "invalid id");
  return s;
}

function num(n: number): number {
  if (!Number.isSafeInteger(n) || n <= 0) throw new GitHubPortError(400, "invalid id");
  return n;
}

function fileSegments(rel: string): string[] {
  const parts = rel.split("/");
  if (parts.some((s) => s === "" || /^\.+$/.test(s) || /[\\\0]/.test(s))) {
    throw new GitHubPortError(400, "invalid path");
  }
  return parts;
}

// Error messages never echo caller input: a token-shaped id must not reach a log through an error.
function readJson<T>(dir: string, rel: string): T {
  const file = join(dir, ...rel.split("/"));
  if (!existsSync(file)) throw new GitHubPortError(404, "fixture not found");
  try {
    return JSON.parse(readFileSync(file, "utf8")) as T;
  } catch {
    throw new GitHubPortError(502, "fixture is not valid JSON");
  }
}

function strings(value: unknown, out: string[] = []): string[] {
  if (typeof value === "string") out.push(value);
  else if (Array.isArray(value)) for (const v of value) strings(v, out);
  else if (value && typeof value === "object") for (const v of Object.values(value)) strings(v, out);
  return out;
}

// The token check runs before anything is appended, so a refused write leaves no trace.
function record(dir: string, op: string, args: Record<string, unknown>): void {
  if (strings(args).some((s) => containsToken(s))) throw new Error("token-shaped value in write");
  const file = join(dir, WRITES_FILE);
  const prior = existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as unknown[]) : [];
  writeFileSync(file, `${JSON.stringify([...prior, { op, ...args }], null, 2)}\n`);
}

export function createFixturePorts(dir: string): Ports {
  let issues: Issue[] | undefined;
  const allIssues = (): Issue[] => (issues ??= readJson<Issue[]>(dir, "issues.json"));

  // Issues and pull requests share one number space, as on GitHub; ids for comments are fixture-local.
  let lastNumber: number | undefined;
  const nextNumber = (): number => {
    lastNumber ??= Math.max(0, ...allIssues().map((i) => i.number));
    lastNumber += 1;
    return lastNumber;
  };
  let lastCommentId = 0;
  const nextCommentId = (): number => {
    lastCommentId += 1;
    return lastCommentId;
  };

  const github: GitHubPort = {
    async getRunReport(runId) {
      return readJson<unknown>(dir, `runs/${segment(runId)}/report.json`);
    },

    async getPullRequest(pr) {
      const fixture = readJson<PrFixture>(dir, `prs/${num(pr)}.json`);
      if (fixture.headRepo !== undefined && fixture.headRepo !== fixture.baseRepo) {
        throw new GitHubPortError(422, "fork PRs not supported");
      }
      return { number: pr, headRef: fixture.headRef, headSha: fixture.headSha };
    },

    async findCommentByMarker(pr, marker, botLogin) {
      const fixture = readJson<PrFixture>(dir, `prs/${num(pr)}.json`);
      const found = fixture.comments.find(
        (c) => c.body.includes(marker) && c.author.login === botLogin && c.author.type === "Bot",
      );
      return found ? { id: found.id, body: found.body, author: found.author } : null;
    },

    async createComment(pr, body) {
      record(dir, "createComment", { pr, body });
      return { id: nextCommentId() };
    },

    async updateComment(id, body) {
      record(dir, "updateComment", { id, body });
    },

    async getFile(path) {
      const file = join(dir, "files", ...fileSegments(path));
      return existsSync(file) ? readFileSync(file, "utf8") : null;
    },

    async getPermission(login) {
      const table = readJson<Record<string, string>>(dir, "permissions.json");
      const level = Object.hasOwn(table, login) ? table[login] : table.default;
      return (level ?? "none") as Permission;
    },

    async botLogin() {
      return FIXTURE_BOT_LOGIN;
    },

    async listIssues(q) {
      const floor = q.since === undefined ? undefined : Date.parse(q.since);
      return allIssues().filter(
        (i) =>
          i.labels.includes(q.label) &&
          i.state === q.state &&
          (floor === undefined || Date.parse(i.updatedAt) >= floor),
      );
    },

    async getIssue(n) {
      const found = allIssues().find((i) => i.number === num(n));
      if (!found) throw new GitHubPortError(404, "issue not found");
      return found;
    },

    async createIssue(i) {
      const existing = allIssues();
      record(dir, "createIssue", { ...i });
      const number = nextNumber();
      const now = new Date().toISOString();
      existing.push({
        number,
        title: i.title,
        body: i.body,
        state: "open",
        labels: [...i.labels],
        author: { login: FIXTURE_BOT_LOGIN, type: "Bot" },
        createdAt: now,
        updatedAt: now,
        closedAt: null,
      });
      return { number };
    },

    async updateIssueBody(n, body) {
      record(dir, "updateIssueBody", { n, body });
    },

    async commentIssue(n, body) {
      record(dir, "commentIssue", { n, body });
      return { id: nextCommentId() };
    },

    async listIssueComments(n, since) {
      const all = readJson<IssueComment[]>(dir, `comments/${num(n)}.json`);
      const floor = since === undefined ? undefined : Date.parse(since);
      return all.filter((c) => floor === undefined || Date.parse(c.createdAt) >= floor);
    },

    async addLabels(n, labels) {
      record(dir, "addLabels", { n, labels });
    },

    async createDraftPr(i) {
      allIssues();
      record(dir, "createDraftPr", { ...i });
      const number = nextNumber();
      return { number, url: `fixture://pull/${number}` };
    },
  };

  // `probes.json` is `{ "<path>": <json> }`; a path with no entry (or no file) throws.
  const probes: ProbePort = {
    async getJson(path) {
      const file = join(dir, "probes.json");
      const table = existsSync(file) ? readJson<Record<string, unknown>>(dir, "probes.json") : {};
      if (!Object.hasOwn(table, path)) throw new Error("fixture probe not found");
      return table[path];
    },
  };

  const notify: NotifyPort = {
    async post(text) {
      record(dir, "notify", { text });
    },
  };

  const errors = existsSync(join(dir, "errors", "events.json")) ? fixtureSource(dir) : null;
  return { github, errors, probes, notify };
}
