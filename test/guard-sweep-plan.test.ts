import { describe, expect, it } from "vitest";
import { getConfig, type Config } from "../agent/lib/config";
import { classify, nextState, planSweep, splitForWatcher } from "../agent/lib/guard-sweep-plan";
import { emptyState, fpMarker, type GuardState } from "../agent/lib/guard-state";
import type { ClassifiedCluster, GuardCluster, Issue } from "../agent/lib/types";

const BOT = "qa-agent[bot]";
const botAuthor = { login: BOT, type: "Bot" };
const humanAuthor = { login: "alice", type: "User" };
const NOW = new Date("2026-12-11T12:00:00.000Z");
const MIN = 60 * 1000;
const HOUR = 60 * MIN;
const at = (hours: number): string => new Date(NOW.getTime() + hours * HOUR).toISOString();

const cfg = (over: Partial<Config> = {}): Config => ({ ...getConfig({}), ...over });

function cluster(fp: string, over: Partial<GuardCluster> = {}): GuardCluster {
  return {
    fingerprint: fp,
    events: [],
    count: 1,
    routes: ["/api/cases"],
    messages: ["checkout failed"],
    stack: null,
    status: 404,
    clientReported: false,
    release: null,
    ...over,
  };
}

function classified(fp: string, over: Partial<ClassifiedCluster> = {}): ClassifiedCluster {
  return { ...cluster(fp), class: "user_facing", severity: "critical", evidence: null, ...over };
}

function issue(over: Partial<Issue> = {}): Issue {
  return {
    number: 1,
    title: "[guard] checkout failed",
    body: "",
    state: "open",
    labels: [],
    author: botAuthor,
    createdAt: at(-2),
    updatedAt: at(-2),
    closedAt: null,
    ...over,
  };
}

type Entry = GuardState["fingerprints"][string];

function entry(route: string | null, samples: Array<[number, number]>, lastAlertAt: string | null = null): Entry {
  return {
    class: "user_facing",
    route,
    summary: "summary",
    lastAlertAt,
    lastSeenAt: at(0),
    samples: samples.map(([h, failures]) => ({ at: at(h), failures, volume: null })),
    chronic: false,
  };
}

function stateWith(sweepHours: number[], fingerprints: Record<string, Entry>): GuardState {
  return { ...emptyState(), lastSweepAt: at(0), sweepTimes: sweepHours.map(at), fingerprints };
}

function sweep(over: Partial<Parameters<typeof planSweep>[0]> = {}) {
  return planSweep({
    clusters: [],
    state: emptyState(),
    mutes: {},
    open: [],
    closed: [],
    botLogin: BOT,
    volume: {},
    now: NOW,
    cfg: cfg(),
    ...over,
  });
}

describe("splitForWatcher", () => {
  it("an undecided cluster is the only one in splitForWatcher's undecided list", () => {
    const decidedByRule = cluster("a", { clientReported: true });
    const undecided = cluster("b", { status: 404, routes: ["/api/x"] });
    const split = splitForWatcher([decidedByRule, undecided], cfg());
    expect(split.undecided.map((c) => c.fingerprint)).toEqual(["b"]);
    expect(split.decided.get("a")).toBe("user_facing");
  });
});

describe("classify", () => {
  it("a null watcher result makes undecided clusters internal", () => {
    const [out] = classify([cluster("b")], new Map(), null, emptyState(), cfg());
    expect(out.class).toBe("internal");
    expect(out.severity).toBe("low");
  });

  it("noise clusters are dropped", () => {
    const out = classify([cluster("a")], new Map([["a", "noise"]]), null, emptyState(), cfg());
    expect(out).toEqual([]);
  });

  it("severity uses the previous sample's failures as the growth baseline", () => {
    const state = stateWith([-1], { a: entry("/api/cases", [[-1, 5]]) });
    const [out] = classify([cluster("a", { count: 10 })], new Map([["a", "user_facing"]]), null, state, cfg());
    expect(out.severity).toBe("critical");
  });
});

