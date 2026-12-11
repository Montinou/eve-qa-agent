import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { defineWorkflowTool, type WorkflowStepToolContext } from "eve/tools";
import { z } from "zod";
import { authorizeCaller, type Caller } from "../lib/authorize";
import { getConfig } from "../lib/config";
import { tokenSourceFor } from "../lib/connect-token";
import { openIssueFor } from "../lib/guard-decide";
import { GUARD_LABEL } from "../lib/guard-render";
import { findStateIssue, foldComments, integrityMarker, parseStateBody } from "../lib/guard-state";
import {
  evaluate,
  parseRules,
  planIntegrity,
  type IntegrityPlan,
  type IntegrityRule,
} from "../lib/integrity";
import { getPorts } from "../lib/ports";
import { guard, toErrorMessage } from "../lib/result";
import type { Issue, Ports } from "../lib/types";
import { neutralise } from "../lib/untrusted";
import cartsNegativeTotal from "../../guard/rules/carts-negative-total.json";
import ordersWithoutItems from "../../guard/rules/orders-without-items.json";
import productsDuplicateSku from "../../guard/rules/products-duplicate-sku.json";

const HOUR_MS = 60 * 60 * 1000;
const MINUTE_MS = 60 * 1000;
const DETAIL_MAX = 200;
// The build output does not carry guard/rules (eve names no include option for extra files), so the
// shipped rules are also bundled here as imports. The directory wins when it exists; a test keeps
// this list equal to the files in guard/rules.
const RULES_URL = "../../guard/rules/";
export const BUNDLED_RULES: Array<{ name: string; text: string }> = [
  { name: "carts-negative-total.json", text: JSON.stringify(cartsNegativeTotal) },
  { name: "orders-without-items.json", text: JSON.stringify(ordersWithoutItems) },
  { name: "products-duplicate-sku.json", text: JSON.stringify(productsDuplicateSku) },
];

type StepFailure = { ok: false; error: string };
type StepCtx = Pick<WorkflowStepToolContext, "getToken">;
type EvalResult = ReturnType<typeof evaluate>;

export type SkipEntry = { id: string; reason: string };
export type IntegrityOutput =
  | { ok: true; opened: number; commented: number; skipped: SkipEntry[]; invalid: string[] }
  | { ok: true; skipped: "no rules configured" }
  // `reason` repeats `error` when the probes themselves failed, so a caller can read either field.
  | { ok: false; error: string; reason?: string };

const SKIPPED_NO_RULES = { ok: true, skipped: "no rules configured" } as const;

const failed = (r: StepFailure): StepFailure => ({ ok: false, error: r.error });
const oneLine = (value: string): string => value.replace(/\s+/g, " ").trim().slice(0, DETAIL_MAX);

/** First step: only the schedule caller passes. */
export async function authorize(auth: Caller): Promise<{ ok: true } | StepFailure> {
  "use step";
  const decision = await guard(async () =>
    authorizeCaller("integrity_check", auth, {
      cfg: getConfig(),
      getPermission: (login) => getPorts().github.getPermission(login),
    }),
  );
  if (!decision.ok) return decision;
  return decision.value.ok ? { ok: true } : { ok: false, error: decision.value.error };
}

/** Pure: the skip result when there is no probes port or no rule to run. */
export function rulesOrSkip(
  ports: Pick<Ports, "probes">,
  rules: IntegrityRule[],
): typeof SKIPPED_NO_RULES | null {
  return ports.probes === null || rules.length === 0 ? SKIPPED_NO_RULES : null;
}

/**
 * The `.json` files of a rules directory, in name order so the first of duplicate ids is stable;
 * the bundled rules when the directory is missing (a deployment that does not ship it).
 * A step, because the workflow bundle cannot import the Node builtins it uses.
 */
export async function readRuleFiles(dir: string): Promise<Array<{ name: string; text: string }>> {
  "use step";
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return BUNDLED_RULES;
    throw error;
  }
  return names
    .filter((name) => name.endsWith(".json"))
    .sort()
    .map((name) => ({ name, text: readFileSync(join(dir, name), "utf8") }));
}

export async function readClock(): Promise<{ ok: true; now: string } | StepFailure> {
  "use step";
  const result = await guard(async () => new Date().toISOString());
  return result.ok ? { ok: true, now: result.value } : result;
}

