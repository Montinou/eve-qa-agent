import { defineWorkflowTool, type WorkflowStepToolContext, type WorkflowToolContext } from "eve/tools";
import { z } from "zod";
import { authorizeCaller, type Caller } from "../lib/authorize";
import { getConfig, type Config } from "../lib/config";
import { clusterEvents } from "../lib/fingerprint";
import { BRIEF_TITLE, composeBrief, findBriefIssue, renderBriefSlack } from "../lib/guard-brief";
import { openIssueFor } from "../lib/guard-decide";
import {
  GUARD_LABEL,
  renderChronicComment,
  renderFindingIssue,
  renderGrowthComment,
  renderInvestigation,
  renderSlackAlert,
} from "../lib/guard-render";
import {
  emptyState,
  findStateIssue,
  foldComments,
  fpMarker,
  investigatedMarker,
  isBotAuthored,
  parseFpMarker,
  parseIntegrityMarker,
  parseStateBody,
  pruneState,
  renderStateBody,
  writeStateOptimistic,
  type GuardState,
} from "../lib/guard-state";
import { classify, nextState, planSweep, splitForWatcher, type SweepPlan } from "../lib/guard-sweep-plan";
import { investigatorInput, verifyInvestigation } from "../lib/investigate";
import { tokenSourceFor } from "../lib/connect-token";
import { getPorts } from "../lib/ports";
import { guard } from "../lib/result";
import {
  InvestigationSchema,
  WatcherVerdictsSchema,
  type ClassifiedCluster,
  type ErrorEvent,
  type GuardClass,
  type GuardCluster,
  type Investigation,
  type Issue,
  type Ports,
  type WatcherVerdicts,
} from "../lib/types";

const HOUR_MS = 60 * 60 * 1000;
// The largest absolute time a Date holds; `new Date(x).toISOString()` throws beyond it.
const MAX_DATE_MS = 8.64e15;
const MINUTE_MS = 60 * 1000;
// A first sweep, with no recorded lastSweepAt, looks one hour back.
const FIRST_SWEEP_LOOKBACK_MS = HOUR_MS;
// GitHub rejects an issue or comment body over 65,536 characters; the state body stays under it.
const GITHUB_BODY_LIMIT = 65_536;
const STATE_BODY_BUDGET = GITHUB_BODY_LIMIT - 1_000;
const STATE_TITLE = "Guard state";
const CHRONIC_LABEL = "chronic";
const BRIEF_WINDOW_MS = 7 * 24 * HOUR_MS;
// The state body keeps one ISO time (about 29 characters) per recorded sweep. GUARD_CHRONIC_WINDOW_HOURS has
// no upper bound (the guard-chronic eval sets 876000 on purpose), so an hourly sweep over a long window would
// grow the body past GITHUB_BODY_LIMIT and every later write would 422. The window keeps its meaning; the
// number of retained sweep times is capped instead, newest first. 1000 times is about 29,000 characters,
// which leaves room under STATE_BODY_BUDGET for the fingerprints, and is far above any
// GUARD_CHRONIC_MIN_SWEEPS (default 6) a chronic verdict needs.
export const MAX_SWEEP_TIMES = 1000;

type StepFailure = { ok: false; error: string };
type StepCtx = Pick<WorkflowStepToolContext, "getToken">;
type SweepCtx = Pick<WorkflowToolContext, "agent" | "abortSignal"> & StepCtx;

export type SkipEntry = { fp: string; reason: string };
export type SweepOutput =
  | {
      ok: true;
      opened: number;
      commented: number;
      skipped: SkipEntry[];
      chronic: string[];
      heartbeat: { at: string };
      stateWrite: "written" | "state conflict";
    }
  | { ok: true; skipped: "no source configured" }
  | { ok: true; brief: "created" | "updated"; notified: boolean; notifyError?: string }
  | StepFailure;

const SKIPPED_NO_SOURCE = { ok: true, skipped: "no source configured" } as const;

const iso = (ms: number): string => new Date(ms).toISOString();
const failed = (r: StepFailure): StepFailure => ({ ok: false, error: r.error });

/** First step: only the schedule caller passes. */
export async function authorize(auth: Caller): Promise<{ ok: true } | StepFailure> {
  "use step";
  const decision = await guard(async () =>
    authorizeCaller("guard_sweep", auth, {
      cfg: getConfig(),
      getPermission: (login) => getPorts().github.getPermission(login),
    }),
  );
  if (!decision.ok) return decision;
  return decision.value.ok ? { ok: true } : { ok: false, error: decision.value.error };
}

