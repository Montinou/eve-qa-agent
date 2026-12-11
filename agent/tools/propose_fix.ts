import { defineWorkflowTool } from "eve/tools";
import { z } from "zod";
import { authorizeCaller, type Caller } from "../lib/authorize";
import { parseTriageData, triageMarker } from "../lib/comment";
import { getConfig } from "../lib/config";
import { fixBranchName, fixGate, fixPreflight, inline, normalizeSpecPath, renderFixPr } from "../lib/fix";
import { verifyProof } from "../lib/fixer-proof";
import { getPorts } from "../lib/ports";
import { isPlaywrightReport, parsePlaywrightJson } from "../lib/report";
import { guard } from "../lib/result";
import { containsToken, redact } from "../lib/secrets";
import { FixResultSchema, type Failure, type FixerInput, type FixResult } from "../lib/types";

const RUN_ID = /^[A-Za-z0-9_-]{1,40}$/;
const GITHUB_HOST = "https://github.com";
const REFUSAL_REASON_CHARS = 300;

type StepFailure = { ok: false; error: string };
export type AuthorizeResult = { ok: true } | StepFailure;
export type PreflightResult = { ok: true; headRef: string; headSha: string } | StepFailure;
export type FetchFailureResult = { ok: true; failure: Failure; payload: FixerInput } | StepFailure;
export type OpenResult = { ok: true; opened: true; prUrl: string } | { ok: true; opened: false; summary: string } | StepFailure;

export type ProposeFixOutput = OpenResult;

/** The part of the workflow context this tool uses; the real context satisfies it. */
export type ProposeFixContext = {
  session: { auth: { current: unknown } };
  abortSignal?: AbortSignal;
  agent(name: string): {
    send(
      message: string,
      options: { outputSchema: typeof FixResultSchema; signal?: AbortSignal },
    ): Promise<{ result(): Promise<{ status: string; data?: unknown }> }>;
  };
};

/** Checked before any port is built, so a bad id never reaches a path or an API call. */
function invalidInput(runId: string, n: number, pr?: number): string | null {
  if (typeof runId !== "string" || !RUN_ID.test(runId)) return "invalid run id";
  if (!Number.isSafeInteger(n) || n <= 0) return "invalid failure number";
  if (pr !== undefined && (!Number.isSafeInteger(pr) || pr <= 0)) return "invalid pr";
  return null;
}

/**
 * First step: only a commenter with write permission passes. The login comes from the session
 * identity inside authorizeCaller (requesterLogin), never from the tool input or model text; the CI
 * turn, the CI principal, local-dev and a reader are all refused.
 */
export async function authorize(auth: Caller): Promise<AuthorizeResult> {
  "use step";
  const decision = await guard(async () => {
    const cfg = getConfig();
    return authorizeCaller("propose_fix", auth, {
      cfg,
      getPermission: (login) => getPorts().github.getPermission(login),
    });
  });
  if (!decision.ok) return decision;
  return decision.value.ok ? { ok: true } : { ok: false, error: decision.value.error };
}

/**
 * Everything that must hold before a model runs: the fixer is configured, the pull request is not
 * from a fork, the bot's own triage comment lists failure `n`, and that failure qualifies for a fix.
 */
export async function preflight(runId: string, n: number, pr: number): Promise<PreflightResult> {
  "use step";
  const invalid = invalidInput(runId, n, pr);
  if (invalid !== null) return { ok: false, error: invalid };
  const result = await guard(async (): Promise<PreflightResult> => {
    const cfg = getConfig();
    if (cfg.fixerProofSecret === null) return { ok: false, error: "fixer not configured" };
    const { github } = getPorts();
    const pull = await github.getPullRequest(pr);
    const botLogin = await github.botLogin();
    const comment = await github.findCommentByMarker(pr, triageMarker(runId), botLogin);
    const data = parseTriageData(comment, runId, botLogin);
    const checked = fixPreflight(data, n, cfg.triageFixMinConfidence);
    if (!checked.ok) return checked;
    return { ok: true, headRef: pull.headRef, headSha: pull.headSha };
  });
  return result.ok ? result.value : result;
}

