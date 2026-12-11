// Deterministic planner for one guard sweep (spec sweep steps 5 to 8). It decides which
// clusters open a new issue, which get a growth comment, which become chronic and which
// are investigated, and it computes the state the sweep leaves behind. It calls no
// network and writes nothing: the caller performs the writes the plan describes.

import type { Config } from "./config";
import { classifyByRules, applyWatcherVerdicts, severityOf } from "./guard-classify";
import {
  chronicFingerprints,
  closedRecently,
  grew,
  inCooldown,
  investigationsLeft,
  openIssueFor,
} from "./guard-decide";
import { isMuted, recordSweep, type GuardState } from "./guard-state";
import { neutralise } from "./untrusted";
import type {
  ClassifiedCluster,
  GuardClass,
  GuardCluster,
  Issue,
  Severity,
  WatcherVerdicts,
} from "./types";

const SEVERITY_RANK: Record<Severity, number> = { low: 0, high: 1, critical: 2 };
const UNKNOWN_SUMMARY = "unknown error";

export type SkipReason =
  | "muted"
  | "cooldown"
  | "closed recently"
  | "below severity"
  | "internal"
  | "chronic"
  | "has issue";

export type SweepPlan = {
  open: ClassifiedCluster[];
  comment: Array<{ cluster: ClassifiedCluster; issue: number; previousCount: number }>;
  chronicNew: Array<{ fp: string; issue: number | null }>;
  investigate: ClassifiedCluster[];
  skipped: Array<{ fp: string; reason: SkipReason }>;
};

// Failures of the most recent sample before this sweep, the baseline for growth.
function previousCountOf(state: GuardState, fp: string): number | null {
  const samples = state.fingerprints[fp]?.samples ?? [];
  return samples.length === 0 ? null : samples[samples.length - 1].failures;
}

export function splitForWatcher(
  clusters: GuardCluster[],
  cfg: Config,
): { decided: Map<string, GuardClass>; undecided: GuardCluster[] } {
  const decided = new Map<string, GuardClass>();
  const undecided: GuardCluster[] = [];
  for (const c of clusters) {
    const byRule = classifyByRules(c, { userRoutes: cfg.guardUserRoutes });
    if (byRule === null) undecided.push(c);
    else decided.set(c.fingerprint, byRule);
  }
  return { decided, undecided };
}

// Rule decisions stand. Undecided clusters take the watcher's verdict when it carries
// evidence from the cluster, and are internal when the watcher failed (verdicts null).
// Noise is dropped here, so nothing downstream sees it.
export function classify(
  clusters: GuardCluster[],
  decided: Map<string, GuardClass>,
  verdicts: WatcherVerdicts | null,
  state: GuardState,
  cfg: Config,
): ClassifiedCluster[] {
  const undecided = clusters.filter((c) => !decided.has(c.fingerprint));
  const judged = verdicts === null ? null : applyWatcherVerdicts(undecided, verdicts);
  const out: ClassifiedCluster[] = [];
  for (const c of clusters) {
    const byRule = decided.get(c.fingerprint);
    let cls: GuardClass;
    let evidence: string | null = null;
    if (byRule !== undefined) {
      cls = byRule;
    } else if (judged === null) {
      cls = "internal";
    } else {
      const j = judged.get(c.fingerprint);
      cls = j?.class ?? "internal";
      evidence = j?.evidence ?? null;
    }
    if (cls === "noise") continue;
    const severity = severityOf(cls, c.count, previousCountOf(state, c.fingerprint), {
      criticalCount: cfg.guardCriticalCount,
      growthFactor: cfg.guardGrowthFactor,
    });
    out.push({ ...c, class: cls, severity, evidence });
  }
  return out;
}

// The state after this sweep is recorded, so chronic detection counts the sweep being
// planned. planSweep and nextState both build it the same way, so the flags they decide
// on match the flags they store.
function recordedState(
  state: GuardState,
  clusters: ClassifiedCluster[],
  volume: Record<string, number>,
  now: Date,
): GuardState {
  return recordSweep(
    state,
    now,
    clusters.map((c) => {
      const route = c.routes[0] ?? null;
      const routeVolume = route === null ? undefined : volume[route];
      return {
        fp: c.fingerprint,
        class: c.class,
        route,
        summary: neutralise(c.messages[0] ?? UNKNOWN_SUMMARY, "github"),
        failures: c.count,
        volume: typeof routeVolume === "number" ? routeVolume : null,
      };
    }),
  );
}

