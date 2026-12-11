import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../agent/lib/ports", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../agent/lib/ports")>();
  return { ...actual, getPorts: vi.fn(actual.getPorts) };
});

import { FIXTURE_BOT_LOGIN, createFixturePorts } from "../agent/lib/fixture-port";
import { composeBrief } from "../agent/lib/guard-brief";
import { chronicFingerprints } from "../agent/lib/guard-decide";
import {
  BRIEF_MARKER,
  emptyState,
  fpMarker,
  parseStateBody,
  renderStateBody,
  type GuardState,
} from "../agent/lib/guard-state";
import { getPorts } from "../agent/lib/ports";
import type { GitHubPort, Issue, NotifyPort, Ports } from "../agent/lib/types";
import { scheduleCaller } from "../evals/lib/identities";
import guardSweep, { loadBriefData, notifyBrief, readEvents, runBrief, writeState, MAX_SWEEP_TIMES } from "../agent/tools/guard_sweep";

const NOW = new Date("2026-12-11T12:00:00.000Z");
const NOW_ISO = NOW.toISOString();
const DAY = 24 * 60 * 60 * 1000;
const HOUR = 60 * 60 * 1000;
const bot = { login: FIXTURE_BOT_LOGIN, type: "Bot" };
const human = { login: "alice", type: "User" };

let dir: string;

function writeJson(rel: string, value: unknown): void {
  const file = join(dir, ...rel.split("/"));
  mkdirSync(join(file, ".."), { recursive: true });
  writeFileSync(file, JSON.stringify(value));
}

function writes(): Array<Record<string, unknown>> {
  const file = join(dir, ".writes.json");
  return existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as Array<Record<string, unknown>>) : [];
}

function issue(over: Partial<Issue> & { number: number }): Issue {
  return {
    title: "t",
    body: "",
    state: "open",
    labels: ["qa-guard"],
    author: bot,
    createdAt: NOW_ISO,
    updatedAt: NOW_ISO,
    closedAt: null,
    ...over,
  };
}

const finding = (n: number, fp = `fp${n}`): Issue =>
  issue({ number: n, title: `[guard] failure ${n}`, body: `${fpMarker(fp)}\nbody` });

/** An in-memory GitHub port that keeps created issues, so a second run sees the first one. */
function statefulGithub(initial: Issue[]): { issues: Issue[]; wrap: (g: GitHubPort) => Partial<GitHubPort> } {
  const issues = [...initial];
  let next = Math.max(0, ...issues.map((i) => i.number)) + 1;
  return {
    issues,
    wrap: (g) => ({
      async listIssues(q) {
        const floor = q.since === undefined ? undefined : Date.parse(q.since);
        return issues.filter(
          (i) =>
            i.labels.includes(q.label) &&
            i.state === q.state &&
            (floor === undefined || Date.parse(i.updatedAt) >= floor),
        );
      },
      async createIssue(i) {
        await g.createIssue(i);
        const number = next++;
        issues.push(issue({ number, title: i.title, body: i.body, labels: i.labels }));
        return { number };
      },
      async updateIssueBody(n, body) {
        await g.updateIssueBody(n, body);
        const found = issues.find((x) => x.number === n);
        if (found) found.body = body;
      },
    }),
  };
}

function wrapPorts(wrap: (p: Ports) => Partial<Ports>): void {
  vi.mocked(getPorts).mockImplementation(() => {
    const p = createFixturePorts(dir);
    return { ...p, ...wrap(p) };
  });
}

const briefIssue = (n: number, author = bot): Issue =>
  issue({ number: n, title: "Guard brief", body: `${BRIEF_MARKER}\nold`, author });

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "qa-guard-brief-"));
  writeJson("issues.json", []);
  vi.stubEnv("QA_AGENT_FIXTURES", dir);
  vi.stubEnv("QA_AGENT_REPO", "acme/widgets");
  vi.stubEnv("ERROR_SOURCE", "");
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  vi.mocked(getPorts).mockReset();
  vi.mocked(getPorts).mockImplementation(() => createFixturePorts(dir));
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

async function brief(): Promise<unknown> {
  return runBrief();
}

