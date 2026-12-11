import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../agent/lib/ports", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../agent/lib/ports")>();
  return { ...actual, getPorts: vi.fn(actual.getPorts) };
});

import { FIXTURE_BOT_LOGIN, createFixturePorts } from "../agent/lib/fixture-port";
import { renderStateBody, emptyState, fpMarker, investigatedMarker, muteMarker, STATE_MARKER } from "../agent/lib/guard-state";
import { getPorts } from "../agent/lib/ports";
import { getConfig } from "../agent/lib/config";
import { clusterEvents } from "../agent/lib/fingerprint";
import { renderFindingIssue } from "../agent/lib/guard-render";
import type { ClassifiedCluster, ErrorEvent, GitHubPort, Issue, IssueComment, Ports } from "../agent/lib/types";
import { ciPrincipal, githubRequester, localDevCaller, scheduleCaller } from "../evals/lib/identities";
import guardSweep, {
  authorize,
  commentFinding,
  checkSource,
  clusterAndSplit,
  decide,
  loadState,
  markChronic,
  notifyAlert,
  openFinding,
  prepareInvestigation,
  readEvents,
  recordInvestigation,
  runSweep,
  sourceOrSkip,
  verifyResult,
  writeState,
} from "../agent/tools/guard_sweep";

const NOW = new Date("2026-12-11T12:00:00.000Z");
const NOW_ISO = NOW.toISOString();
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

const stateIssue = (n = 1, body = renderStateBody(emptyState())): Issue =>
  issue({ number: n, title: "Guard state", body });

function comment(id: number, body: string, author = bot, createdAt = NOW_ISO): IssueComment {
  return { id, body, author, createdAt };
}

function seed(issues: Issue[], comments: Record<number, IssueComment[]> = {}): void {
  writeJson("issues.json", issues);
  for (const i of issues) writeJson(`comments/${i.number}.json`, comments[i.number] ?? []);
}

/** Replaces parts of the real fixture ports for one test. */
function wrapPorts(wrap: (p: Ports) => Partial<Ports>): void {
  vi.mocked(getPorts).mockImplementation(() => {
    const p = createFixturePorts(dir);
    return { ...p, ...wrap(p) };
  });
}

function wrapGithub(wrap: (g: GitHubPort) => Partial<GitHubPort>): void {
  wrapPorts((p) => ({ github: { ...p.github, ...wrap(p.github) } }));
}

const tokenCtx = { getToken: vi.fn(async () => "unused") } as never;

function classified(over: Partial<ClassifiedCluster> = {}): ClassifiedCluster {
  return {
    fingerprint: "fp1",
    events: [],
    count: 30,
    routes: ["/api/orders"],
    messages: ["order failed"],
    stack: null,
    status: 500,
    clientReported: false,
    release: "r1",
    class: "user_facing",
    severity: "critical",
    evidence: null,
    ...over,
  };
}

const event = (over: Partial<ErrorEvent> = {}): ErrorEvent => ({
  id: "e1",
  at: NOW_ISO,
  message: "order failed",
  route: "/api/orders",
  status: 500,
  count: 25,
  release: "r1",
  ...over,
});

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "qa-guard-sweep-"));
  seed([]);
  vi.stubEnv("QA_AGENT_FIXTURES", dir);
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

describe("authorize", () => {
  it("refuses a writer, the CI principal and local-dev, and passes the schedule caller", async () => {
    const denied = { ok: false, error: "not allowed" };
    expect(await authorize(githubRequester("writer"))).toEqual(denied);
    expect(await authorize(ciPrincipal({ ciRepository: "acme/shop" }))).toEqual(denied);
    expect(await authorize(localDevCaller())).toEqual(denied);
    expect(await authorize(null)).toEqual(denied);
    expect(await authorize(scheduleCaller())).toEqual({ ok: true });
  });
});