export async function loadRules(): Promise<{ ok: true; rules: IntegrityRule[]; invalid: string[] } | StepFailure> {
  "use step";
  const result = await guard(async () => parseRules(await readRuleFiles(fileURLToPath(new URL(RULES_URL, import.meta.url)))));
  return result.ok ? { ok: true, ...result.value } : result;
}

/** `getPorts` builds the probe port whenever GUARD_INTEGRITY_BASE_URL is set; null means unconfigured. */
export async function checkProbes(
  ctx: StepCtx,
  rules: IntegrityRule[],
): Promise<{ ok: true; skipped?: "no rules configured" } | StepFailure> {
  "use step";
  const result = await guard(async () => rulesOrSkip(getPorts({ tokens: tokenSourceFor(ctx) }), rules));
  if (!result.ok) return result;
  return result.value === null ? { ok: true } : result.value;
}

/** One `getJson` per rule. The port resolves the Connect bearer inside this step, just before the request. */
export async function probe(
  ctx: StepCtx,
  rule: IntegrityRule,
): Promise<{ ok: true; result: EvalResult } | StepFailure> {
  "use step";
  const result = await guard(async (): Promise<EvalResult> => {
    const { probes } = getPorts({ tokens: tokenSourceFor(ctx) });
    if (probes === null) throw new Error("no probes configured");
    try {
      return evaluate(rule, await probes.getJson(rule.path, rule.auth));
    } catch (error) {
      return { id: rule.id, violated: false, value: null, error: oneLine(toErrorMessage(error)) };
    }
  });
  return result.ok ? { ok: true, result: result.value } : result;
}

export type GuardIssues = {
  ok: true;
  botLogin: string;
  open: Issue[];
  closed: Issue[];
  mutes: Record<string, string>;
  ignored: number;
};

/** Open and recently closed guard issues; mutes come from the bot-authored state issue's comments. */
export async function listGuardIssues(nowIso: string): Promise<GuardIssues | StepFailure> {
  "use step";
  const result = await guard(async () => {
    const cfg = getConfig();
    const now = new Date(nowIso);
    const { github } = getPorts();
    const botLogin = await github.botLogin();
    const open = await github.listIssues({ label: GUARD_LABEL, state: "open" });
    const closed = await github.listIssues({
      label: GUARD_LABEL,
      state: "closed",
      since: new Date(now.getTime() - cfg.guardCooldownMinutes * MINUTE_MS).toISOString(),
    });
    const stateIssue = findStateIssue(open, botLogin);
    let mutes: Record<string, string> = {};
    let ignored = 0;
    if (stateIssue !== null) {
      const comments = await github.listIssueComments(
        stateIssue.number,
        new Date(now.getTime() - cfg.guardMaxMuteHours * HOUR_MS).toISOString(),
      );
      const folded = foldComments(parseStateBody(stateIssue.body), comments, botLogin, now, cfg.guardMaxMuteHours);
      mutes = folded.mutes;
      ignored = folded.ignored;
    }
    return { botLogin, open, closed, mutes, ignored };
  });
  return result.ok ? { ok: true, ...result.value } : result;
}

export async function planRun(i: {
  results: EvalResult[];
  rules: IntegrityRule[];
  open: Issue[];
  closed: Issue[];
  mutes: Record<string, string>;
  botLogin: string;
  nowIso: string;
}): Promise<{ ok: true; plan: IntegrityPlan } | StepFailure> {
  "use step";
  const result = await guard(async () =>
    planIntegrity({
      results: i.results,
      rules: i.rules,
      open: i.open,
      closed: i.closed,
      mutes: i.mutes,
      botLogin: i.botLogin,
      now: new Date(i.nowIso),
      cfg: getConfig(),
    }),
  );
  return result.ok ? { ok: true, plan: result.value } : result;
}

const safeText = (value: string): string => neutralise(oneLine(value), "github");

function describeRule(rule: IntegrityRule, value: number): string {
  return [
    `- Rule: ${safeText(rule.id)}`,
    `- Severity: ${rule.severity}`,
    `- Check: ${safeText(rule.select)} ${rule.op} ${rule.threshold}`,
    `- Observed value: ${safeText(String(value))}`,
    `- Description: ${safeText(rule.description)}`,
  ].join("\n");
}

export type OpenOutcome = { ok: true; outcome: "opened" | "commented"; number: number } | StepFailure;