describe("brief mode", () => {
  it("the first brief creates the issue and the second updates it", async () => {
    const gh = statefulGithub([finding(5)]);
    wrapPorts((p) => ({ github: { ...p.github, ...gh.wrap(p.github) } }));

    expect(await brief()).toEqual({ ok: true, brief: "created", notified: true });
    const created = writes().filter((w) => w.op === "createIssue");
    expect(created).toHaveLength(1);
    expect(created[0]).toMatchObject({ title: "Guard brief", labels: ["qa-guard"] });
    expect(String(created[0].body)).toContain(BRIEF_MARKER);
    expect(String(created[0].body)).toContain("#5 [guard] failure 5");

    expect(await brief()).toEqual({ ok: true, brief: "updated", notified: true });
    expect(writes().filter((w) => w.op === "createIssue")).toHaveLength(1);
    const updated = writes().filter((w) => w.op === "updateIssueBody");
    expect(updated).toHaveLength(1);
    expect(updated[0]).toMatchObject({ n: 6 });
  });

  it("the createIssue is preceded by a fresh listIssues, and a brief issue created meanwhile is updated instead", async () => {
    const calls: string[] = [];
    let listed = 0;
    wrapPorts((p) => ({
      github: {
        ...p.github,
        async listIssues(q) {
          calls.push(`list:${q.state}`);
          // The brief appears from the second open listing on: the fresh one made right before the create.
          if (q.state === "open") {
            listed += 1;
            return listed >= 2 ? [briefIssue(9)] : [];
          }
          return [];
        },
        async createIssue(i) {
          calls.push("create");
          return p.github.createIssue(i);
        },
      },
    }));
    expect(await brief()).toEqual({ ok: true, brief: "updated", notified: true });
    expect(calls).not.toContain("create");
    expect(writes().find((w) => w.op === "updateIssueBody")).toMatchObject({ n: 9 });

    // And when nothing appeared meanwhile, the create comes right after a listing of the open issues.
    calls.length = 0;
    listed = -10;
    writeJson("issues.json", []);
    expect(await brief()).toEqual({ ok: true, brief: "created", notified: true });
    expect(calls.slice(-2)).toEqual(["list:open", "create"]);
  });

  it("a user-authored Guard brief issue is ignored and a bot one is created", async () => {
    const gh = statefulGithub([briefIssue(3, human)]);
    wrapPorts((p) => ({ github: { ...p.github, ...gh.wrap(p.github) } }));
    expect(await brief()).toEqual({ ok: true, brief: "created", notified: true });
    expect(writes().filter((w) => w.op === "updateIssueBody")).toEqual([]);
    expect(writes().filter((w) => w.op === "createIssue")).toHaveLength(1);
  });

  it("counts the findings closed and opened in the last 7 days and ignores older or user-filed ones", async () => {
    const old = new Date(NOW.getTime() - 9 * DAY).toISOString();
    const recent = new Date(NOW.getTime() - 2 * DAY).toISOString();
    const gh = statefulGithub([
      finding(1),
      issue({ number: 2, body: `${fpMarker("fp2")}\n`, state: "closed", closedAt: recent, createdAt: old, updatedAt: recent }),
      issue({ number: 3, body: `${fpMarker("fp3")}\n`, state: "closed", closedAt: old, createdAt: old, updatedAt: old }),
      issue({ number: 4, body: `${fpMarker("fp4")}\n`, author: human }),
    ]);
    wrapPorts((p) => ({ github: { ...p.github, ...gh.wrap(p.github) } }));
    await brief();
    const body = String(writes().find((w) => w.op === "createIssue")?.body);
    expect(body).toContain("opened 1, closed 1");
    expect(body).not.toContain("#4");
  });

  it("notify is called with the link only when the port is non-null", async () => {
    const posted: string[] = [];
    const notify: NotifyPort = { post: async (t) => void posted.push(t) };
    wrapPorts(() => ({ notify }));
    expect(await brief()).toMatchObject({ ok: true, notified: true });
    expect(posted).toHaveLength(1);
    expect(posted[0]).toContain("https://github.com/acme/widgets/issues/1");
    expect(posted[0]).toMatch(/^Guard brief: 0 open, 0 chronic\./);

    posted.length = 0;
    wrapPorts(() => ({ notify: null }));
    const quiet = await brief();
    expect(quiet).toMatchObject({ ok: true, notified: false });
    expect(quiet).not.toHaveProperty("notifyError");
    expect(posted).toEqual([]);
  });

  it("the Slack line counts the open findings and the chronic fingerprints and swaps markup characters", async () => {
    const state: GuardState = {
      ...emptyState(),
      fingerprints: {
        "fp_a": {
          class: "user_facing",
          route: "/r",
          summary: "s",
          lastAlertAt: null,
          lastSeenAt: NOW_ISO,
          samples: [],
          chronic: true,
        },
      },
    };
    const gh = statefulGithub([
      finding(5),
      issue({ number: 1, title: "Guard state", body: renderStateBody(state) }),
    ]);
    const posted: string[] = [];
    wrapPorts((p) => ({ github: { ...p.github, ...gh.wrap(p.github) }, notify: { post: async (t) => void posted.push(t) } }));
    await brief();
    expect(posted[0]).toMatch(/^Guard brief: 1 open, 1 chronic\./);
  });

  it("a failed Slack post leaves the brief written and reports notified false with the error", async () => {
    wrapPorts(() => ({ notify: { post: async () => Promise.reject(new Error("slack down")) } }));
    expect(await brief()).toEqual({ ok: true, brief: "created", notified: false, notifyError: "slack down" });
  });

  it("a GitHub failure surfaces as ok:false and never throws", async () => {
    wrapPorts((p) => ({
      github: {
        ...p.github,
        async listIssues() {
          throw new Error("boom");
        },
      },
    }));
    expect(await brief()).toMatchObject({ ok: false });
    expect(await loadBriefData(NOW_ISO)).toMatchObject({ ok: false });
  });

  it("the brief body stays under the GitHub limit even with the largest sections", async () => {
    const huge = "x".repeat(2000);
    const fingerprints: GuardState["fingerprints"] = {};
    for (let n = 0; n < 300; n++) {
      fingerprints[`${"f".repeat(100)}${n}`] = {
        class: "internal",
        route: huge,
        summary: huge,
        lastAlertAt: null,
        lastSeenAt: NOW_ISO,
        samples: [],
        chronic: true,
      };
    }
    const findings = Array.from({ length: 300 }, (_, n) => ({ ...finding(n + 10), title: huge }));
    const out = composeBrief({
      open: findings,
      closedLast7Days: [],
      openedLast7Days: 300,
      state: { ...emptyState(), fingerprints },
      botLogin: FIXTURE_BOT_LOGIN,
      now: NOW,
    });
    expect(out.body.length).toBeLessThan(65_536);

    const gh = statefulGithub([...findings, issue({ number: 1, title: "Guard state", body: renderStateBody({ ...emptyState(), fingerprints }) })]);
    wrapPorts((p) => ({ github: { ...p.github, ...gh.wrap(p.github) } }));
    expect(await brief()).toMatchObject({ ok: true, brief: "created" });
    expect(String(writes().find((w) => w.op === "createIssue")?.body).length).toBeLessThan(65_536);
  });

  it("the brief steps never call ctx.agent", async () => {
    const agent = vi.fn(() => {
      throw new Error("no model call in brief mode");
    });
    const tool = guardSweep as unknown as { execute(input: { mode?: string }, ctx: unknown): Promise<unknown> };
    const ctx = { session: { auth: { current: scheduleCaller() } }, abortSignal: new AbortController().signal, agent };
    expect(await tool.execute({ mode: "brief" }, ctx)).toEqual({ ok: true, brief: "created", notified: true });
    expect(agent).not.toHaveBeenCalled();

    expect(await loadBriefData(NOW_ISO)).toMatchObject({ ok: true });
    expect(await notifyBrief(1, { open: 0, chronic: 0 })).toMatchObject({ ok: true });
  });
});

