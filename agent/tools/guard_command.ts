import { defineWorkflowTool, type WorkflowStepToolContext, type WorkflowToolContext } from "eve/tools";
import { authorizeCaller, type Caller } from "../lib/authorize";
import { getConfig, type Config } from "../lib/config";
import {
  chronicText,
  clampMute,
  investigatedComment,
  muteComment,
  statusText,
  validateCommand,
} from "../lib/guard-command";
import { investigationsLeft, openIssueFor } from "../lib/guard-decide";
import { GUARD_LABEL, renderInvestigation } from "../lib/guard-render";
import {
  emptyState,
  findStateIssue,
  foldComments,
  isBotAuthored,
  parseFpMarker,
  parseIntegrityMarker,
  parseStateBody,
  type GuardState,
} from "../lib/guard-state";
import { investigatorInput, verifyInvestigation, type InvestigatorInput } from "../lib/investigate";
import { getPorts } from "../lib/ports";
import { guard } from "../lib/result";
import {
  GuardCommandInputSchema,
  InvestigationSchema,
  type GuardCommandInput,
  type GuardCluster,
  type GuardVerb,
  type Investigation,
  type Issue,
} from "../lib/types";

const HOUR_MS = 60 * 60 * 1000;
const BUDGET_EXHAUSTED = "budget exhausted";
const STATE_NOT_FOUND = "guard state not found";
const INVESTIGATION_FAILED = "investigation failed";

type StepFailure = { ok: false; error: string };
type CommandCtx = Pick<WorkflowToolContext, "agent" | "abortSignal"> & Partial<Pick<WorkflowStepToolContext, "getToken">>;

export type CommandOutput =
  | { ok: true; text: string }
  | { ok: true; muted: string; until: string; clamped: boolean }
  | { ok: true; investigated: string }
  | StepFailure;

const failed = (r: StepFailure): StepFailure => ({ ok: false, error: r.error });

/** First step: who may run the verb. Nothing else is consulted, and nothing is read or written before it. */
export async function authorize(auth: Caller, verb: GuardVerb): Promise<{ ok: true } | StepFailure> {
  "use step";
  const decision = await guard(async () =>
    authorizeCaller("guard_command", auth, {
      cfg: getConfig(),
      getPermission: (login) => getPorts().github.getPermission(login),
      verb,
    }),
  );
  if (!decision.ok) return decision;
  return decision.value.ok ? { ok: true } : { ok: false, error: decision.value.error };
}

/** Before any read: the fingerprint and hours are checked here, so a marker can never be forged through them. */
export async function validate(input: GuardCommandInput): Promise<{ ok: true } | StepFailure> {
  "use step";
  const result = await guard(async () => validateCommand(input));
  if (!result.ok) return result;
  return result.value.ok ? { ok: true } : { ok: false, error: result.value.error };
}

export async function readClock(): Promise<{ ok: true; now: string } | StepFailure> {
  "use step";
  const result = await guard(async () => new Date().toISOString());
  return result.ok ? { ok: true, now: result.value } : result;
}

export type LoadedState = {
  ok: true;
  /** null when no bot-authored state issue exists yet: read verbs answer from an empty state, writes refuse. */
  stateIssue: number | null;
  state: GuardState;
  open: Issue[];
  botLogin: string;
  cfg: Config;
};

/** Reads the guard issues and folds the state issue's recent bot comments. Creates nothing. */
export async function loadState(nowIso: string): Promise<LoadedState | StepFailure> {
  "use step";
  const result = await guard(async () => {
    const cfg = getConfig();
    const now = new Date(nowIso);
    const { github } = getPorts();
    const botLogin = await github.botLogin();
    const open = await github.listIssues({ label: GUARD_LABEL, state: "open" });
    const found = findStateIssue(open, botLogin);
    if (found === null) return { stateIssue: null, state: emptyState(), open, botLogin, cfg };
    const comments = await github.listIssueComments(
      found.number,
      new Date(now.getTime() - cfg.guardMaxMuteHours * HOUR_MS).toISOString(),
    );
    const folded = foldComments(parseStateBody(found.body), comments, botLogin, now, cfg.guardMaxMuteHours);
    return { stateIssue: found.number, state: folded.state, open, botLogin, cfg };
  });
  return result.ok ? { ok: true, ...result.value } : result;
}

/** Findings only: the state issue and the brief are not errors to count. */
function findingCount(open: Issue[], botLogin: string): number {
  return open.filter(
    (i) =>
      isBotAuthored(i.author, botLogin) && (parseFpMarker(i.body) !== null || parseIntegrityMarker(i.body) !== null),
  ).length;
}

/** The mute is one append-only bot comment on the state issue; the sweep folds it on its next read. */
export async function writeMute(
  stateIssue: number,
  fp: string,
  hours: number,
  nowIso: string,
): Promise<{ ok: true; until: string } | StepFailure> {
  "use step";
  const result = await guard(async () => {
    const body = muteComment(fp, new Date(nowIso), hours);
    const until = body.match(/until=(\S+) -->/)?.[1];
    if (until === undefined) throw new Error("mute comment has no until");
    await getPorts().github.commentIssue(stateIssue, body);
    return until;
  });
  return result.ok ? { ok: true, until: result.value } : result;
}

