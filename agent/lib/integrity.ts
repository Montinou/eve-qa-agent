// Declarative integrity rules. A rule selects one number from a health JSON document
// and compares it with a threshold. This module parses rule files, evaluates them and
// plans what the guard should do (open, comment or skip) from the bot-authored issues,
// mutes and cooldowns it is given. It writes no state.

import { z } from "zod";
import { closedRecently, inCooldown, openIssueFor } from "./guard-decide";
import { isMuted } from "./guard-state";
import { SeveritySchema, type Issue } from "./types";
import type { Config } from "./config";

export const IntegrityRuleSchema = z.object({
  id: z.string().regex(/^[a-z0-9-]{1,60}$/),
  description: z.string(),
  path: z.string().startsWith("/"),
  auth: z.enum(["none", "connect"]),
  select: z.string(),
  op: z.enum(["gt", "gte", "lt", "lte", "eq", "neq"]),
  threshold: z.number(),
  severity: SeveritySchema,
});
export type IntegrityRule = z.infer<typeof IntegrityRuleSchema>;

// A segment is a key, optionally followed by [n] indexes; segments are joined by dots.
const SELECT_RE = /^[A-Za-z0-9_-]+(\[\d+\])*(\.[A-Za-z0-9_-]+(\[\d+\])*)*$/;
const TOKEN_RE = /[A-Za-z0-9_-]+|\[\d+\]/g;

export type SelectResult = { ok: true; value: unknown } | { ok: false; error: "missing path" | "bad selector" };

export function selectPath(json: unknown, select: string): SelectResult {
  if (!SELECT_RE.test(select)) return { ok: false, error: "bad selector" };
  let cur: unknown = json;
  for (const token of select.match(TOKEN_RE) ?? []) {
    if (token.startsWith("[")) {
      const index = Number(token.slice(1, -1));
      if (!Array.isArray(cur) || index >= cur.length) return { ok: false, error: "missing path" };
      cur = cur[index];
    } else {
      if (typeof cur !== "object" || cur === null || Array.isArray(cur) || !Object.hasOwn(cur, token)) {
        return { ok: false, error: "missing path" };
      }
      cur = (cur as Record<string, unknown>)[token];
    }
  }
  return { ok: true, value: cur };
}

const OPS: Record<IntegrityRule["op"], (value: number, threshold: number) => boolean> = {
  gt: (v, t) => v > t,
  gte: (v, t) => v >= t,
  lt: (v, t) => v < t,
  lte: (v, t) => v <= t,
  eq: (v, t) => v === t,
  neq: (v, t) => v !== t,
};

export function evaluate(
  rule: IntegrityRule,
  json: unknown,
): { id: string; violated: boolean; value: number | null; error: string | null } {
  const picked = selectPath(json, rule.select);
  if (!picked.ok) return { id: rule.id, violated: false, value: null, error: picked.error };
  if (typeof picked.value !== "number") {
    return { id: rule.id, violated: false, value: null, error: "not a number" };
  }
  return {
    id: rule.id,
    violated: OPS[rule.op](picked.value, rule.threshold),
    value: picked.value,
    error: null,
  };
}

// Files that fail JSON or Zod are listed by name and skipped; the first of duplicate ids wins.
export function parseRules(files: Array<{ name: string; text: string }>): {
  rules: IntegrityRule[];
  invalid: string[];
} {
  const rules: IntegrityRule[] = [];
  const invalid: string[] = [];
  const seen = new Set<string>();
  for (const file of files) {
    let raw: unknown;
    try {
      raw = JSON.parse(file.text);
    } catch {
      invalid.push(file.name);
      continue;
    }
    const parsed = IntegrityRuleSchema.safeParse(raw);
    if (!parsed.success) {
      invalid.push(file.name);
      continue;
    }
    if (seen.has(parsed.data.id)) continue;
    seen.add(parsed.data.id);
    rules.push(parsed.data);
  }
  return { rules, invalid };
}

export const integrityFingerprint = (id: string): string => "integrity:" + id;

export type IntegrityPlan = {
  open: IntegrityRule[];
  comment: Array<{ rule: IntegrityRule; issue: number }>;
  skipped: Array<{ id: string; reason: "muted" | "cooldown" | "closed recently" | "error" }>;
};

export function planIntegrity(i: {
  results: ReturnType<typeof evaluate>[];
  rules: IntegrityRule[];
  open: Issue[];
  closed: Issue[];
  mutes: Record<string, string>;
  botLogin: string;
  now: Date;
  cfg: Pick<Config, "guardCooldownMinutes">;
}): IntegrityPlan {
  const plan: IntegrityPlan = { open: [], comment: [], skipped: [] };
  for (const result of i.results) {
    if (result.error !== null) {
      plan.skipped.push({ id: result.id, reason: "error" });
      continue;
    }
    if (!result.violated) continue;
    const rule = i.rules.find((r) => r.id === result.id);
    if (rule === undefined) continue;

    if (isMuted(integrityFingerprint(rule.id), i.mutes, i.now)) {
      plan.skipped.push({ id: rule.id, reason: "muted" });
      continue;
    }
    const key = { integrityId: rule.id };
    const existing = openIssueFor(key, i.open, i.botLogin);
    if (existing !== null) {
      // The cooldown for an open bot issue runs from its last update, not from its creation.
      if (inCooldown(existing.updatedAt, i.now, i.cfg.guardCooldownMinutes)) {
        plan.skipped.push({ id: rule.id, reason: "cooldown" });
      } else {
        plan.comment.push({ rule, issue: existing.number });
      }
      continue;
    }
    if (closedRecently(key, i.closed, i.botLogin, i.now, i.cfg.guardCooldownMinutes)) {
      plan.skipped.push({ id: rule.id, reason: "closed recently" });
    } else {
      plan.open.push(rule);
    }
  }
  return plan;
}