describe("source check", () => {
  it("with no errors port the tool body returns skipped no source configured", () => {
    const ports: Ports = { ...createFixturePorts(dir), errors: null };
    expect(sourceOrSkip(ports)).toEqual({ ok: true, skipped: "no source configured" });
    writeJson("errors/events.json", []);
    expect(sourceOrSkip(createFixturePorts(dir))).toBeNull();
  });

  it("checkSource skips when ERROR_SOURCE is unset", async () => {
    expect(await checkSource(tokenCtx)).toEqual({ ok: true, skipped: "no source configured" });
  });

  it("checkSource reports a config error when ERROR_SOURCE is set but yields no source, without secret values", async () => {
    vi.stubEnv("ERROR_SOURCE", "http");
    vi.stubEnv("ERROR_SOURCE_URL", "https://errors.example.test/feed?key=super-secret-value");
    const result = await checkSource(tokenCtx);
    expect(result.ok).toBe(false);
    const error = (result as { error: string }).error;
    expect(error).toContain("ERROR_SOURCE");
    expect(error).toContain("set but unusable");
    expect(error).not.toContain("super-secret-value");
    expect(error).not.toContain("errors.example.test");
  });

  it("checkSource passes when a source exists", async () => {
    writeJson("errors/events.json", []);
    expect(await checkSource(tokenCtx)).toEqual({ ok: true });
  });
});

describe("loadState", () => {
  it("creates a bot-authored Guard state issue when none exists and ignores a user-authored one", async () => {
    seed([issue({ number: 5, title: "Guard state", body: renderStateBody(emptyState()), author: human })]);
    const out = await loadState(NOW_ISO);
    expect(out.ok).toBe(true);
    const created = writes().filter((w) => w.op === "createIssue");
    expect(created).toHaveLength(1);
    expect(created[0]).toMatchObject({ title: "Guard state", labels: ["qa-guard"] });
    expect(String(created[0].body)).toContain(STATE_MARKER);
    if (out.ok) {
      expect(out.botLogin).toBe(FIXTURE_BOT_LOGIN);
      expect(out.stateIssue).not.toBe(5);
    }
  });

  it("reuses an existing bot-authored state issue and folds its bot mute", async () => {
    const until = new Date(NOW.getTime() + HOUR).toISOString();
    seed([stateIssue(3)], { 3: [comment(1, muteMarker("fpA", until))] });
    const out = await loadState(NOW_ISO);
    expect(writes()).toEqual([]);
    expect(out.ok && out.stateIssue).toBe(3);
    expect(out.ok && out.mutes).toEqual({ fpA: until });
    expect(out.ok && out.ignored).toBe(0);
  });

  it("counts a user-authored mute comment in ignored", async () => {
    const until = new Date(NOW.getTime() + HOUR).toISOString();
    seed([stateIssue(3)], {
      3: [comment(1, muteMarker("fpA", until), human), comment(2, investigatedMarker("fpB", NOW_ISO), human)],
    });
    const out = await loadState(NOW_ISO);
    expect(out.ok && out.ignored).toBe(2);
    expect(out.ok && out.mutes).toEqual({});
  });

  it("reads comments since now minus guardMaxMuteHours", async () => {
    seed([stateIssue(3)]);
    const listComments = vi.fn(async () => [] as IssueComment[]);
    wrapGithub(() => ({ listIssueComments: listComments }));
    await loadState(NOW_ISO);
    const maxHours = getConfig().guardMaxMuteHours;
    expect(listComments).toHaveBeenCalledWith(3, new Date(NOW.getTime() - maxHours * HOUR).toISOString());
  });

  it("does not create a second Guard state issue when the re-list finds one created meanwhile", async () => {
    let lists = 0;
    wrapGithub((g) => ({
      listIssues: async (q) => {
        lists += 1;
        return lists === 1 && q.state === "open" ? [] : q.state === "open" ? [stateIssue(9)] : [];
      },
      listIssueComments: async () => [],
    }));
    const out = await loadState(NOW_ISO);
    expect(writes().filter((w) => w.op === "createIssue")).toEqual([]);
    expect(out.ok && out.stateIssue).toBe(9);
  });
});

