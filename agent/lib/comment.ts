// Renders the bot-authored triage comment on a pull request and reads its data marker back.
// Only a comment whose author is the bot (login and type Bot) is ever parsed: the data
// marker is the contract propose_fix reads, so a forged one must never be trusted.
import { neutralise } from "./untrusted";
import { qualifiesForFix } from "./triage";
import { VerdictSchema, type Author, type Triage, type Verdict } from "./types";

const DEFAULT_FIX_MIN_CONFIDENCE = 0.7;
const ERROR_EXCERPT_CHARS = 240;
const EVIDENCE_EXCERPT_CHARS = 240;

const DATA_MARKER_ANY = /<!--\s*qa-agent:triage-data[\s\S]*?-->/g;
const DATA_MARKER_STRICT = /^<!-- qa-agent:triage-data run=(\S+) items=(\S*) -->$/;
const DATA_ITEM = /^([1-9]\d*):([a-z_]+):(0\.\d{2}|1\.00)$/;

export type ParsedTriageItem = { index: number; verdict: Verdict; confidence: number };

export type RenderTriageOptions = {
  truncated?: number;
  fixMinConfidence?: number;
  fixHints?: boolean;
  /** Login of the running GitHub App (`<slug>[bot]`); the fix hint is built from its slug. */
  botLogin?: string;
};

const FIX_HINT_PLACEHOLDER = "<your-app>";
const APP_SLUG = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;

/** The App slug from a bot login, or a placeholder: never a real-looking username. */
function hintHandle(botLogin: string | undefined): string {
  const slug = (botLogin ?? "").replace(/\[bot\]$/, "");
  return APP_SLUG.test(slug) ? slug : FIX_HINT_PLACEHOLDER;
}

export function triageMarker(runId: string): string {
  return `<!-- qa-agent:triage run=${runId} -->`;
}

export function triageDataMarker(runId: string, triage: Triage[]): string {
  const items = triage.map((t) => `${t.index}:${t.verdict}:${t.confidence.toFixed(2)}`).join(";");
  return `<!-- qa-agent:triage-data run=${runId} items=${items} -->`;
}

/**
 * Returns the verdicts a bot-authored comment carries for `runId`, or [] when the author
 * is not the bot, the body holds no single well-formed data marker for that run, or any
 * item is malformed. Fails closed: the caller treats [] as "no trusted triage".
 */
export function parseTriageData(
  comment: { body: string; author: Author } | null,
  runId: string,
  botLogin: string,
): ParsedTriageItem[] {
  if (comment === null) return [];
  if (comment.author.login !== botLogin || comment.author.type !== "Bot") return [];

  const markers = comment.body.match(DATA_MARKER_ANY) ?? [];
  if (markers.length !== 1) return [];
  const strict = DATA_MARKER_STRICT.exec(markers[0]);
  if (strict === null || strict[1] !== runId || strict[2] === "") return [];

  const items: ParsedTriageItem[] = [];
  const seen = new Set<number>();
  for (const part of strict[2].split(";")) {
    const item = DATA_ITEM.exec(part);
    if (item === null) return [];
    const verdict = VerdictSchema.safeParse(item[2]);
    if (!verdict.success) return [];
    const index = Number(item[1]);
    if (seen.has(index)) return [];
    seen.add(index);
    items.push({ index, verdict: verdict.data, confidence: Number(item[3]) });
  }
  return items;
}

/** Neutralises, collapses whitespace, clips, then escapes so the text cannot break a table row. */
function cell(text: string, limit: number): string {
  const safe = neutralise(text, "github").replace(/\s+/g, " ").trim();
  const clipped = safe.length > limit ? `${safe.slice(0, limit)}...` : safe;
  return clipped.replace(/\\/g, "\\\\").replace(/`/g, "\\`").replace(/\|/g, "\\|");
}

function evidenceCell(evidence: string): string {
  return evidence.length === 0 ? "" : `"${cell(evidence, EVIDENCE_EXCERPT_CHARS)}"`;
}

export function renderTriageComment(runId: string, triage: Triage[], opts: RenderTriageOptions = {}): string {
  const fixMin = opts.fixMinConfidence ?? DEFAULT_FIX_MIN_CONFIDENCE;
  const lines: string[] = [
    triageMarker(runId),
    "",
    `### QA agent triage for run ${runId}`,
    "",
    "| # | Verdict | Confidence | Spec | Title | Error | Evidence |",
    "|---|---|---|---|---|---|---|",
  ];

  for (const t of triage) {
    lines.push(
      `| ${t.index} | ${t.verdict} | ${t.confidence.toFixed(2)} | ${cell(t.failure.spec, Infinity)} | ${cell(t.failure.title, Infinity)} | ${cell(t.failure.error, ERROR_EXCERPT_CHARS)} | ${evidenceCell(t.evidence)} |`,
    );
  }

  if (opts.truncated !== undefined && opts.truncated > 0) {
    lines.push("", `${opts.truncated} more failures not listed.`);
  }

  if (opts.fixHints === true) {
    // A code span: a bare @mention would notify whichever GitHub user owns that name.
    const handle = hintHandle(opts.botLogin);
    const hints = triage.filter((t) => qualifiesForFix(t, fixMin)).map((t) => `- \`@${handle} fix ${t.index}\``);
    if (hints.length > 0) {
      lines.push("", "Fix hints:", ...hints);
    }
  }

  lines.push("", triageDataMarker(runId, triage));
  return `${lines.join("\n")}\n`;
}
