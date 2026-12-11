import { defineWorkflowTool } from "eve/tools";
import { z } from "zod";
import { authorizeCaller, type Caller } from "../lib/authorize";
import { renderTriageComment, triageMarker } from "../lib/comment";
import { getConfig } from "../lib/config";
import { getPorts } from "../lib/ports";
import { isPlaywrightReport, parsePlaywrightJson } from "../lib/report";
import { guard, toErrorMessage } from "../lib/result";
import { applyTriageRules } from "../lib/triage";
import { TriageModelResultSchema, type Failure, type TriageModelResult } from "../lib/types";

const RUN_ID = /^[A-Za-z0-9_-]{1,40}$/;

type StepFailure = { ok: false; error: string };
export type AuthorizeResult = { ok: true } | StepFailure;
export type FetchReportResult = { ok: true; failures: Failure[]; truncated: number } | StepFailure;
export type UpsertCommentResult = { ok: true; comment: "created" | "updated" } | StepFailure;

export type TriageRunOutput =
  | { ok: true; triaged: number; comment: "created" | "updated" | "none" }
  | StepFailure;

/** Both values are checked before any port is built, so a bad id never reaches a path or an API call. */
function invalidInput(runId: string, pr: number): string | null {
  if (typeof runId !== "string" || !RUN_ID.test(runId)) return "invalid run id";
  if (!Number.isSafeInteger(pr) || pr <= 0) return "invalid pr";
  return null;
}

/** First step: the permission table decides; a writer or the CI turn passes. */
export async function authorize(auth: Caller): Promise<AuthorizeResult> {
  "use step";
  const decision = await guard(async () => {
    const cfg = getConfig();
    return authorizeCaller("triage_run", auth, {
      cfg,
      getPermission: (login) => getPorts().github.getPermission(login),
    });
  });
  if (!decision.ok) return decision;
  return decision.value.ok ? { ok: true } : { ok: false, error: decision.value.error };
}

/** Reads the run report and returns its failures, cut to `triageMaxFailures`. */
export async function fetchReport(runId: string, pr: number): Promise<FetchReportResult> {
  "use step";
  const invalid = invalidInput(runId, pr);
  if (invalid !== null) return { ok: false, error: invalid };
  const result = await guard(async () => {
    const report = await getPorts().github.getRunReport(runId);
    if (!isPlaywrightReport(report)) return null;
    const all = parsePlaywrightJson(report);
    const max = getConfig().triageMaxFailures;
    return { failures: all.slice(0, max), truncated: Math.max(0, all.length - max) };
  });
  if (!result.ok) return result;
  if (result.value === null) return { ok: false, error: "not a Playwright report" };
  return { ok: true, ...result.value };
}

/**
 * Applies the verdict rules to the model result and writes the triage comment: the bot's own
 * comment for this run is updated, otherwise a new one is created. A comment that carries the
 * marker but was not written by the bot is never returned by the port, so it is never edited.
 */
export async function upsertComment(
  runId: string,
  pr: number,
  failures: Failure[],
  modelResult: TriageModelResult,
  truncated: number,
): Promise<UpsertCommentResult> {
  "use step";
  const invalid = invalidInput(runId, pr);
  if (invalid !== null) return { ok: false, error: invalid };
  const result = await guard(async () => {
    const cfg = getConfig();
    const { github } = getPorts();
    const triage = applyTriageRules(failures, modelResult);
    const botLogin = await github.botLogin();
    const body = renderTriageComment(runId, triage, {
      truncated,
      fixMinConfidence: cfg.triageFixMinConfidence,
      fixHints: cfg.fixerProofSecret !== null,
      botLogin,
    });
    const existing = await github.findCommentByMarker(pr, triageMarker(runId), botLogin);
    if (existing === null) {
      await github.createComment(pr, body);
      return "created" as const;
    }
    await github.updateComment(existing.id, body);
    return "updated" as const;
  });
  return result.ok ? { ok: true, comment: result.value } : result;
}

export default defineWorkflowTool({
  description:
    "Triage the failed tests of a CI run and post one verdict comment on the pull request. Takes the run id and the pull request number.",
  inputSchema: z.object({ runId: z.string(), pr: z.number() }),
  async execute({ runId, pr }, ctx): Promise<TriageRunOutput> {
    "use workflow";
    const allowed = await authorize(ctx.session.auth.current as Caller);
    if (!allowed.ok) return allowed;

    const report = await fetchReport(runId, pr);
    if (!report.ok) return report;
    if (report.failures.length === 0) return { ok: true, triaged: 0, comment: "none" };

    let modelResult: TriageModelResult;
    try {
      const failures = report.failures.map((failure, position) => ({ index: position + 1, ...failure }));
      const response = await ctx.agent("failure-triager").send(JSON.stringify(failures), {
        outputSchema: TriageModelResultSchema,
        signal: ctx.abortSignal,
      });
      const outcome = await response.result();
      const parsed = TriageModelResultSchema.safeParse(outcome.data);
      if (outcome.status !== "completed" || !parsed.success) {
        return { ok: false, error: "the triage model returned no usable result" };
      }
      modelResult = parsed.data;
    } catch (error) {
      return { ok: false, error: toErrorMessage(error) };
    }

    const posted = await upsertComment(runId, pr, report.failures, modelResult, report.truncated);
    if (!posted.ok) return posted;
    return { ok: true, triaged: report.failures.length, comment: posted.comment };
  },
});