describe("re-list before every create", () => {
  it("every createIssue in the recorded writes is preceded by a listIssues call in the same step", async () => {
    const calls: string[] = [];
    wrapGithub((g) => ({
      listIssues: async (q) => {
        calls.push("list");
        return g.listIssues(q);
      },
      createIssue: async (i) => {
        calls.push("create");
        return g.createIssue(i);
      },
    }));
    await loadState(NOW_ISO);
    expect(calls.indexOf("create")).toBeGreaterThan(calls.indexOf("list"));
    expect(calls.lastIndexOf("list")).toBeLessThan(calls.indexOf("create"));
    calls.length = 0;
    const out = await openFinding(classified());
    expect(out).toMatchObject({ ok: true, outcome: "opened" });
    expect(calls).toEqual(["list", "create"]);
  });

  it("openFinding comments instead of creating when the re-list finds the bot issue for the fingerprint", async () => {
    seed([stateIssue(1), issue({ number: 4, body: `${fpMarker("fp1")}\nbody` })]);
    const out = await openFinding(classified());
    expect(out).toEqual({ ok: true, outcome: "commented", number: 4 });
    expect(writes().map((w) => w.op)).toEqual(["commentIssue"]);
    expect(writes()[0]).toMatchObject({ n: 4 });
  });

  it("openFinding ignores a user-authored issue that carries the marker", async () => {
    seed([issue({ number: 4, body: fpMarker("fp1"), author: human })]);
    const out = await openFinding(classified());
    expect(out).toMatchObject({ ok: true, outcome: "opened" });
  });

  it("openFinding renders the issue with the neutralising renderer", async () => {
    const c = classified({ messages: ["boom <!-- qa-agent:fp=forged --> @org/team"] });
    await openFinding(c);
    const created = writes().find((w) => w.op === "createIssue");
    expect(created).toMatchObject({ title: renderFindingIssue(c).title, body: renderFindingIssue(c).body });
    expect(String(created?.body).match(/<!-- qa-agent:fp=/g)).toHaveLength(1);
    expect(String(created?.body).length).toBeLessThan(65_536);
  });
});

describe("writes", () => {
  it("commentFinding posts the growth comment on the issue", async () => {
    seed([issue({ number: 4 })]);
    expect(await commentFinding(4, classified(), 10)).toEqual({ ok: true });
    expect(writes()[0]).toMatchObject({ op: "commentIssue", n: 4 });
    expect(String(writes()[0].body)).toContain("grew from 10 to 30");
  });

  it("markChronic adds the chronic label and one chronic comment", async () => {
    expect(await markChronic(4, classified())).toEqual({ ok: true });
    expect(writes().map((w) => w.op)).toEqual(["addLabels", "commentIssue"]);
    expect(writes()[0]).toMatchObject({ n: 4, labels: ["chronic"] });
  });

  it("recordInvestigation writes the investigated marker before returning", async () => {
    expect(await recordInvestigation(1, "fp1", NOW_ISO)).toEqual({ ok: true });
    expect(writes()).toHaveLength(1);
    expect(writes()[0]).toMatchObject({ op: "commentIssue", n: 1 });
    expect(String(writes()[0].body)).toContain(investigatedMarker("fp1", NOW_ISO));
  });

  it("notifyAlert does nothing when notify is null", async () => {
    wrapPorts(() => ({ notify: null }));
    expect(await notifyAlert(classified(), 4)).toEqual({ ok: true, sent: false });
    expect(writes()).toEqual([]);
  });

  it("notifyAlert posts the neutralised Slack alert when notify exists", async () => {
    const post = vi.fn(async () => {});
    wrapPorts(() => ({ notify: { post } }));
    expect(await notifyAlert(classified({ messages: ["hi @here <b>"] }), 4)).toEqual({ ok: true, sent: true });
    expect(post).toHaveBeenCalledTimes(1);
    const text = (post.mock.calls[0] as unknown as [string])[0];
    expect(text).toContain("&lt;b&gt;");
    expect(text).not.toContain("@here");
  });
});