type Prepared = { ok: true; issue: number; input: InvestigatorInput };

/** Budget, state entry and bot issue are checked before anything is written. */
export async function prepareInvestigation(loaded: LoadedState, fp: string, nowIso: string): Promise<Prepared | StepFailure> {
  "use step";
  const result = await guard(async () => {
    if (investigationsLeft(loaded.state, new Date(nowIso), loaded.cfg.guardMaxInvestigations) <= 0) {
      throw new Error(BUDGET_EXHAUSTED);
    }
    const entry = loaded.state.fingerprints[fp];
    if (entry === undefined) throw new Error("unknown fingerprint");
    const issue = openIssueFor({ fp }, loaded.open, loaded.botLogin);
    if (issue === null) throw new Error("no open guard issue for that fingerprint");
    const cluster: GuardCluster = {
      fingerprint: fp,
      events: [],
      count: entry.samples.at(-1)?.failures ?? 0,
      routes: entry.route === null ? [] : [entry.route],
      messages: [entry.summary],
      stack: null,
      status: null,
      clientReported: false,
      release: null,
    };
    return { issue: issue.number, input: investigatorInput(cluster, null, []) };
  });
  return result.ok ? { ok: true, ...result.value } : result;
}

/** Written before the investigator runs, so a crash still counts against the budget. */
export async function recordInvestigated(stateIssue: number, fp: string, nowIso: string): Promise<{ ok: true } | StepFailure> {
  "use step";
  const result = await guard(async () => {
    await getPorts().github.commentIssue(stateIssue, investigatedComment(fp, new Date(nowIso)));
  });
  return result.ok ? { ok: true } : result;
}

/** Keeps only quotes found in the input, then posts the neutralised result on the finding issue. */
export async function postResult(issue: number, inv: Investigation, input: InvestigatorInput): Promise<{ ok: true } | StepFailure> {
  "use step";
  const result = await guard(async () => {
    await getPorts().github.commentIssue(issue, renderInvestigation(verifyInvestigation(inv, input)) + "\n");
  });
  return result.ok ? { ok: true } : result;
}

async function askInvestigator(ctx: CommandCtx, input: InvestigatorInput): Promise<Investigation | undefined> {
  try {
    const response = await ctx.agent("investigator").send(JSON.stringify(input), {
      outputSchema: InvestigationSchema,
      signal: ctx.abortSignal,
    });
    const outcome = await response.result();
    const parsed = InvestigationSchema.safeParse(outcome.data);
    return outcome.status === "completed" && parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

/** Orchestrates one investigation: refuse, record the budget use, ask the investigator, post the verified result. */
export async function investigate(
  ctx: CommandCtx,
  loaded: LoadedState,
  stateIssue: number,
  fp: string,
  nowIso: string,
): Promise<CommandOutput> {
  const prepared = await prepareInvestigation(loaded, fp, nowIso);
  if (!prepared.ok) return failed(prepared);
  const recorded = await recordInvestigated(stateIssue, fp, nowIso);
  if (!recorded.ok) return failed(recorded);
  const raw = await askInvestigator(ctx, prepared.input);
  if (raw === undefined) return { ok: false, error: INVESTIGATION_FAILED };
  const posted = await postResult(prepared.issue, raw, prepared.input);
  if (!posted.ok) return failed(posted);
  return { ok: true, investigated: fp };
}

/** The workflow body: authorize, validate, then read or write. Every I/O and clock read happens inside a step. */
export async function runCommand(ctx: CommandCtx, auth: Caller, input: GuardCommandInput): Promise<CommandOutput> {
  const allowed = await authorize(auth, input.command);
  if (!allowed.ok) return allowed;
  const valid = await validate(input);
  if (!valid.ok) return valid;
  const clock = await readClock();
  if (!clock.ok) return failed(clock);
  const loaded = await loadState(clock.now);
  if (!loaded.ok) return failed(loaded);

  if (input.command === "status") {
    const text = statusText(loaded.state, findingCount(loaded.open, loaded.botLogin), new Date(clock.now), loaded.cfg.guardMaxInvestigations);
    return { ok: true, text };
  }
  if (input.command === "chronic") return { ok: true, text: chronicText(loaded.state) };

  // validate guarantees a fingerprint (and hours for a mute) for the verbs below.
  const fp = input.fingerprint;
  if (fp === undefined || loaded.stateIssue === null) return { ok: false, error: STATE_NOT_FOUND };

  if (input.command === "mute") {
    const { hours, clamped } = clampMute(input.hours ?? 0, loaded.cfg.guardMaxMuteHours);
    const muted = await writeMute(loaded.stateIssue, fp, hours, clock.now);
    if (!muted.ok) return failed(muted);
    return { ok: true, muted: fp, until: muted.until, clamped };
  }
  return investigate(ctx, loaded, loaded.stateIssue, fp, clock.now);
}

export default defineWorkflowTool({
  description:
    "Run one guard command: status, chronic, mute <fingerprint> <hours> or investigate <fingerprint>. Who may run which verb is decided in code.",
  inputSchema: GuardCommandInputSchema,
  async execute(input, ctx): Promise<CommandOutput> {
    "use workflow";
    return runCommand(ctx as unknown as CommandCtx, ctx.session.auth.current as Caller, input);
  },
});