/** Pure: the skip result when there is no errors port. */
export function sourceOrSkip(ports: Pick<Ports, "errors">): typeof SKIPPED_NO_SOURCE | null {
  return ports.errors === null ? SKIPPED_NO_SOURCE : null;
}

/**
 * `getPorts` returns no errors port both when ERROR_SOURCE is unset and when it is set but
 * cannot be built (http with no token source), so the environment decides which of the two it is.
 * The message names the variable only, never its value or the url.
 */
export async function checkSource(
  ctx: StepCtx,
): Promise<{ ok: true; skipped?: "no source configured" } | StepFailure> {
  "use step";
  const result = await guard(async () => {
    const ports = getPorts({ tokens: tokenSourceFor(ctx) });
    if (sourceOrSkip(ports) === null) return "configured" as const;
    return (process.env.ERROR_SOURCE ?? "").trim() === "" ? ("unset" as const) : ("miswired" as const);
  });
  if (!result.ok) return result;
  if (result.value === "configured") return { ok: true };
  if (result.value === "unset") return SKIPPED_NO_SOURCE;
  return { ok: false, error: "ERROR_SOURCE is set but unusable: no error source could be built from it" };
}

export async function readClock(): Promise<{ ok: true; now: string } | StepFailure> {
  "use step";
  const result = await guard(async () => new Date().toISOString());
  return result.ok ? { ok: true, now: result.value } : result;
}

export type LoadedState = {
  ok: true;
  stateIssue: number;
  state: GuardState;
  mutes: Record<string, string>;
  ignored: number;
  botLogin: string;
  open: Issue[];
  closed: Issue[];
  cfg: Config;
};

/** Lists the guard issues, finds or creates the bot-authored state issue, folds its recent comments. */
export async function loadState(nowIso: string): Promise<LoadedState | StepFailure> {
  "use step";
  const result = await guard(async () => {
    const cfg = getConfig();
    const now = new Date(nowIso);
    const { github } = getPorts();
    const botLogin = await github.botLogin();
    let open = await github.listIssues({ label: GUARD_LABEL, state: "open" });
    const closed = await github.listIssues({
      label: GUARD_LABEL,
      state: "closed",
      since: iso(now.getTime() - cfg.guardCooldownMinutes * MINUTE_MS),
    });

    let found = findStateIssue(open, botLogin);
    let created = false;
    if (found === null) {
      // A concurrent sweep may have created it since the first list: look again right before creating.
      open = await github.listIssues({ label: GUARD_LABEL, state: "open" });
      found = findStateIssue(open, botLogin);
    }
    let stateIssue: number;
    let state: GuardState;
    if (found === null) {
      const body = renderStateBody(emptyState());
      stateIssue = (await github.createIssue({ title: STATE_TITLE, body, labels: [GUARD_LABEL] })).number;
      state = emptyState();
      created = true;
    } else {
      stateIssue = found.number;
      state = parseStateBody(found.body);
    }

    const comments = created
      ? []
      : await github.listIssueComments(stateIssue, iso(now.getTime() - cfg.guardMaxMuteHours * HOUR_MS));
    const folded = foldComments(state, comments, botLogin, now, cfg.guardMaxMuteHours);
    return {
      stateIssue,
      state: folded.state,
      mutes: folded.mutes,
      ignored: folded.ignored,
      botLogin,
      open,
      closed,
      cfg,
    };
  });
  return result.ok ? { ok: true, ...result.value } : result;
}

/** Events since the last sweep (else one hour back); volume over the planner's chronic window. */
export async function readEvents(
  ctx: StepCtx,
  nowIso: string,
  lastSweepAt: string | null,
): Promise<{ ok: true; events: ErrorEvent[]; volume: Record<string, number> } | StepFailure> {
  "use step";
  const result = await guard(async () => {
    const cfg = getConfig();
    const now = Date.parse(nowIso);
    const { errors } = getPorts({ tokens: tokenSourceFor(ctx) });
    if (errors === null) throw new Error("no error source configured");
    const events = await errors.fetchSince(lastSweepAt ?? iso(now - FIRST_SWEEP_LOOKBACK_MS));
    let volume: Record<string, number> = {};
    if (errors.volumeSince) {
      try {
        // A window longer than the Date range (about 2.4 billion hours) is read from the earliest valid date.
        volume = await errors.volumeSince(iso(Math.max(-MAX_DATE_MS, now - cfg.guardChronicWindowHours * HOUR_MS)));
      } catch {
        volume = {};
      }
    }
    return { events, volume };
  });
  return result.ok ? { ok: true, ...result.value } : result;
}

