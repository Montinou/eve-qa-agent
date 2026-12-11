// Renders guard findings into GitHub issues, comments and Slack alerts. This module is the
// only writer of untrusted error text into those channels: every message, stack, route,
// release, evidence, hypothesis and quote passes through neutralise() for its target, and
// the only marker a body carries is the real fpMarker for the cluster fingerprint.

import { fpMarker } from "./guard-state";
import { neutralise, type NeutraliseTarget } from "./untrusted";
import type { ClassifiedCluster, Investigation } from "./types";

export const GUARD_LABEL = "qa-guard";
export const TITLE_MAX = 120;
const SLACK_FIELD_MAX = 200;
const SLACK_ROUTES_MAX = 3;
const NO_HYPOTHESIS = "_There is no verified hypothesis._";

const oneLine = (text: string): string => text.replace(/\s+/g, " ").trim();

// Cuts to `max` UTF-16 units without leaving half of a surrogate pair at the end.
function clip(text: string, max: number): string {
  if (text.length <= max) return text;
  let out = text.slice(0, max);
  const last = out.charCodeAt(out.length - 1);
  if (last >= 0xd800 && last <= 0xdbff) out = out.slice(0, -1);
  return out;
}

const safe = (text: string, target: NeutraliseTarget): string => neutralise(text, target);

// A fenced block whose fence is longer than any backtick run inside it, so the content
// cannot close the block and start writing markdown of its own.
function fenced(text: string): string {
  const longest = Math.max(0, ...(text.match(/`+/g) ?? []).map((run) => run.length));
  const fence = "`".repeat(Math.max(3, longest + 1));
  return `${fence}\n${text}\n${fence}`;
}

const untrustedBlock = (label: string, text: string): string =>
  `**${label}**\n${fenced(safe(text, "github"))}`;

function stats(c: ClassifiedCluster): string {
  const lines = [
    `- Class: ${c.class}`,
    `- Severity: ${c.severity ?? "none"}`,
    `- Occurrences: ${c.count}`,
  ];
  if (c.status !== null) lines.push(`- Status: ${c.status}`);
  lines.push(`- Client reported: ${c.clientReported ? "yes" : "no"}`);
  return lines.join("\n");
}

function titleOf(c: ClassifiedCluster): string {
  const first = oneLine(safe(c.messages[0] ?? "unknown error", "github")) || "unknown error";
  return clip(`[guard] ${first}`, TITLE_MAX);
}

export function renderFindingIssue(c: ClassifiedCluster): { title: string; body: string; labels: string[] } {
  const parts = [fpMarker(c.fingerprint), "## Production error", stats(c)];
  if (c.release !== null) parts.push(untrustedBlock("Release", oneLine(c.release)));
  if (c.routes.length > 0) parts.push(untrustedBlock("Routes", c.routes.map(oneLine).join("\n")));
  if (c.messages.length > 0) parts.push(untrustedBlock("Messages", c.messages.join("\n")));
  if (c.stack !== null) parts.push(untrustedBlock("Stack", c.stack));
  if (c.evidence !== null) parts.push(untrustedBlock("Classifier evidence", c.evidence));
  return { title: titleOf(c), body: parts.join("\n\n") + "\n", labels: [GUARD_LABEL] };
}

export function renderInvestigation(inv: Investigation | null): string {
  if (inv === null) return NO_HYPOTHESIS;
  const parts = [
    `**Hypothesis** (confidence ${inv.confidence})`,
    fenced(safe(inv.hypothesis, "github")),
  ];
  if (inv.evidence.length > 0) {
    parts.push("**Evidence**", ...inv.evidence.map((quote) => fenced(safe(quote, "github"))));
  }
  return parts.join("\n\n");
}

export function renderGrowthComment(c: ClassifiedCluster, previousCount: number): string {
  return [
    fpMarker(c.fingerprint),
    `Occurrences grew from ${previousCount} to ${c.count}.`,
    stats(c),
    untrustedBlock("Latest message", c.messages[0] ?? "unknown error"),
  ].join("\n\n") + "\n";
}

export function renderChronicComment(c: ClassifiedCluster): string {
  return [
    fpMarker(c.fingerprint),
    `This error keeps recurring across sweeps: ${c.count} occurrences so far.`,
    stats(c),
    untrustedBlock("Latest message", c.messages[0] ?? "unknown error"),
  ].join("\n\n") + "\n";
}

const slackField = (text: string): string =>
  safe(clip(oneLine(text).replace(/`/g, "'"), SLACK_FIELD_MAX), "slack");

export function renderSlackAlert(c: ClassifiedCluster, issueUrl: string): string {
  const lines = [
    `Guard finding (${c.severity ?? "none"}, ${c.count} occurrences): ${slackField(c.messages[0] ?? "unknown error")}`,
  ];
  if (c.routes.length > 0) {
    const shown = c.routes.slice(0, SLACK_ROUTES_MAX).map(slackField).join(", ");
    lines.push(`Routes: ${shown}`);
  }
  if (c.release !== null) lines.push(`Release: ${slackField(c.release)}`);
  lines.push(`Issue: ${safe(issueUrl, "slack")}`);
  return lines.join("\n");
}
