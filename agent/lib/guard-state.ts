// The guard's state issue and the bot-authored markers it reads. Markers and the
// state JSON are a contract other code parses: a marker counts only when its
// comment or issue body is authored by the bot itself (login and type Bot).

import { z } from "zod";
import { GuardClassSchema, type Author, type GuardClass, type Issue, type IssueComment } from "./types";

export const STATE_MARKER = "<!-- qa-agent:guard-state -->";
export const BRIEF_MARKER = "<!-- qa-agent:guard-brief -->";

const STATE_TITLE = "Guard state";
const HOUR_MS = 60 * 60 * 1000;
const INVESTIGATION_TTL_MS = HOUR_MS;
const JSON_FENCE = /```json\n([\s\S]*?)\n```/;
const FP_RE = /<!-- qa-agent:fp=([A-Za-z0-9_-]+) -->/;
const INTEGRITY_RE = /<!-- qa-agent:integrity id=(\S+) -->/;
// The fingerprint is a 64-hex or `integrity:<id>` (the guard-command shape), besides the legacy token.
const MARKER_FP = "((?:integrity:[a-z0-9-]{1,60})|[A-Za-z0-9_-]+)";
const MUTE_RE = new RegExp(`<!-- qa-agent:mute fp=${MARKER_FP} until=(\\S+) -->`, "g");
const INVESTIGATED_RE = new RegExp(`<!-- qa-agent:investigated fp=${MARKER_FP} at=([^\\s#]+) -->`, "g");

export const fpMarker = (fp: string): string => `<!-- qa-agent:fp=${fp} -->`;
export const integrityMarker = (id: string): string => `<!-- qa-agent:integrity id=${id} -->`;
export const muteMarker = (fp: string, untilIso: string): string =>
  `<!-- qa-agent:mute fp=${fp} until=${untilIso} -->`;
export const investigatedMarker = (fp: string, atIso: string): string =>
  `<!-- qa-agent:investigated fp=${fp} at=${atIso} -->`;

export const parseFpMarker = (body: string): string | null => body.match(FP_RE)?.[1] ?? null;
export const parseIntegrityMarker = (body: string): string | null => body.match(INTEGRITY_RE)?.[1] ?? null;

export function isBotAuthored(a: Author, botLogin: string): boolean {
  return a.login === botLogin && a.type === "Bot";
}

const SampleSchema = z.object({
  at: z.string(),
  failures: z.number(),
  volume: z.number().nullable(),
});

const FingerprintSchema = z.object({
  class: GuardClassSchema,
  route: z.string().nullable(),
  summary: z.string(),
  lastAlertAt: z.string().nullable(),
  lastSeenAt: z.string(),
  samples: z.array(SampleSchema),
  chronic: z.boolean(),
});

export const GuardStateSchema = z.object({
  version: z.literal(1),
  lastSweepAt: z.string().nullable(),
  sweepTimes: z.array(z.string()),
  investigations: z.array(z.string()),
  fingerprints: z.record(z.string(), FingerprintSchema),
});
export type GuardState = z.infer<typeof GuardStateSchema>;

export function emptyState(): GuardState {
  return { version: 1, lastSweepAt: null, sweepTimes: [], investigations: [], fingerprints: {} };
}

export function findStateIssue(issues: Issue[], botLogin: string): Issue | null {
  return (
    issues.find(
      (i) => i.title === STATE_TITLE && i.body.includes(STATE_MARKER) && isBotAuthored(i.author, botLogin),
    ) ?? null
  );
}

// The JSON is escaped so no "<!--" or "-->" can appear in a rendered body: a
// summary that carries a forged marker stays inert text after the round-trip.
export function renderStateBody(s: GuardState): string {
  const json = JSON.stringify(s, null, 2).replace(/</g, "\\u003c").replace(/>/g, "\\u003e");
  return `${STATE_MARKER}\n\`\`\`json\n${json}\n\`\`\`\n`;
}

export function parseStateBody(body: string): GuardState {
  const block = body.match(JSON_FENCE);
  if (!block) return emptyState();
  let raw: unknown;
  try {
    raw = JSON.parse(block[1]);
  } catch {
    return emptyState();
  }
  const parsed = GuardStateSchema.safeParse(raw);
  return parsed.success ? parsed.data : emptyState();
}