describe("planSweep", () => {
  it("a new critical user_facing cluster is opened and investigated", () => {
    const plan = sweep({ clusters: [classified("a", { count: 25 })] });
    expect(plan.open.map((c) => c.fingerprint)).toEqual(["a"]);
    expect(plan.investigate.map((c) => c.fingerprint)).toEqual(["a"]);
  });

  it("three new critical clusters with budget 2 give two investigations", () => {
    const plan = sweep({
      clusters: [classified("a"), classified("b"), classified("c")],
      cfg: cfg({ guardMaxInvestigations: 2 }),
    });
    expect(plan.open).toHaveLength(3);
    expect(plan.investigate.map((c) => c.fingerprint)).toEqual(["a", "b"]);
  });

  it("a high cluster is opened with GUARD_MIN_SEVERITY high and skipped as below severity with critical", () => {
    const high = [classified("a", { severity: "high" })];
    const opened = sweep({ clusters: high, cfg: cfg({ guardMinSeverity: "high" }) });
    expect(opened.open.map((c) => c.fingerprint)).toEqual(["a"]);
    expect(opened.investigate).toEqual([]);

    const skipped = sweep({ clusters: high, cfg: cfg({ guardMinSeverity: "critical" }) });
    expect(skipped.open).toEqual([]);
    expect(skipped.skipped).toEqual([{ fp: "a", reason: "below severity" }]);
  });

  it("an internal cluster is never opened", () => {
    const plan = sweep({ clusters: [classified("a", { class: "internal", severity: "low" })] });
    expect(plan.open).toEqual([]);
    expect(plan.skipped).toEqual([{ fp: "a", reason: "internal" }]);
  });

  it("a muted fingerprint is skipped as muted", () => {
    const plan = sweep({ clusters: [classified("a")], mutes: { a: at(1) } });
    expect(plan.open).toEqual([]);
    expect(plan.skipped).toEqual([{ fp: "a", reason: "muted" }]);
  });

  it("a fingerprint alerted 30 minutes ago is skipped as cooldown", () => {
    const state = stateWith([-1], { a: entry("/api/cases", [[-1, 25]], at(-0.5)) });
    const plan = sweep({ clusters: [classified("a", { count: 25 })], state });
    expect(plan.open).toEqual([]);
    expect(plan.skipped).toEqual([{ fp: "a", reason: "cooldown" }]);
  });

  it("a bot-authored issue closed by a human inside the cooldown blocks", () => {
    const closed = [issue({ number: 3, body: fpMarker("a"), state: "closed", closedAt: at(-0.25) })];
    const plan = sweep({ clusters: [classified("a")], closed });
    expect(plan.open).toEqual([]);
    expect(plan.skipped).toEqual([{ fp: "a", reason: "closed recently" }]);
  });

  it("a user-authored closed issue does not block", () => {
    const closed = [
      issue({ number: 3, author: humanAuthor, body: fpMarker("a"), state: "closed", closedAt: at(-0.25) }),
    ];
    const plan = sweep({ clusters: [classified("a")], closed });
    expect(plan.open.map((c) => c.fingerprint)).toEqual(["a"]);
  });

  it("a known fingerprint whose count doubled after the cooldown gets one comment on its issue", () => {
    const state = stateWith([-3], { a: entry("/api/cases", [[-3, 5]], at(-3)) });
    const open = [issue({ number: 7, body: fpMarker("a") })];
    const plan = sweep({ clusters: [classified("a", { count: 10 })], state, open });
    expect(plan.open).toEqual([]);
    expect(plan.comment.map((x) => [x.issue, x.previousCount])).toEqual([[7, 5]]);
  });

  it("a known fingerprint that grew 1.5x gets nothing", () => {
    const state = stateWith([-3], { a: entry("/api/cases", [[-3, 10]], at(-3)) });
    const open = [issue({ number: 7, body: fpMarker("a") })];
    const plan = sweep({ clusters: [classified("a", { count: 15, severity: "high" })], state, open });
    expect(plan.comment).toEqual([]);
    expect(plan.open).toEqual([]);
    expect(plan.skipped).toEqual([{ fp: "a", reason: "has issue" }]);
  });

  it("an open issue authored by a user with the right marker does not count as the fingerprint's issue", () => {
    const open = [issue({ number: 7, author: humanAuthor, body: fpMarker("a") })];
    const plan = sweep({ clusters: [classified("a")], open });
    expect(plan.open.map((c) => c.fingerprint)).toEqual(["a"]);
    expect(plan.comment).toEqual([]);
  });

  it("a newly chronic fingerprint is in chronicNew once and not opened; already-chronic is not listed again", () => {
    const sweeps = [-1, -2, -3, -4, -5, -6];
    const samples: Array<[number, number]> = sweeps.map((h) => [h, 1]);
    const state = stateWith(sweeps, { a: entry("/api/cases", samples) });

    const first = sweep({ clusters: [classified("a", { severity: "high" })], state });
    expect(first.chronicNew).toEqual([{ fp: "a", issue: null }]);
    expect(first.open).toEqual([]);
    expect(first.skipped).toEqual([{ fp: "a", reason: "chronic" }]);

    const flagged = stateWith(sweeps, { a: { ...entry("/api/cases", samples), chronic: true } });
    const second = sweep({ clusters: [classified("a", { severity: "high" })], state: flagged });
    expect(second.chronicNew).toEqual([]);
  });

  it("the sweep being planned counts toward the chronic minimum: five earlier sweeps with minSweeps 6 are chronic", () => {
    const sweeps = [-1, -2, -3, -4, -5];
    const state = stateWith(sweeps, { a: entry("/api/cases", sweeps.map((h) => [h, 1])) });
    const fresh = sweep({ clusters: [classified("a", { severity: "high" })], state });
    expect(fresh.chronicNew).toEqual([{ fp: "a", issue: null }]);
    expect(fresh.skipped).toEqual([{ fp: "a", reason: "chronic" }]);
    expect(fresh.open).toEqual([]);

    const flagged = stateWith(sweeps, { a: { ...entry("/api/cases", sweeps.map((h) => [h, 1])), chronic: true } });
    const again = sweep({ clusters: [classified("a", { severity: "high" })], state: flagged });
    expect(again.chronicNew).toEqual([]);
    expect(again.skipped).toEqual([{ fp: "a", reason: "chronic" }]);
    expect(again.open).toEqual([]);
  });

  it("four earlier sweeps do not reach minSweeps 6 once the current sweep is counted, so the fingerprint opens", () => {
    const sweeps = [-1, -2, -3, -4];
    const state = stateWith(sweeps, { a: entry("/api/cases", sweeps.map((h) => [h, 1])) });
    const plan = sweep({ clusters: [classified("a")], state });
    expect(plan.chronicNew).toEqual([]);
    expect(plan.open.map((c) => c.fingerprint)).toEqual(["a"]);
  });

  it("a known fingerprint inside the cooldown gets no growth comment even though its count doubled", () => {
    const state = stateWith([-3], { a: entry("/api/cases", [[-3, 5]], at(-0.5)) });
    const open = [issue({ number: 7, body: fpMarker("a") })];
    const plan = sweep({ clusters: [classified("a", { count: 10 })], state, open });
    expect(plan.comment).toEqual([]);
    expect(plan.skipped).toEqual([{ fp: "a", reason: "cooldown" }]);
  });

  it("a chronic fingerprint skipped as cooldown stays unflagged, then appears in chronicNew on the next eligible sweep", () => {
    const sweeps = [-1, -2, -3, -4, -5, -6];
    const state = stateWith(sweeps, { a: entry("/api/cases", sweeps.map((h) => [h, 1]), at(-0.5)) });
    const hot = [classified("a", { count: 25 })];

    const transition = sweep({ clusters: hot, state });
    expect(transition.skipped).toEqual([{ fp: "a", reason: "cooldown" }]);
    const stored = nextState(state, transition, hot, {}, NOW, cfg());
    expect(stored.fingerprints.a.chronic).toBe(false);

    const later = new Date(NOW.getTime() + HOUR);
    const eligible = sweep({ clusters: hot, state: stored, now: later });
    expect(eligible.chronicNew).toEqual([{ fp: "a", issue: null }]);
  });

  it("a chronic fingerprint skipped as below severity stays unflagged, then appears in chronicNew once it turns critical", () => {
    const critical = cfg({ guardMinSeverity: "critical" });
    const sweeps = [-1, -2, -3, -4, -5, -6];
    const state = stateWith(sweeps, { a: entry("/api/cases", sweeps.map((h) => [h, 5])) });
    const quiet = [classified("a", { count: 5, severity: "high" })];

    const transition = sweep({ clusters: quiet, state, cfg: critical });
    expect(transition.skipped).toEqual([{ fp: "a", reason: "below severity" }]);
    const stored = nextState(state, transition, quiet, {}, NOW, critical);
    expect(stored.fingerprints.a.chronic).toBe(false);

    const surge = [classified("a", { count: 25, severity: "critical" })];
    const eligible = sweep({ clusters: surge, state: stored, cfg: critical });
    expect(eligible.chronicNew).toEqual([{ fp: "a", issue: null }]);
    expect(eligible.open).toEqual([]);
    expect(eligible.skipped).toEqual([{ fp: "a", reason: "chronic" }]);
  });
});