export type OpenOutcome = { ok: true; outcome: "opened" | "commented"; number: number } | StepFailure;

/** Re-lists the open guard issues right before the create, so a retry comments instead of duplicating. */
export async function openFinding(cluster: ClassifiedCluster): Promise<OpenOutcome> {
  "use step";
  const result = await guard(async () => {
    const { github } = getPorts();
    const botLogin = await github.botLogin();
    const open = await github.listIssues({ label: GUARD_LABEL, state: "open" });
    const existing = openIssueFor({ fp: cluster.fingerprint }, open, botLogin);
    if (existing !== null) {
      await github.commentIssue(
        existing.number,
        `${fpMarker(cluster.fingerprint)}\n\nObserved again: ${cluster.count} occurrences in the latest sweep.\n`,
      );
      return { outcome: "commented" as const, number: existing.number };
    }
    const rendered = renderFindingIssue(cluster);
    const { number } = await github.createIssue(rendered);
    return { outcome: "opened" as const, number };
  });
  return result.ok ? { ok: true, ...result.value } : result;
}

export async function commentFinding(
  issue: number,
  cluster: ClassifiedCluster,
  previousCount: number,
): Promise<{ ok: true } | StepFailure> {
  "use step";
  const result = await guard(async () => {
    await getPorts().github.commentIssue(issue, renderGrowthComment(cluster, previousCount));
  });
  return result.ok ? { ok: true } : result;
}

export async function markChronic(issue: number, cluster: ClassifiedCluster): Promise<{ ok: true } | StepFailure> {
  "use step";
  const result = await guard(async () => {
    const { github } = getPorts();
    await github.addLabels(issue, [CHRONIC_LABEL]);
    await github.commentIssue(issue, renderChronicComment(cluster));
  });
  return result.ok ? { ok: true } : result;
}

/** The marker is written before the investigator runs, so a crash still counts against the budget. */
export async function recordInvestigation(
  stateIssue: number,
  fp: string,
  atIso: string,
): Promise<{ ok: true } | StepFailure> {
  "use step";
  const result = await guard(async () => {
    await getPorts().github.commentIssue(stateIssue, `${investigatedMarker(fp, atIso)}\n`);
  });
  return result.ok ? { ok: true } : result;
}

export async function postInvestigation(
  issue: number,
  investigation: Investigation | null,
): Promise<{ ok: true } | StepFailure> {
  "use step";
  const result = await guard(async () => {
    await getPorts().github.commentIssue(issue, renderInvestigation(investigation) + "\n");
  });
  return result.ok ? { ok: true } : result;
}

/** Only for a newly opened issue, and only when a notify port exists. */
export async function notifyAlert(
  cluster: ClassifiedCluster,
  issue: number,
): Promise<{ ok: true; sent: boolean } | StepFailure> {
  "use step";
  const result = await guard(async () => {
    const { notify } = getPorts();
    if (notify === null) return false;
    const repo = getConfig().repo;
    const url = repo === null ? `issue #${issue}` : `https://github.com/${repo.owner}/${repo.repo}/issues/${issue}`;
    await notify.post(renderSlackAlert(cluster, url));
    return true;
  });
  return result.ok ? { ok: true, sent: result.value } : result;
}

/** The newest MAX_SWEEP_TIMES sweep times, oldest first; the cap that keeps the body under the GitHub limit. */
export function newestSweepTimes(times: string[]): string[] {
  if (times.length <= MAX_SWEEP_TIMES) return times;
  return [...times].sort((x, y) => Date.parse(x) - Date.parse(y)).slice(-MAX_SWEEP_TIMES);
}