function chronicSetOf(
  recorded: GuardState,
  now: Date,
  volume: Record<string, number>,
  cfg: Config,
): Set<string> {
  return chronicFingerprints(recorded, now, volume, {
    windowHours: cfg.guardChronicWindowHours,
    ratio: cfg.guardChronicRatio,
    errorRate: cfg.guardChronicErrorRate,
    minSweeps: cfg.guardChronicMinSweeps,
  });
}

export function planSweep(i: {
  clusters: ClassifiedCluster[];
  state: GuardState;
  mutes: Record<string, string>;
  open: Issue[];
  closed: Issue[];
  botLogin: string;
  volume: Record<string, number>;
  now: Date;
  cfg: Config;
}): SweepPlan {
  const { clusters, state, mutes, open, closed, botLogin, volume, now, cfg } = i;
  const cooldown = cfg.guardCooldownMinutes;
  const chronic = chronicSetOf(recordedState(state, clusters, volume, now), now, volume, cfg);

  const plan: SweepPlan = { open: [], comment: [], chronicNew: [], investigate: [], skipped: [] };
  const skip = (fp: string, reason: SkipReason) => plan.skipped.push({ fp, reason });

  for (const c of clusters) {
    const fp = c.fingerprint;
    const prev = state.fingerprints[fp];

    if (isMuted(fp, mutes, now)) {
      skip(fp, "muted");
      continue;
    }
    if (inCooldown(prev?.lastAlertAt ?? null, now, cooldown)) {
      skip(fp, "cooldown");
      continue;
    }
    if (closedRecently({ fp }, closed, botLogin, now, cooldown)) {
      skip(fp, "closed recently");
      continue;
    }
    if (c.class === "internal") {
      skip(fp, "internal");
      continue;
    }
    if (c.severity === null || SEVERITY_RANK[c.severity] < SEVERITY_RANK[cfg.guardMinSeverity]) {
      skip(fp, "below severity");
      continue;
    }

    const existing = openIssueFor({ fp }, open, botLogin);
    const isChronic = chronic.has(fp);
    if (isChronic && prev?.chronic !== true) {
      plan.chronicNew.push({ fp, issue: existing?.number ?? null });
    }

    if (existing) {
      const previousCount = previousCountOf(state, fp);
      if (previousCount !== null && grew(previousCount, c.count, cfg.guardGrowthFactor)) {
        plan.comment.push({ cluster: c, issue: existing.number, previousCount });
      } else {
        skip(fp, "has issue");
      }
      continue;
    }

    if (isChronic) {
      skip(fp, "chronic");
      continue;
    }
    plan.open.push(c);
  }

  const budget = investigationsLeft(state, now, cfg.guardMaxInvestigations);
  plan.investigate = plan.open.filter((c) => c.severity === "critical").slice(0, budget);
  return plan;
}

export function nextState(
  state: GuardState,
  plan: SweepPlan,
  clusters: ClassifiedCluster[],
  volume: Record<string, number>,
  now: Date,
  cfg: Config,
): GuardState {
  const recorded = recordedState(state, clusters, volume, now);
  const chronic = chronicSetOf(recorded, now, volume, cfg);
  const alerted = new Set([
    ...plan.open.map((c) => c.fingerprint),
    ...plan.comment.map((x) => x.cluster.fingerprint),
  ]);
  const announced = new Set(plan.chronicNew.map((x) => x.fp));
  const nowIso = now.toISOString();

  // A chronic flag is stored only once it has been announced (or was already stored), so a
  // fingerprint that turned chronic in a skipped sweep is announced on the next eligible one.
  const fingerprints: GuardState["fingerprints"] = {};
  for (const [fp, e] of Object.entries(recorded.fingerprints)) {
    fingerprints[fp] = {
      ...e,
      chronic: chronic.has(fp) && (e.chronic || announced.has(fp)),
      lastAlertAt: alerted.has(fp) ? nowIso : e.lastAlertAt,
    };
  }
  return { ...recorded, fingerprints };
}
