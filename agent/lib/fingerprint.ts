import { createHash } from "node:crypto";
import type { ErrorEvent, GuardCluster } from "./types";

const MAX_MESSAGES = 5;

/** Replace the parts of a message that vary between occurrences with placeholders. */
export function normalizeMessage(m: string): string {
  return m
    .replace(/"[^"]*"|'[^']*'|`[^`]*`/g, "<str>")
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, "<uuid>")
    // hex runs need a 0x prefix or at least one a-f letter, so long decimals stay numbers
    .replace(/\b(?:0x[0-9a-f]{6,}|(?=[0-9a-f]*[a-f])[0-9a-f]{6,})\b/gi, "<hex>")
    .replace(/\d+/g, "<n>");
}

/** Only the frame's location decides: the text in the last parentheses, else what follows `at `. */
const isLibraryFrame = (line: string): boolean => {
  const loc = line.match(/\(([^()]*)\)$/)?.[1] ?? line.slice(3);
  return /(?:^|[\\/])node_modules(?:[\\/]|$)/.test(loc) || loc.startsWith("node:") || loc.startsWith("internal/");
};

/** First stack frame outside node_modules, node: and internal/, with line and column removed. */
export function topAppFrame(stack: string | undefined): string | null {
  if (!stack) return null;
  for (const raw of stack.split("\n")) {
    const line = raw.trim();
    if (!line.startsWith("at ") || isLibraryFrame(line)) continue;
    return line.replace(/:\d+(?::\d+)?(\)?)$/, "$1");
  }
  return null;
}

/** Stable key for guard markers, state, mutes and commands. */
export function fingerprint(e: ErrorEvent): string {
  return createHash("sha256")
    .update(`${normalizeMessage(e.message)}\n${topAppFrame(e.stack) ?? ""}`)
    .digest("hex");
}

export function clusterEvents(events: ErrorEvent[]): GuardCluster[] {
  const groups = new Map<string, ErrorEvent[]>();
  for (const e of events) {
    const fp = fingerprint(e);
    const group = groups.get(fp);
    if (group) group.push(e);
    else groups.set(fp, [e]);
  }
  return [...groups].map(([fp, evs]) => {
    const statuses = evs.flatMap((e) => (e.status === undefined ? [] : [e.status]));
    return {
      fingerprint: fp,
      events: evs,
      count: evs.reduce((n, e) => n + (e.count ?? 1), 0),
      routes: [...new Set(evs.flatMap((e) => (e.route === undefined ? [] : [e.route])))],
      messages: [...new Set(evs.map((e) => e.message))].slice(0, MAX_MESSAGES),
      stack: evs.find((e) => e.stack !== undefined)?.stack ?? null,
      status: statuses.find((s) => s >= 500 && s <= 599) ?? statuses[0] ?? null,
      clientReported: evs.some((e) => e.clientReported === true),
      release: evs.find((e) => e.release !== undefined)?.release ?? null,
    };
  });
}