describe("nextState", () => {
  it("nextState sets lastAlertAt only for opened and commented fingerprints", () => {
    const state = stateWith([-3], { b: entry("/api/cases", [[-3, 5]]) });
    const clusters = [
      classified("a", { count: 25 }),
      classified("b", { count: 10 }),
      classified("c", { class: "internal", severity: "low" }),
    ];
    const open = [issue({ number: 7, body: fpMarker("b") })];
    const plan = sweep({ clusters, state, open });
    expect(plan.open.map((c) => c.fingerprint)).toEqual(["a"]);
    expect(plan.comment.map((x) => x.cluster.fingerprint)).toEqual(["b"]);

    const next = nextState(state, plan, clusters, {}, NOW, cfg());
    expect(next.fingerprints.a.lastAlertAt).toBe(at(0));
    expect(next.fingerprints.b.lastAlertAt).toBe(at(0));
    expect(next.fingerprints.c.lastAlertAt).toBeNull();
  });

  it("nextState sets the chronic flag on an announced fingerprint and clears it once it leaves the chronic set", () => {
    const sweeps = [-1, -2, -3, -4, -5, -6];
    const state = stateWith(sweeps, { a: entry("/api/cases", sweeps.map((h) => [h, 1])) });
    const clusters = [classified("a", { severity: "high" })];
    const plan = sweep({ clusters, state });
    expect(plan.chronicNew).toEqual([{ fp: "a", issue: null }]);
    expect(nextState(state, plan, clusters, {}, NOW, cfg()).fingerprints.a.chronic).toBe(true);

    const flagged = stateWith([-1], { a: { ...entry("/api/cases", [[-1, 1]]), chronic: true } });
    const cleared = sweep({ clusters, state: flagged });
    expect(nextState(flagged, cleared, clusters, {}, NOW, cfg()).fingerprints.a.chronic).toBe(false);
  });
});