/** Prunes, then writes the state issue body optimistically. */
export async function writeState(
  stateIssue: number,
  state: GuardState,
  mutes: Record<string, string>,
  nowIso: string,
): Promise<{ ok: true; stateWrite: "written" | "state conflict" } | StepFailure> {
  "use step";
  const result = await guard(async () => {
    const cfg = getConfig();
    const { github } = getPorts();
    const pruned = pruneState(
      { ...state, sweepTimes: newestSweepTimes(state.sweepTimes) },
      new Date(nowIso),
      {
        windowHours: cfg.guardChronicWindowHours,
        cooldownMinutes: cfg.guardCooldownMinutes,
        maxChars: Math.min(cfg.guardStateMaxChars, STATE_BODY_BUDGET),
      },
      mutes,
    );
    const outcome = await writeStateOptimistic(
      {
        async read() {
          const i = await github.getIssue(stateIssue);
          return { body: i.body, updatedAt: i.updatedAt };
        },
        patch: (body) => github.updateIssueBody(stateIssue, body),
      },
      () => pruned,
    );
    return outcome.written ? ("written" as const) : ("state conflict" as const);
  });
  return result.ok ? { ok: true, stateWrite: result.value } : result;
}

// Clustering, classification and planning are pure but reach node:crypto through the fingerprint
// module, which a workflow bundle cannot import: they run inside steps.
export type Clustered = {
  ok: true;
  clusters: GuardCluster[];
  decided: Array<[string, GuardClass]>;
  undecided: GuardCluster[];
};

export async function clusterAndSplit(events: ErrorEvent[], cfg: Config): Promise<Clustered | StepFailure> {
  "use step";
  const result = await guard(async () => {
    const clusters = clusterEvents(events);
    const { decided, undecided } = splitForWatcher(clusters, cfg);
    return { clusters, decided: [...decided], undecided };
  });
  return result.ok ? { ok: true, ...result.value } : result;
}

export type Decision = { ok: true; classified: ClassifiedCluster[]; plan: SweepPlan; next: GuardState };

export async function decide(i: {
  clusters: GuardCluster[];
  decided: Array<[string, GuardClass]>;
  verdicts: WatcherVerdicts | null;
  state: GuardState;
  mutes: Record<string, string>;
  open: Issue[];
  closed: Issue[];
  botLogin: string;
  volume: Record<string, number>;
  nowIso: string;
  cfg: Config;
}): Promise<Decision | StepFailure> {
  "use step";
  const result = await guard(async () => {
    const now = new Date(i.nowIso);
    const classified = classify(i.clusters, new Map(i.decided), i.verdicts, i.state, i.cfg);
    const plan = planSweep({
      clusters: classified,
      state: i.state,
      mutes: i.mutes,
      open: i.open,
      closed: i.closed,
      botLogin: i.botLogin,
      volume: i.volume,
      now,
      cfg: i.cfg,
    });
    return { classified, plan, next: nextState(i.state, plan, classified, i.volume, now, i.cfg) };
  });
  return result.ok ? { ok: true, ...result.value } : result;
}

type InvestigatorInput = ReturnType<typeof investigatorInput>;

export async function prepareInvestigation(
  cluster: ClassifiedCluster,
): Promise<{ ok: true; input: InvestigatorInput } | StepFailure> {
  "use step";
  const result = await guard(async () => investigatorInput(cluster, cluster.release, []));
  return result.ok ? { ok: true, input: result.value } : result;
}

export async function verifyResult(
  inv: Investigation,
  input: InvestigatorInput,
): Promise<{ ok: true; investigation: Investigation | null } | StepFailure> {
  "use step";
  const result = await guard(async () => verifyInvestigation(inv, input));
  return result.ok ? { ok: true, investigation: result.value } : result;
}

