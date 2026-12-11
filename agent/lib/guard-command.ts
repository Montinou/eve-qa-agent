// Validation and text for the guard's Slack and GitHub commands. A user's fingerprint or
// hours become bot-authored mute and investigated markers, so they are checked here first:
// the anchored FINGERPRINT_RE and whole-number hours make it impossible to smuggle a
// comment delimiter, a space or a newline into a marker. Status and chronic text are
// posted to Slack, so every value from state goes through neutralise and mrkdwn escaping.

import type { GuardCommandInput } from "./types";
import { investigationsLeft } from "./guard-decide";
import { investigatedMarker, muteMarker, type GuardState } from "./guard-state";
import { neutralise } from "./untrusted";

export const FINGERPRINT_RE = /^([0-9a-f]{64}|integrity:[a-z0-9-]{1,60})$/;

const HOUR_MS = 60 * 60 * 1000;
// Mirrors the GUARD_MAX_INVESTIGATIONS default in config.ts; statusText takes the real value.
const DEFAULT_MAX_INVESTIGATIONS = 2;
const LINE_MAX = 200;
// Slack mrkdwn has no escape for these three, so each is replaced by a full-width look-alike.
const MRKDWN_LOOKALIKE: Record<string, string> = { "*": "＊", _: "＿", "~": "～" };

export type CommandCheck = { ok: true } | { ok: false; error: string };

const fail = (error: string): CommandCheck => ({ ok: false, error });

export function validateCommand(i: GuardCommandInput): CommandCheck {
  if (i.fingerprint !== undefined && !FINGERPRINT_RE.test(i.fingerprint)) {
    return fail("fingerprint is not a valid fingerprint");
  }
  if (i.command === "mute") {
    if (i.fingerprint === undefined) return fail("mute needs a fingerprint");
    if (i.hours === undefined || !Number.isSafeInteger(i.hours) || i.hours <= 0) {
      return fail("mute needs a positive whole number of hours");
    }
  }
  if (i.command === "investigate" && i.fingerprint === undefined) {
    return fail("investigate needs a fingerprint");
  }
  return { ok: true };
}

export function clampMute(hours: number, max: number): { hours: number; clamped: boolean } {
  return hours > max ? { hours: max, clamped: true } : { hours, clamped: false };
}

function assertFingerprint(fp: string): void {
  if (!FINGERPRINT_RE.test(fp)) throw new Error("invalid fingerprint");
}

function assertHours(hours: number): void {
  if (!Number.isSafeInteger(hours) || hours <= 0) throw new Error("hours must be a positive whole number");
}

export function muteComment(fp: string, now: Date, hours: number): string {
  assertFingerprint(fp);
  assertHours(hours);
  const until = new Date(now.getTime() + hours * HOUR_MS);
  if (Number.isNaN(until.getTime())) throw new Error("mute window is out of range");
  const untilIso = until.toISOString();
  return `Muted until ${untilIso} (${hours} hours).\n\n${muteMarker(fp, untilIso)}\n`;
}

export function investigatedComment(fp: string, now: Date): string {
  assertFingerprint(fp);
  const at = now.toISOString();
  return `Investigated at ${at}.\n\n${investigatedMarker(fp, at)}\n`;
}

// Neutralise first and clip after: neutralise can lengthen text (every "@" gains a character).
function clip(text: string, max: number): string {
  if (text.length <= max) return text;
  let out = text.slice(0, max);
  const last = out.charCodeAt(out.length - 1);
  if (last >= 0xd800 && last <= 0xdbff) out = out.slice(0, -1);
  return out;
}

// Whitespace (newlines included) collapses to one space so an untrusted value stays on its own line.
const slackLine = (text: string): string =>
  clip(
    neutralise(text, "slack")
      .replace(/[*_~]/g, (c) => MRKDWN_LOOKALIKE[c] ?? c)
      .replace(/\s+/g, " "),
    LINE_MAX,
  );

export function statusText(
  state: GuardState,
  openCount: number,
  now: Date,
  maxInvestigations: number = DEFAULT_MAX_INVESTIGATIONS,
): string {
  const chronicCount = Object.values(state.fingerprints).filter((e) => e.chronic).length;
  const left = investigationsLeft(state, now, maxInvestigations);
  return [
    "Guard status",
    `- Last sweep: ${slackLine(state.lastSweepAt ?? "never")}`,
    `- Open guard issues: ${openCount}`,
    `- Chronic fingerprints: ${chronicCount}`,
    `- Investigations left: ${left} of ${maxInvestigations}`,
  ].join("\n");
}

export function chronicText(state: GuardState): string {
  const lines = Object.entries(state.fingerprints)
    .filter(([, e]) => e.chronic)
    .map(([fp, e]) => `- ${slackLine(fp)} (${slackLine(e.class)}): ${slackLine(e.summary)}`);
  if (lines.length === 0) return "No chronic errors.";
  return ["Chronic errors:", ...lines].join("\n");
}
