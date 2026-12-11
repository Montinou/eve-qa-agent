// Composes the guard brief: one bot-maintained GitHub issue that summarises the open guard
// findings, chronic fingerprints, internal clusters and the 7-day trend. Everything
// deterministic: the same inputs always produce the same text. Titles and summaries come
// from untrusted error text, so they pass through neutralise() and clip() and sit inside
// fenced blocks, the same way guard-render.ts writes them.

import { GUARD_LABEL, TITLE_MAX } from "./guard-render";
import {
  BRIEF_MARKER,
  isBotAuthored,
  parseFpMarker,
  parseIntegrityMarker,
  type GuardState,
} from "./guard-state";
import { neutralise } from "./untrusted";
import type { Issue } from "./types";

export const BRIEF_TITLE = "Guard brief";
const SECTION_ITEMS_SHOWN = 50;
const SUMMARY_MAX = 200;
const ROUTE_MAX = 300;
const FP_MAX = 64;
const BACKTICK_RUN_MAX = 10;
const BACKTICK_RUN = new RegExp("`{" + (BACKTICK_RUN_MAX + 1) + ",}", "g");

// Slack's mrkdwn reads * _ and ~ as formatting. Slack has no backslash escape for them,
// so each becomes a fullwidth lookalike that the parser does not treat as markup.
const MRKDWN_LOOKALIKE: Record<string, string> = { "*": "＊", _: "＿", "~": "～" };

export type BriefInput = {
  open: Issue[];
  closedLast7Days: Issue[];
  openedLast7Days: number;
  state: GuardState;
  botLogin: string;
  now: Date;
};

export type Brief = { title: typeof BRIEF_TITLE; body: string; labels: [typeof GUARD_LABEL] };

const oneLine = (text: string): string => text.replace(/\s+/g, " ").trim();

// Cuts to `max` UTF-16 units without leaving half of a surrogate pair at the end.
function clip(text: string, max: number): string {
  if (text.length <= max) return text;
  const cut = text.slice(0, max);
  const last = cut.charCodeAt(cut.length - 1);
  return last >= 0xd800 && last <= 0xdbff ? cut.slice(0, -1) : cut;
}

// Neutralise first and clip after: neutralise can lengthen text (every "@" gains a character).
const untrustedLine = (text: string, max: number): string =>
  clip(neutralise(oneLine(text), "github"), max);

// A fence longer than any backtick run inside, so the content cannot close the block.
function fenced(text: string): string {
  const shortened = text.replace(BACKTICK_RUN, "`".repeat(BACKTICK_RUN_MAX));
  const longest = Math.max(0, ...(shortened.match(/`+/g) ?? []).map((run) => run.length));
  const fence = "`".repeat(Math.max(3, longest + 1));
  return `${fence}\n${shortened}\n${fence}`;
}

function section(heading: string, lines: string[]): string {
  const shown = lines.slice(0, SECTION_ITEMS_SHOWN);
  const more = lines.length - shown.length;
  if (shown.length === 0) return `## ${heading}\n\n_None._`;
  const extra = more > 0 ? `\n...and ${more} more` : "";
  return `## ${heading}\n\n${fenced(shown.join("\n") + extra)}`;
}

export function composeBrief(i: BriefInput): Brief {
  // Only bot-authored findings and integrity issues count: a user-filed issue never lands here.
  const findings = i.open.filter(
    (x) =>
      isBotAuthored(x.author, i.botLogin) &&
      (parseFpMarker(x.body) !== null || parseIntegrityMarker(x.body) !== null),
  );
  const fingerprints = Object.entries(i.state.fingerprints);
  const fpLine = (fp: string, e: GuardState["fingerprints"][string]): string =>
    `${untrustedLine(fp, FP_MAX)} | ${e.class} | ${untrustedLine(e.route ?? "-", ROUTE_MAX)} | ${untrustedLine(e.summary, SUMMARY_MAX)}`;

  const parts = [
    BRIEF_MARKER,
    `Updated ${i.now.toISOString()}`,
    section(
      "Open guard issues",
      findings.map((x) => `#${x.number} ${untrustedLine(x.title, TITLE_MAX)}`),
    ),
    section(
      "Chronic fingerprints",
      fingerprints.filter(([, e]) => e.chronic).map(([fp, e]) => fpLine(fp, e)),
    ),
    section(
      "Internal clusters",
      fingerprints.filter(([, e]) => e.class === "internal").map(([fp, e]) => fpLine(fp, e)),
    ),
    `## 7-day trend\n\nopened ${i.openedLast7Days}, closed ${i.closedLast7Days.length}`,
  ];

  return {
    title: BRIEF_TITLE,
    body: parts.join("\n\n") + "\n",
    labels: [GUARD_LABEL],
  };
}

// The brief issue is found only when the bot wrote it: a user copy with the same title and
// marker is ignored, so nobody can make the bot update their issue instead of its own.
export function findBriefIssue(open: Issue[], botLogin: string): Issue | null {
  return (
    open.find(
      (i) => i.title === BRIEF_TITLE && i.body.includes(BRIEF_MARKER) && isBotAuthored(i.author, botLogin),
    ) ?? null
  );
}

const slackText = (text: string): string =>
  neutralise(text, "slack").replace(/[*_~]/g, (c) => MRKDWN_LOOKALIKE[c]);

export function renderBriefSlack(issueUrl: string, counts: { open: number; chronic: number }): string {
  return [
    `Guard brief: ${counts.open} open, ${counts.chronic} chronic.`,
    `Issue: ${slackText(issueUrl)}`,
  ].join("\n");
}
