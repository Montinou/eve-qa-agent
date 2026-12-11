// Decisions the guard takes from its state and the issue tracker: the cooldown
// before re-alerting, the cooldown after a human closes an issue, which open issue
// already covers a fingerprint or integrity rule, growth, chronic detection and the
// investigation budget. Markers count only in bot-authored issues (isBotAuthored).

import type { Issue } from "./types";
import {
  investigationTime,
  isBotAuthored,
  parseFpMarker,
  parseIntegrityMarker,
  windowSweeps,
  type GuardState,
} from "./guard-state";

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
const INVESTIGATION_BUDGET_MS = HOUR_MS;

export type IssueKey = { fp?: string; integrityId?: string };

function markerMatches(key: IssueKey, body: string): boolean {
  if (key.fp !== undefined && parseFpMarker(body) === key.fp) return true;
  if (key.integrityId !== undefined && parseIntegrityMarker(body) === key.integrityId) return true;
  return false;
}

export function inCooldown(lastAlertAt: string | null, now: Date, cooldownMinutes: number): boolean {
  if (lastAlertAt === null) return false;
  return now.getTime() - Date.parse(lastAlertAt) < cooldownMinutes * MINUTE_MS;
}

export function closedRecently(
  key: IssueKey,
  closed: Issue[],
  botLogin: string,
  now: Date,
  cooldownMinutes: number,
): boolean {
  const cooldownMs = cooldownMinutes * MINUTE_MS;
  return closed.some(
    (i) =>
      i.closedAt !== null &&
      isBotAuthored(i.author, botLogin) &&
      markerMatches(key, i.body) &&
      now.getTime() - Date.parse(i.closedAt) < cooldownMs,
  );
}

export function openIssueFor(key: IssueKey, open: Issue[], botLogin: string): Issue | null {
  return open.find((i) => isBotAuthored(i.author, botLogin) && markerMatches(key, i.body)) ?? null;
}

// The one growth rule: there must have been a previous occurrence to grow from.
export function grew(previous: number | null, count: number, factor: number): boolean {
  return previous !== null && previous > 0 && count >= previous * factor;
}

export function chronicFingerprints(
  s: GuardState,
  now: Date,
  volume: Record<string, number>,
  cfg: { windowHours: number; ratio: number; errorRate: number; minSweeps: number },
): Set<string> {
  const chronic = new Set<string>();
  const sweeps = windowSweeps(s, now, cfg.windowHours);
  if (sweeps === 0 || sweeps < cfg.minSweeps) return chronic;

  const windowStart = now.getTime() - cfg.windowHours * HOUR_MS;
  const seen = Object.entries(s.fingerprints)
    .map(([fp, e]) => ({ fp, e, samples: e.samples.filter((x) => Date.parse(x.at) >= windowStart) }))
    .filter((x) => x.samples.length > 0);

  // The state body caps the retained sweep times, so a sample older than the oldest retained sweep has no
  // sweep in the denominator and must not count in the numerator either. The route failure rate below is
  // unaffected: its volume covers the whole window, so its failures do too.
  const oldestSweep = Math.min(...s.sweepTimes.map((t) => Date.parse(t)).filter((t) => t >= windowStart));
  for (const { fp, samples } of seen) {
    const sweepsWithSample = new Set(samples.filter((x) => Date.parse(x.at) >= oldestSweep).map((x) => x.at)).size;
    if (sweepsWithSample / sweeps >= cfg.ratio) chronic.add(fp);
  }

  if (Object.keys(volume).length > 0) {
    const failuresByRoute = new Map<string, number>();
    for (const { e, samples } of seen) {
      if (e.route === null) continue;
      const failures = samples.reduce((n, x) => n + x.failures, 0);
      failuresByRoute.set(e.route, (failuresByRoute.get(e.route) ?? 0) + failures);
    }
    const hotRoutes = new Set<string>();
    for (const [route, failures] of failuresByRoute) {
      const requests = volume[route];
      if (typeof requests === "number" && requests > 0 && failures / requests >= cfg.errorRate) {
        hotRoutes.add(route);
      }
    }
    for (const { fp, e } of seen) {
      if (e.route !== null && hotRoutes.has(e.route)) chronic.add(fp);
    }
  }

  return chronic;
}

export function investigationsLeft(s: GuardState, now: Date, max: number): number {
  const cutoff = now.getTime() - INVESTIGATION_BUDGET_MS;
  const used = s.investigations.filter((entry) => {
    const t = investigationTime(entry);
    return !Number.isNaN(t) && t >= cutoff;
  }).length;
  return Math.max(0, max - used);
}