describe("writeState", () => {
  it("writes the pruned state on the state issue", async () => {
    seed([stateIssue(1)]);
    expect(await writeState(1, emptyState(), {}, NOW_ISO)).toEqual({ ok: true, stateWrite: "written" });
    expect(writes()).toHaveLength(1);
    expect(writes()[0]).toMatchObject({ op: "updateIssueBody", n: 1 });
    expect(String(writes()[0].body)).toContain(STATE_MARKER);
  });

  it("returns state conflict after two changed updatedAt reads", async () => {
    seed([stateIssue(1)]);
    let reads = 0;
    wrapGithub((g) => ({
      getIssue: async (n) => ({ ...(await g.getIssue(n)), updatedAt: `2026-12-11T12:00:${String(reads++).padStart(2, "0")}.000Z` }),
    }));
    expect(await writeState(1, emptyState(), {}, NOW_ISO)).toEqual({ ok: true, stateWrite: "state conflict" });
    expect(writes()).toEqual([]);
  });

  it("keeps the state body under the GitHub body limit even with a huge configured cap", async () => {
    vi.stubEnv("GUARD_STATE_MAX_CHARS", "500000");
    seed([stateIssue(1)]);
    const fingerprints: Record<string, never> = {};
    for (let i = 0; i < 400; i++) {
      (fingerprints as Record<string, unknown>)[`fp${i}`] = {
        class: "user_facing",
        route: "/api/x",
        summary: "s".repeat(500),
        lastAlertAt: null,
        lastSeenAt: NOW_ISO,
        samples: [{ at: NOW_ISO, failures: 1, volume: null }],
        chronic: false,
      };
    }
    await writeState(1, { ...emptyState(), fingerprints }, {}, NOW_ISO);
    expect(String(writes()[0].body).length).toBeLessThan(65_536);
  });
});

describe("readEvents", () => {
  it("reads events since lastSweepAt, else one hour back, and the volume over the chronic window", async () => {
    const fetchSince = vi.fn(async () => [event()]);
    const volumeSince = vi.fn(async () => ({ "/api/orders": 100 }));
    wrapPorts(() => ({ errors: { fetchSince, volumeSince } }));
    const first = await readEvents(tokenCtx, NOW_ISO, null);
    expect(first).toMatchObject({ ok: true, volume: { "/api/orders": 100 } });
    expect(fetchSince).toHaveBeenLastCalledWith(new Date(NOW.getTime() - HOUR).toISOString());
    const windowHours = getConfig().guardChronicWindowHours;
    expect(volumeSince).toHaveBeenLastCalledWith(new Date(NOW.getTime() - windowHours * HOUR).toISOString());

    const last = new Date(NOW.getTime() - 3 * HOUR).toISOString();
    await readEvents(tokenCtx, NOW_ISO, last);
    expect(fetchSince).toHaveBeenLastCalledWith(last);
  });

  it("uses the configured chronic window for the volume", async () => {
    vi.stubEnv("GUARD_CHRONIC_WINDOW_HOURS", "12");
    const volumeSince = vi.fn(async () => ({}));
    wrapPorts(() => ({ errors: { fetchSince: async () => [], volumeSince } }));
    await readEvents(tokenCtx, NOW_ISO, null);
    expect(volumeSince).toHaveBeenCalledWith(new Date(NOW.getTime() - 12 * HOUR).toISOString());
  });

  it("returns an empty volume when volumeSince fails or is absent, and an error when fetchSince fails", async () => {
    wrapPorts(() => ({
      errors: {
        fetchSince: async () => [event()],
        volumeSince: async () => {
          throw new Error("boom");
        },
      },
    }));
    expect(await readEvents(tokenCtx, NOW_ISO, null)).toMatchObject({ ok: true, volume: {} });
    wrapPorts(() => ({ errors: { fetchSince: async () => [event()] } }));
    expect(await readEvents(tokenCtx, NOW_ISO, null)).toMatchObject({ ok: true, volume: {} });
    wrapPorts(() => ({
      errors: {
        fetchSince: async () => {
          throw new Error("feed down");
        },
      },
    }));
    expect(await readEvents(tokenCtx, NOW_ISO, null)).toEqual({ ok: false, error: "feed down" });
  });
});