/** Re-lists the open guard issues right before the create, so a retry comments instead of duplicating. */
export async function openIntegrity(rule: IntegrityRule, value: number): Promise<OpenOutcome> {
  "use step";
  const result = await guard(async () => {
    const { github } = getPorts();
    const botLogin = await github.botLogin();
    const open = await github.listIssues({ label: GUARD_LABEL, state: "open" });
    const existing = openIssueFor({ integrityId: rule.id }, open, botLogin);
    const details = describeRule(rule, value);
    if (existing !== null) {
      await github.commentIssue(existing.number, `${integrityMarker(rule.id)}\n\nObserved again.\n\n${details}\n`);
      return { outcome: "commented" as const, number: existing.number };
    }
    const { number } = await github.createIssue({
      title: `[guard] Integrity rule violated: ${safeText(rule.id)}`,
      body: `${integrityMarker(rule.id)}\n\n## Integrity rule violated\n\n${details}\n`,
      labels: [GUARD_LABEL],
    });
    return { outcome: "opened" as const, number };
  });
  return result.ok ? { ok: true, ...result.value } : result;
}

export async function commentIntegrity(
  issue: number,
  rule: IntegrityRule,
  value: number,
): Promise<{ ok: true } | StepFailure> {
  "use step";
  const result = await guard(async () => {
    await getPorts().github.commentIssue(
      issue,
      `${integrityMarker(rule.id)}\n\nStill violated.\n\n${describeRule(rule, value)}\n`,
    );
  });
  return result.ok ? { ok: true } : result;
}

// A probe or selector failure shows up in the skipped list with its detail.
function skipEntries(plan: IntegrityPlan, results: EvalResult[]): SkipEntry[] {
  const detail = new Map(results.map((r) => [r.id, r.error]));
  return plan.skipped.map((s) => ({
    id: s.id,
    reason: s.reason === "error" ? `error: ${detail.get(s.id) ?? "unknown"}` : s.reason,
  }));
}

/** The workflow body: orchestrates the steps; every I/O and clock read happens inside one. */
export async function runIntegrity(ctx: StepCtx): Promise<IntegrityOutput> {
  const loaded = await loadRules();
  if (!loaded.ok) return failed(loaded);
  const { rules, invalid } = loaded;

  const probes = await checkProbes(ctx, rules);
  if (!probes.ok) return failed(probes);
  if (probes.skipped !== undefined) return SKIPPED_NO_RULES;

  const results: EvalResult[] = [];
  for (const rule of rules) {
    const probed = await probe(ctx, rule);
    if (!probed.ok) return failed(probed);
    results.push(probed.result);
  }

  // Every rule failing means the probes themselves are broken: say so instead of reporting a clean run.
  if (results.every((r) => r.error !== null)) {
    const details = [...new Set(results.map((r) => r.error ?? "unknown"))];
    const message = `integrity probes failed: ${details.join("; ")}`;
    return { ok: false, error: message, reason: message };
  }

  const clock = await readClock();
  if (!clock.ok) return failed(clock);
  const listed = await listGuardIssues(clock.now);
  if (!listed.ok) return failed(listed);

  const decision = await planRun({
    results,
    rules,
    open: listed.open,
    closed: listed.closed,
    mutes: listed.mutes,
    botLogin: listed.botLogin,
    nowIso: clock.now,
  });
  if (!decision.ok) return failed(decision);
  const { plan } = decision;

  const valueOf = (id: string): number => results.find((r) => r.id === id)?.value ?? 0;
  let opened = 0;
  let commented = 0;

  for (const rule of plan.open) {
    const out = await openIntegrity(rule, valueOf(rule.id));
    if (!out.ok) return failed(out);
    if (out.outcome === "opened") opened++;
    else commented++;
  }
  for (const item of plan.comment) {
    const out = await commentIntegrity(item.issue, item.rule, valueOf(item.rule.id));
    if (!out.ok) return failed(out);
    commented++;
  }

  const skipped = skipEntries(plan, results);
  for (let n = 0; n < listed.ignored; n++) skipped.push({ id: "-", reason: "untrusted comment" });
  return { ok: true, opened, commented, skipped, invalid };
}

export default defineWorkflowTool({
  description: "Probe the integrity rules, then open or update guard issues for violated ones. Schedule only.",
  inputSchema: z.object({}),
  async execute(_input, ctx): Promise<IntegrityOutput> {
    "use workflow";
    const allowed = await authorize(ctx.session.auth.current as Caller);
    if (!allowed.ok) return allowed;
    return runIntegrity(ctx as unknown as StepCtx);
  },
});