export function foldComments(
  s: GuardState,
  comments: IssueComment[],
  botLogin: string,
  now: Date,
  maxMuteHours: number,
): { state: GuardState; mutes: Record<string, string>; ignored: number } {
  const mutes: Record<string, string> = {};
  const investigations = [...s.investigations];
  let ignored = 0;

  for (const c of comments) {
    const muteHits = [...c.body.matchAll(MUTE_RE)];
    const investigatedHits = [...c.body.matchAll(INVESTIGATED_RE)];
    if (muteHits.length === 0 && investigatedHits.length === 0) continue;
    if (!isBotAuthored(c.author, botLogin)) {
      ignored++;
      continue;
    }
    // The ceiling is anchored to the comment, not to the sweep: the same comment is
    // re-folded every sweep, so a `now`-based ceiling would move forward each time.
    const created = Date.parse(c.createdAt);
    for (const [, fp, until] of muteHits) {
      const t = Date.parse(until);
      if (Number.isNaN(t) || Number.isNaN(created)) continue;
      const ceiling = created + maxMuteHours * HOUR_MS;
      const clamped = t > ceiling ? new Date(ceiling).toISOString() : until;
      const prev = mutes[fp];
      if (prev === undefined || Date.parse(clamped) > Date.parse(prev)) mutes[fp] = clamped;
    }
    for (const [, fp, at] of investigatedHits) {
      if (Number.isNaN(Date.parse(at))) continue;
      const entry = `${at}#${fp}`;
      if (!investigations.includes(entry)) investigations.push(entry);
    }
  }

  return { state: { ...s, investigations }, mutes, ignored };
}

export function isMuted(fp: string, mutes: Record<string, string>, now: Date): boolean {
  const until = mutes[fp];
  return until !== undefined && Date.parse(until) > now.getTime();
}

// An investigations entry is `<iso>#<fp>`; a legacy entry is a bare ISO time. NaN when unparseable.
export function investigationTime(entry: string): number {
  const hash = entry.indexOf("#");
  return Date.parse(hash === -1 ? entry : entry.slice(0, hash));
}

export function windowSweeps(s: GuardState, now: Date, windowHours: number): number {
  const cutoff = now.getTime() - windowHours * HOUR_MS;
  return s.sweepTimes.filter((t) => Date.parse(t) >= cutoff).length;
}

export function recordSweep(
  s: GuardState,
  now: Date,
  seen: Array<{ fp: string; class: GuardClass; route: string | null; summary: string; failures: number; volume: number | null }>,
): GuardState {
  const nowIso = now.toISOString();
  const cutoff = now.getTime() - INVESTIGATION_TTL_MS;
  const fingerprints = { ...s.fingerprints };
  for (const o of seen) {
    const prev = fingerprints[o.fp] ?? s.fingerprints[o.fp];
    fingerprints[o.fp] = {
      class: o.class,
      route: o.route,
      summary: o.summary,
      lastAlertAt: prev?.lastAlertAt ?? null,
      lastSeenAt: nowIso,
      samples: [...(prev?.samples ?? []), { at: nowIso, failures: o.failures, volume: o.volume }],
      chronic: prev?.chronic ?? false,
    };
  }
  return {
    ...s,
    lastSweepAt: nowIso,
    sweepTimes: [...s.sweepTimes, nowIso],
    investigations: s.investigations.filter((t) => investigationTime(t) >= cutoff),
    fingerprints,
  };
}

function evictOldest(fps: GuardState["fingerprints"]): GuardState["fingerprints"] {
  const [oldest] = Object.entries(fps).reduce((a, b) => (Date.parse(b[1].lastSeenAt) < Date.parse(a[1].lastSeenAt) ? b : a));
  const next = { ...fps };
  delete next[oldest];
  return next;
}

export function pruneState(
  s: GuardState,
  now: Date,
  cfg: { windowHours: number; cooldownMinutes: number; maxChars: number },
  mutes: Record<string, string>,
): GuardState {
  const windowStart = now.getTime() - cfg.windowHours * HOUR_MS;
  const cooldownMs = cfg.cooldownMinutes * 60 * 1000;
  const keep = Math.ceil(cfg.windowHours);
  const fingerprints: GuardState["fingerprints"] = {};

  for (const [fp, e] of Object.entries(s.fingerprints)) {
    const recent = e.samples.some((x) => Date.parse(x.at) >= windowStart);
    const inCooldown = e.lastAlertAt !== null && now.getTime() - Date.parse(e.lastAlertAt) < cooldownMs;
    if (!recent && !isMuted(fp, mutes, now) && !inCooldown) continue;
    fingerprints[fp] = { ...e, samples: e.samples.slice(Math.max(0, e.samples.length - keep)) };
  }

  let out: GuardState = {
    ...s,
    sweepTimes: s.sweepTimes.filter((t) => Date.parse(t) >= windowStart),
    fingerprints,
  };
  while (Object.keys(out.fingerprints).length > 0 && renderStateBody(out).length > cfg.maxChars) {
    out = { ...out, fingerprints: evictOldest(out.fingerprints) };
  }
  return out;
}

export type StateIo = {
  read(): Promise<{ body: string; updatedAt: string }>;
  patch(body: string): Promise<void>;
};

export async function writeStateOptimistic(
  io: StateIo,
  merge: (current: GuardState) => GuardState,
): Promise<{ written: true } | { written: false; skipped: "state conflict" }> {
  for (let attempt = 0; attempt < 2; attempt++) {
    const first = await io.read();
    const next = merge(parseStateBody(first.body));
    const recheck = await io.read();
    if (recheck.updatedAt === first.updatedAt) {
      await io.patch(renderStateBody(next));
      return { written: true };
    }
  }
  return { written: false, skipped: "state conflict" };
}