describe("runSweep", () => {
  type Send = (input: string, opts: unknown) => Promise<{ result(): Promise<{ status: string; data: unknown }> }>;
  function ctxWith(agents: Record<string, Send>) {
    return {
      abortSignal: new AbortController().signal,
      agent: (name: string) => ({ send: agents[name] }),
      getToken: async () => "unused",
    } as never;
  }
  const completed = (data: unknown): Send => async () => ({ result: async () => ({ status: "completed", data }) });

  function seedScenario(): void {
    seed([stateIssue(1)]);
    writeJson("errors/events.json", [event({ message: "order failed" })]);
  }

  it("opens one issue for a new critical cluster, investigates it once and writes state", async () => {
    seedScenario();
    const investigator = vi.fn(completed({ hypothesis: "bad input", evidence: ["order failed", "invented quote"], confidence: 0.6 }));
    const out = await runSweep(ctxWith({ investigator }));
    expect(out).toMatchObject({ ok: true, opened: 1, commented: 0, stateWrite: "written", heartbeat: { at: NOW_ISO } });
    const ops = writes().map((w) => w.op);
    expect(ops.filter((o) => o === "createIssue")).toHaveLength(1);
    const marker = writes().find((w) => w.op === "commentIssue" && String(w.body).includes("qa-agent:investigated"));
    expect(marker).toBeDefined();
    expect(ops.indexOf("commentIssue")).toBeGreaterThan(ops.indexOf("createIssue"));
    expect(investigator).toHaveBeenCalledTimes(1);
    const posted = writes().filter((w) => w.op === "commentIssue" && !String(w.body).includes("qa-agent:investigated"));
    expect(posted).toHaveLength(1);
    expect(String(posted[0].body)).toContain("order failed");
    expect(String(posted[0].body)).not.toContain("invented quote");
    expect(ops.at(-1)).toBe("updateIssueBody");
  });

  it("calls the watcher once with the undecided clusters only, and an error yields null verdicts", async () => {
    seed([stateIssue(1)]);
    writeJson("errors/events.json", [
      event({ id: "a", message: "order failed" }),
      event({ id: "b", message: "mystery", route: undefined, status: undefined, stack: "Error: mystery\n    at run (/app/src/x.ts:1:1)" }),
    ]);
    const watcher = vi.fn(async () => {
      throw new Error("model down");
    });
    const out = await runSweep(ctxWith({ "prod-watcher": watcher as Send, investigator: completed({ hypothesis: "h", evidence: [], confidence: 0.1 }) }));
    expect(watcher).toHaveBeenCalledTimes(1);
    const sent = JSON.parse((watcher.mock.calls[0] as unknown as [string])[0]) as Array<{ messages: string[] }>;
    expect(sent.map((c) => c.messages[0])).toEqual(["mystery"]);
    expect(out).toMatchObject({ ok: true });
    // Null verdicts leave the undecided cluster unclassified: no issue is opened for it.
    const created = writes().filter((w) => w.op === "createIssue");
    expect(created).toHaveLength(1);
    expect(String(created[0].body)).toContain("order failed");
    expect(created.some((w) => String(w.body).includes("mystery"))).toBe(false);
  });

  it("with no events still writes the heartbeat state", async () => {
    seed([stateIssue(1)]);
    writeJson("errors/events.json", []);
    const out = await runSweep(ctxWith({}));
    expect(out).toMatchObject({ ok: true, opened: 0, commented: 0, stateWrite: "written", heartbeat: { at: NOW_ISO } });
    expect(writes().map((w) => w.op)).toEqual(["updateIssueBody"]);
  });

  it("reports one skipped untrusted comment entry per ignored mute comment", async () => {
    seed([stateIssue(1)], { 1: [comment(1, muteMarker("x", NOW_ISO), human)] });
    writeJson("errors/events.json", []);
    const out = await runSweep(ctxWith({}));
    expect(out).toMatchObject({ ok: true });
    expect((out as { skipped: unknown[] }).skipped).toContainEqual({ fp: "-", reason: "untrusted comment" });
  });

  it("returns skipped when no source is configured and an error when the source is miswired", async () => {
    wrapPorts(() => ({ errors: null }));
    expect(await runSweep(ctxWith({}))).toEqual({ ok: true, skipped: "no source configured" });
    vi.stubEnv("ERROR_SOURCE", "http");
    expect(await runSweep(ctxWith({}))).toMatchObject({ ok: false });
    expect(writes()).toEqual([]);
  });

  it("comments on the existing issue when the count grew, and opens nothing", async () => {
    const fp = clusterEvents([event()])[0].fingerprint;
    const prior = new Date(NOW.getTime() - 2 * HOUR).toISOString();
    const state = {
      ...emptyState(),
      lastSweepAt: prior,
      sweepTimes: [prior],
      fingerprints: {
        [fp]: {
          class: "user_facing" as const,
          route: "/api/orders",
          summary: "order failed",
          lastAlertAt: null,
          lastSeenAt: prior,
          samples: [{ at: prior, failures: 10, volume: null }],
          chronic: false,
        },
      },
    };
    seed([stateIssue(1, renderStateBody(state)), issue({ number: 7, body: `${fpMarker(fp)}\nopen` })]);
    writeJson("errors/events.json", [event()]);
    const out = await runSweep(ctxWith({}));
    expect(out).toMatchObject({ ok: true, opened: 0, commented: 1 });
    expect(writes().filter((w) => w.op === "createIssue")).toEqual([]);
    expect(writes().find((w) => w.op === "commentIssue")).toMatchObject({ n: 7 });
  });
});

