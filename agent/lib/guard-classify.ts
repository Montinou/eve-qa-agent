import noise from "../../guard/noise.json";
import { topAppFrame } from "./fingerprint";
import type { GuardClass, GuardCluster, Severity, WatcherVerdicts } from "./types";

export const NOISE_PATTERNS: RegExp[] = (noise as string[]).map((source) => new RegExp(source));

/** `**` matches across segments, `*` within one segment. */
function globToRegExp(glob: string): RegExp {
  const body = glob
    .split("**")
    .map((part) => part.split("*").map((s) => s.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join("[^/]*"))
    .join(".*");
  return new RegExp(`^${body}$`);
}

const matchesAny = (route: string, globs: string[]): boolean => globs.some((g) => globToRegExp(g).test(route));

export function classifyByRules(c: GuardCluster, cfg: { userRoutes: string[] }): GuardClass | null {
  const serverError = c.status !== null && c.status >= 500 && c.status <= 599;
  if ((serverError && c.routes.some((r) => matchesAny(r, cfg.userRoutes))) || c.clientReported) {
    return "user_facing";
  }
  if (c.messages.some((m) => NOISE_PATTERNS.some((p) => p.test(m)))) return "noise";
  if (c.routes.length === 0 && !c.clientReported && topAppFrame(c.stack ?? undefined) === null) return "internal";
  return null;
}

export function isEvidence(quote: string, haystacks: string[]): boolean {
  return quote !== "" && haystacks.some((h) => h.includes(quote));
}

export function applyWatcherVerdicts(
  undecided: GuardCluster[],
  v: WatcherVerdicts,
): Map<string, { class: GuardClass; evidence: string | null }> {
  const out = new Map<string, { class: GuardClass; evidence: string | null }>();
  for (const c of undecided) {
    const verdict = v.verdicts.find((x) => x.fingerprint === c.fingerprint);
    const haystacks = c.stack === null ? c.messages : [...c.messages, c.stack];
    out.set(
      c.fingerprint,
      verdict && isEvidence(verdict.evidence, haystacks)
        ? { class: verdict.class, evidence: verdict.evidence }
        : { class: "internal", evidence: null },
    );
  }
  return out;
}

export function severityOf(
  cls: GuardClass,
  count: number,
  previousCount: number | null,
  cfg: { criticalCount: number; growthFactor: number },
): Severity | null {
  if (cls === "noise") return null;
  if (cls === "internal") return "low";
  const grew = previousCount !== null && previousCount > 0 && count >= previousCount * cfg.growthFactor;
  return count >= cfg.criticalCount || grew ? "critical" : "high";
}