/** Reads failure `n` of the run report. The failure and the spec path both come from the report, never from a model. */
export async function fetchFailure(runId: string, n: number, headSha: string): Promise<FetchFailureResult> {
  "use step";
  const invalid = invalidInput(runId, n);
  if (invalid !== null) return { ok: false, error: invalid };
  const result = await guard(async (): Promise<FetchFailureResult> => {
    const cfg = getConfig();
    if (cfg.repo === null) return { ok: false, error: "repository not configured" };
    const report = await getPorts().github.getRunReport(runId);
    if (!isPlaywrightReport(report)) return { ok: false, error: "not a Playwright report" };
    const failure = parsePlaywrightJson(report)[n - 1];
    if (failure === undefined) return { ok: false, error: `the run report has no failure ${n}` };
    const payload: FixerInput = {
      repo: `${GITHUB_HOST}/${cfg.repo.owner}/${cfg.repo.repo}`,
      sha: headSha,
      failure,
      specPath: normalizeSpecPath(failure.spec, cfg.appRoot),
    };
    return { ok: true, failure, payload };
  });
  return result.ok ? result.value : result;
}

/**
 * The refusal text is built here from a fixed prefix. The reason can carry a path the fixer chose, so
 * it goes through inline(): redacted, neutralised, clipped and markdown-escaped like the PR body fields.
 */
function refused(reason: string): OpenResult {
  const safe = inline(redact(reason), REFUSAL_REASON_CHARS);
  return { ok: true, opened: false, summary: `No pull request was opened: ${safe}` };
}

/**
 * Verifies the signed proof against the exact patch the fixer returned and the commit the pull request is opened from, then the gate against the
 * failure from the run report, and only then opens the draft pull request. Nothing the fixer wrote
 * is returned to the caller.
 */
export async function verifyAndOpen(
  runId: string,
  n: number,
  headRef: string,
  headSha: string,
  failure: Failure,
  fix: FixResult,
): Promise<OpenResult> {
  "use step";
  const invalid = invalidInput(runId, n);
  if (invalid !== null) return { ok: false, error: invalid };
  const result = await guard(async (): Promise<OpenResult> => {
    const cfg = getConfig();
    if (cfg.fixerProofSecret === null) return { ok: false, error: "fixer not configured" };

    const proof = verifyProof(fix.proof, fix.patch, cfg.fixerProofSecret, headSha);
    if (!proof.ok) return refused(proof.error);
    // run_spec signs a proof over any diff, so the proof does not vouch for what the diff says.
    if (containsToken(fix.patch)) return refused("the patch holds a token-shaped value");
    const gate = fixGate(fix, { spec: failure.spec, appRoot: cfg.appRoot });
    if (!gate.ok) return refused(gate.error);

    const branch = fixBranchName(runId, n);
    if (branch === null) return { ok: false, error: "invalid branch name" };
    const safeFailure: Failure = {
      ...failure,
      spec: redact(failure.spec),
      title: redact(failure.title),
      error: redact(failure.error),
    };
    const { title, body } = renderFixPr(safeFailure, { ...fix, summary: redact(fix.summary) }, runId, n);
    const pr = await getPorts().github.createDraftPr({ base: headRef, branch, headSha, patch: fix.patch, title, body });
    return { ok: true, opened: true, prUrl: pr.url };
  });
  return result.ok ? result.value : result;
}

/** The workflow body, kept apart from the directive so tests can drive it with a fake context. */
export async function proposeFix(
  ctx: ProposeFixContext,
  input: { runId: string; n: number; pr: number },
): Promise<ProposeFixOutput> {
  const { runId, n, pr } = input;
  const allowed = await authorize(ctx.session.auth.current as Caller);
  if (!allowed.ok) return allowed;

  const ready = await preflight(runId, n, pr);
  if (!ready.ok) return ready;

  const found = await fetchFailure(runId, n, ready.headSha);
  if (!found.ok) return found;

  let fix: FixResult;
  try {
    const response = await ctx.agent("test-fixer").send(JSON.stringify(found.payload), {
      outputSchema: FixResultSchema,
      signal: ctx.abortSignal,
    });
    const outcome = await response.result();
    const parsed = FixResultSchema.safeParse(outcome.data);
    if (outcome.status !== "completed" || !parsed.success) {
      return { ok: false, error: "the fixer returned no usable result" };
    }
    fix = parsed.data;
  } catch {
    // The error text can embed model output, so the caller gets a fixed message.
    return { ok: false, error: "the fixer failed" };
  }

  return verifyAndOpen(runId, n, ready.headRef, ready.headSha, found.failure, fix);
}

export default defineWorkflowTool({
  description:
    "Propose a fix for one failing test as a draft pull request. Takes the run id, the failure number from the triage comment and the pull request number. Only a person with write access can use it.",
  inputSchema: z.object({ runId: z.string(), n: z.number(), pr: z.number() }),
  async execute({ runId, n, pr }, ctx): Promise<ProposeFixOutput> {
    "use workflow";
    return proposeFix(ctx, { runId, n, pr });
  },
});