describe("pure steps are guarded", () => {
  it("an unexpected throw inside a wrapped step surfaces as ok:false", async () => {
    const cfg = getConfig();
    expect(await clusterAndSplit(null as never, cfg)).toMatchObject({ ok: false });
    expect(await decide(null as never)).toMatchObject({ ok: false });
    expect(await prepareInvestigation(null as never)).toMatchObject({ ok: false });
    expect(await verifyResult(null as never, null as never)).toMatchObject({ ok: false });
  });

  it("the happy paths keep their shape", async () => {
    const split = await clusterAndSplit([event()], getConfig());
    expect(split).toMatchObject({ ok: true });
    expect(await prepareInvestigation(classified())).toMatchObject({ ok: true });
  });
});

describe("tool definition", () => {
  it("is a workflow tool which refuses a non-schedule caller", async () => {
    const tool = guardSweep as unknown as {
      execute(input: { mode?: string }, ctx: unknown): Promise<unknown>;
    };
    const ctx = (auth: unknown) => ({
      session: { auth: { current: auth } },
      abortSignal: new AbortController().signal,
      agent: () => ({ send: async () => ({ result: async () => ({ status: "failed", data: null }) }) }),
    });
    expect(await tool.execute({ mode: "sweep" }, ctx(githubRequester("writer")))).toEqual({ ok: false, error: "not allowed" });
    expect(await tool.execute({ mode: "brief" }, ctx(githubRequester("writer")))).toEqual({ ok: false, error: "not allowed" });
    expect(writes()).toEqual([]);
  });

  it("mode brief dispatches to the brief steps", async () => {
    const tool = guardSweep as unknown as {
      execute(input: { mode?: string }, ctx: unknown): Promise<unknown>;
    };
    const agent = vi.fn();
    const ctx = {
      session: { auth: { current: scheduleCaller() } },
      abortSignal: new AbortController().signal,
      agent,
    };
    expect(await tool.execute({ mode: "brief" }, ctx)).toEqual({ ok: true, brief: "created", notified: true });
    expect(writes().find((w) => w.op === "createIssue")).toMatchObject({ title: "Guard brief", labels: ["qa-guard"] });
    expect(writes().find((w) => w.op === "notify")).toBeDefined();
    expect(agent).not.toHaveBeenCalled();
  });
});