// The watcher gets the undecided clusters only, without their raw events.
async function askWatcher(ctx: SweepCtx, undecided: GuardCluster[]): Promise<WatcherVerdicts | null> {
  if (undecided.length === 0) return null;
  try {
    const payload = undecided.map((c) => ({
      fingerprint: c.fingerprint,
      count: c.count,
      routes: c.routes,
      messages: c.messages,
      stack: c.stack,
      status: c.status,
      clientReported: c.clientReported,
    }));
    const response = await ctx.agent("prod-watcher").send(JSON.stringify(payload), {
      outputSchema: WatcherVerdictsSchema,
      signal: ctx.abortSignal,
    });
    const outcome = await response.result();
    const parsed = WatcherVerdictsSchema.safeParse(outcome.data);
    return outcome.status === "completed" && parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

async function askInvestigator(
  ctx: SweepCtx,
  input: ReturnType<typeof investigatorInput>,
): Promise<Investigation | undefined> {
  try {
    const response = await ctx.agent("investigator").send(JSON.stringify(input), {
      outputSchema: InvestigationSchema,
      signal: ctx.abortSignal,
    });
    const outcome = await response.result();
    const parsed = InvestigationSchema.safeParse(outcome.data);
    if (outcome.status !== "completed" || !parsed.success) return undefined;
    return parsed.data;
  } catch {
    return undefined;
  }
}

export type BriefData = {
  ok: true;
  open: Issue[];
  closedLast7Days: Issue[];
  openedLast7Days: number;
  state: GuardState;
  botLogin: string;
};

// Only the bot's own findings and integrity issues count; a user-filed qa-guard issue never does.
const isFinding = (i: Issue, botLogin: string): boolean =>
  isBotAuthored(i.author, botLogin) && (parseFpMarker(i.body) !== null || parseIntegrityMarker(i.body) !== null);

/** Lists the open guard issues and those closed in the last 7 days, and reads the state issue. */
export async function loadBriefData(nowIso: string): Promise<BriefData | StepFailure> {
  "use step";
  const result = await guard(async () => {
    const since = Date.parse(nowIso) - BRIEF_WINDOW_MS;
    const { github } = getPorts();
    const botLogin = await github.botLogin();
    const open = await github.listIssues({ label: GUARD_LABEL, state: "open" });
    const closed = await github.listIssues({ label: GUARD_LABEL, state: "closed", since: iso(since) });
    const closedLast7Days = closed.filter(
      (i) => isFinding(i, botLogin) && i.closedAt !== null && Date.parse(i.closedAt) >= since,
    );
    const openedLast7Days = [...open, ...closed].filter(
      (i) => isFinding(i, botLogin) && Date.parse(i.createdAt) >= since,
    ).length;
    const stateIssue = findStateIssue(open, botLogin);
    const state = stateIssue === null ? emptyState() : parseStateBody(stateIssue.body);
    return { open, closedLast7Days, openedLast7Days, state, botLogin };
  });
  return result.ok ? { ok: true, ...result.value } : result;
}

export type BriefWritten = {
  ok: true;
  brief: "created" | "updated";
  number: number;
  counts: { open: number; chronic: number };
};

/** Updates the bot-authored brief issue, or creates it after re-listing the open guard issues. */
export async function writeBrief(data: BriefData, nowIso: string): Promise<BriefWritten | StepFailure> {
  "use step";
  const result = await guard(async () => {
    const { github } = getPorts();
    const composed = composeBrief({
      open: data.open,
      closedLast7Days: data.closedLast7Days,
      openedLast7Days: data.openedLast7Days,
      state: data.state,
      botLogin: data.botLogin,
      now: new Date(nowIso),
    });
    if (composed.body.length > GITHUB_BODY_LIMIT) throw new Error("brief body exceeds the GitHub body limit");
    const counts = {
      open: data.open.filter((i) => isFinding(i, data.botLogin)).length,
      chronic: Object.values(data.state.fingerprints).filter((e) => e.chronic).length,
    };

    let existing = findBriefIssue(data.open, data.botLogin);
    if (existing === null) {
      // A concurrent run may have created it since the first list: look again right before creating.
      const fresh = await github.listIssues({ label: GUARD_LABEL, state: "open" });
      existing = findBriefIssue(fresh, data.botLogin);
    }
    if (existing !== null) {
      await github.updateIssueBody(existing.number, composed.body);
      return { brief: "updated" as const, number: existing.number, counts };
    }
    const { number } = await github.createIssue({ title: BRIEF_TITLE, body: composed.body, labels: composed.labels });
    return { brief: "created" as const, number, counts };
  });
  return result.ok ? { ok: true, ...result.value } : result;
}

/** Posts the brief link when a notify port exists. */
export async function notifyBrief(
  issue: number,
  counts: { open: number; chronic: number },
): Promise<{ ok: true; sent: boolean } | StepFailure> {
  "use step";
  const result = await guard(async () => {
    const { notify } = getPorts();
    if (notify === null) return false;
    const repo = getConfig().repo;
    const url = repo === null ? `issue #${issue}` : `https://github.com/${repo.owner}/${repo.repo}/issues/${issue}`;
    await notify.post(renderBriefSlack(url, counts));
    return true;
  });
  return result.ok ? { ok: true, sent: result.value } : result;
}

/** The brief workflow body: no model call. A failed Slack post leaves the written brief standing. */
export async function runBrief(): Promise<SweepOutput> {
  const clock = await readClock();
  if (!clock.ok) return failed(clock);
  const data = await loadBriefData(clock.now);
  if (!data.ok) return failed(data);
  const written = await writeBrief(data, clock.now);
  if (!written.ok) return failed(written);
  const alert = await notifyBrief(written.number, written.counts);
  const brief = { ok: true, brief: written.brief, notified: alert.ok && alert.sent } as const;
  // A failed post is not "no channel configured": say why, still with the brief written.
  return alert.ok ? brief : { ...brief, notifyError: alert.error };
}

/** The workflow body: orchestrates the steps; every I/O and clock read happens inside one. */
export async function runSweep(ctx: SweepCtx): Promise<SweepOutput> {
  const clock = await readClock();
  if (!clock.ok) return failed(clock);
  const nowIso = clock.now;

  const source = await checkSource(ctx);
  if (!source.ok) return failed(source);
  if (source.skipped !== undefined) return SKIPPED_NO_SOURCE;

  const loaded = await loadState(nowIso);
  if (!loaded.ok) return failed(loaded);
  const { cfg, stateIssue, state, mutes, botLogin, open, closed } = loaded;

  const read = await readEvents(ctx, nowIso, state.lastSweepAt);
  if (!read.ok) return failed(read);
  const { volume } = read;

  const split = await clusterAndSplit(read.events, cfg);
  if (!split.ok) return failed(split);
  const verdicts = await askWatcher(ctx, split.undecided);
  const decision = await decide({
    clusters: split.clusters,
    decided: split.decided,
    verdicts,
    state,
    mutes,
    open,
    closed,
    botLogin,
    volume,
    nowIso,
    cfg,
  });
  if (!decision.ok) return failed(decision);
  const { classified, plan, next } = decision;

  const skipped: SkipEntry[] = plan.skipped.map((s) => ({ fp: s.fp, reason: s.reason }));
  for (let n = 0; n < loaded.ignored; n++) skipped.push({ fp: "-", reason: "untrusted comment" });

  let opened = 0;
  let commented = 0;
  const issueFor = new Map<string, number>();

  for (const cluster of plan.open) {
    const out = await openFinding(cluster);
    if (!out.ok) return failed(out);
    issueFor.set(cluster.fingerprint, out.number);
    if (out.outcome === "commented") {
      commented++;
      continue;
    }
    opened++;
    const alert = await notifyAlert(cluster, out.number);
    if (!alert.ok) skipped.push({ fp: cluster.fingerprint, reason: "alert failed" });
  }

  for (const item of plan.comment) {
    const out = await commentFinding(item.issue, item.cluster, item.previousCount);
    if (!out.ok) return failed(out);
    commented++;
  }

  const byFp = new Map(classified.map((c) => [c.fingerprint, c]));
  for (const item of plan.chronicNew) {
    const cluster = byFp.get(item.fp);
    if (item.issue === null || cluster === undefined) continue;
    const out = await markChronic(item.issue, cluster);
    if (!out.ok) return failed(out);
  }

  for (const cluster of plan.investigate) {
    const issue = issueFor.get(cluster.fingerprint);
    if (issue === undefined) continue;
    const recorded = await recordInvestigation(stateIssue, cluster.fingerprint, nowIso);
    if (!recorded.ok) return failed(recorded);
    const prepared = await prepareInvestigation(cluster);
    if (!prepared.ok) return failed(prepared);
    const input = prepared.input;
    const raw = await askInvestigator(ctx, input);
    if (raw === undefined) {
      skipped.push({ fp: cluster.fingerprint, reason: "investigation failed" });
      continue;
    }
    const verified = await verifyResult(raw, input);
    if (!verified.ok) return failed(verified);
    const posted = await postInvestigation(issue, verified.investigation);
    if (!posted.ok) return failed(posted);
  }

  const written = await writeState(stateIssue, next, mutes, nowIso);
  if (!written.ok) return failed(written);

  return {
    ok: true,
    opened,
    commented,
    skipped,
    chronic: plan.chronicNew.map((x) => x.fp),
    heartbeat: { at: nowIso },
    stateWrite: written.stateWrite,
  };
}

export default defineWorkflowTool({
  description:
    "Run one guard sweep (mode sweep) or refresh the daily guard brief (mode brief). Schedule only.",
  inputSchema: z.object({ mode: z.enum(["sweep", "brief"]).optional() }),
  async execute({ mode }, ctx): Promise<SweepOutput> {
    "use workflow";
    const allowed = await authorize(ctx.session.auth.current as Caller);
    if (!allowed.ok) return allowed;
    if (mode === "brief") return runBrief();
    return runSweep(ctx as unknown as SweepCtx);
  },
});