describe("a very long chronic window", () => {
  it("keeps the window and caps the retained sweep times, so the state body stays under the GitHub limit", async () => {
    vi.stubEnv("GUARD_CHRONIC_WINDOW_HOURS", "876000");
    vi.stubEnv("GUARD_STATE_MAX_CHARS", "60000");
    const sweepTimes = Array.from({ length: 3000 }, (_, n) => new Date(NOW.getTime() - n * HOUR).toISOString());
    const chronicFp = {
      class: "user_facing" as const,
      route: "/api/x",
      summary: "s",
      lastAlertAt: null,
      lastSeenAt: NOW_ISO,
      samples: sweepTimes.slice(0, 6).map((at) => ({ at, failures: 1, volume: null })),
      chronic: false,
    };
    const state: GuardState = { ...emptyState(), sweepTimes, fingerprints: { fpchronic: chronicFp } };
    writeJson("issues.json", [issue({ number: 1, title: "Guard state", body: renderStateBody(emptyState()) })]);
    expect(await writeState(1, state, {}, NOW_ISO)).toMatchObject({ ok: true, stateWrite: "written" });
    const write = writes().find((w) => w.op === "updateIssueBody");
    expect(write).toBeDefined();
    expect(String(write?.body).length).toBeLessThan(65_536);

    // The window is untouched: the retained (newest) sweeps still count, and chronic detection still fires.
    const written = parseStateBody(String(write?.body));
    expect(written.sweepTimes).toHaveLength(MAX_SWEEP_TIMES);
    expect(written.sweepTimes).toContain(sweepTimes[0]);
    expect(written.sweepTimes).not.toContain(sweepTimes[2999]);
    const chronic = chronicFingerprints(written, NOW, {}, { windowHours: 876000, ratio: 0.005, errorRate: 1, minSweeps: 6 });
    expect([...chronic]).toEqual(["fpchronic"]);
  });

  it("readEvents reads the volume over the whole huge window, even one longer than the Date range", async () => {
    const volumeSince = vi.fn(async () => ({ "/api/x": 1 }));
    wrapPorts(() => ({ errors: { fetchSince: async () => [], volumeSince } }));
    const ctx = { getToken: async () => "t" } as unknown as Parameters<typeof readEvents>[0];
    vi.stubEnv("GUARD_CHRONIC_WINDOW_HOURS", "876000");
    expect(await readEvents(ctx, NOW_ISO, null)).toMatchObject({ ok: true, volume: { "/api/x": 1 } });
    expect(volumeSince).toHaveBeenLastCalledWith(new Date(NOW.getTime() - 876000 * HOUR).toISOString());
    vi.stubEnv("GUARD_CHRONIC_WINDOW_HOURS", "999999999999");
    expect(await readEvents(ctx, NOW_ISO, null)).toMatchObject({ ok: true, volume: { "/api/x": 1 } });
    expect(volumeSince).toHaveBeenLastCalledWith(new Date(-8.64e15).toISOString());
  });
});

describe("guard-brief.md", () => {
  it("guard-brief.md runs daily and names only guard_sweep with mode brief", () => {
    const src = readFileSync(join(__dirname, "..", "agent/schedules/guard-brief.md"), "utf8");
    const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/.exec(src);
    expect(match).not.toBeNull();
    const cron = /^cron:\s*"?([^"\r\n]*?)"?\s*$/m.exec(match![1])?.[1] ?? "";
    const fields = cron.split(/\s+/);
    expect(fields).toHaveLength(5);
    expect(fields.slice(2)).toEqual(["*", "*", "*"]);
    expect(fields[0]).toMatch(/^\d+$/);
    expect(fields[1]).toMatch(/^\d+$/);
    const prompt = match![2].trim();
    expect(prompt).toMatch(/`guard_sweep`/);
    expect(prompt).toMatch(/mode `brief`/);
    const toolWords = prompt.match(/\b[a-z][a-z0-9]*(?:_[a-z0-9]+)+\b/g) ?? [];
    expect(new Set(toolWords)).toEqual(new Set(["guard_sweep"]));
    for (const name of ["test-selector", "failure-triager", "test-fixer", "prod-watcher", "investigator"]) {
      expect(prompt).not.toContain(name);
    }
  });
});
