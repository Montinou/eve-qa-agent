import { z } from "zod";

export const CatalogEntrySchema = z.object({
  spec: z.string(),
  area: z.string(),
  tags: z.array(z.string()),
  covers: z.array(z.string()),
});
export type CatalogEntry = z.infer<typeof CatalogEntrySchema>;

export const CatalogSchema = z.object({
  version: z.number(),
  specsHash: z.string(),
  ignore: z.array(z.string()),
  entries: z.array(CatalogEntrySchema),
});
export type Catalog = z.infer<typeof CatalogSchema>;

export const SelectionProposalSchema = z.object({
  specs: z.array(z.string()),
  reasons: z.array(z.string()),
  confidence: z.number().min(0).max(1),
});
export type SelectionProposal = z.infer<typeof SelectionProposalSchema>;

export const SelectionSchema = z.object({
  mode: z.enum(["subset", "all", "none"]),
  specs: z.array(z.string()),
  reasons: z.array(z.string()),
  confidence: z.number().min(0).max(1),
});
export type Selection = z.infer<typeof SelectionSchema>;

export const FailureSchema = z.object({
  spec: z.string(),
  title: z.string(),
  error: z.string(),
  retries: z.number(),
  passedOnRetry: z.boolean(),
  attachments: z.array(z.string()),
});
export type Failure = z.infer<typeof FailureSchema>;

export const VerdictSchema = z.enum(["app_bug", "test_bug", "flaky", "environment", "unknown"]);
export type Verdict = z.infer<typeof VerdictSchema>;

export const TriageModelResultSchema = z.object({
  items: z.array(
    z.object({
      index: z.number(),
      verdict: VerdictSchema,
      confidence: z.number().min(0).max(1),
      evidence: z.string(),
      explanation: z.string(),
    }),
  ),
});
export type TriageModelResult = z.infer<typeof TriageModelResultSchema>;

export const TriageSchema = z.object({
  index: z.number(),
  failure: FailureSchema,
  verdict: VerdictSchema,
  confidence: z.number().min(0).max(1),
  evidence: z.string(),
  explanation: z.string(),
});
export type Triage = z.infer<typeof TriageSchema>;

export const SeveritySchema = z.enum(["critical", "high", "low"]);
export type Severity = z.infer<typeof SeveritySchema>;

export const ErrorEventSchema = z.object({
  id: z.string(),
  at: z.string(),
  message: z.string(),
  stack: z.string().optional(),
  route: z.string().optional(),
  count: z.number().optional(),
  release: z.string().optional(),
  status: z.number().optional(),
  clientReported: z.boolean().optional(),
});
export type ErrorEvent = z.infer<typeof ErrorEventSchema>;

export const GuardClassSchema = z.enum(["user_facing", "internal", "noise"]);
export type GuardClass = z.infer<typeof GuardClassSchema>;

export const GuardClusterSchema = z.object({
  fingerprint: z.string(),
  events: z.array(ErrorEventSchema),
  count: z.number(),
  routes: z.array(z.string()),
  messages: z.array(z.string()),
  stack: z.string().nullable(),
  status: z.number().nullable(),
  clientReported: z.boolean(),
  release: z.string().nullable(),
});
export type GuardCluster = z.infer<typeof GuardClusterSchema>;

export type ClassifiedCluster = GuardCluster & {
  class: GuardClass;
  severity: Severity | null;
  evidence: string | null;
};

export const WatcherVerdictsSchema = z.object({
  verdicts: z.array(
    z.object({
      fingerprint: z.string(),
      class: GuardClassSchema,
      evidence: z.string(),
    }),
  ),
});
export type WatcherVerdicts = z.infer<typeof WatcherVerdictsSchema>;

export const InvestigationSchema = z.object({
  hypothesis: z.string(),
  evidence: z.array(z.string()),
  confidence: z.number().min(0).max(1),
});
export type Investigation = z.infer<typeof InvestigationSchema>;

export const FixProofSchema = z.object({
  spec: z.string(),
  exitCode: z.number(),
  diffHash: z.string(),
  headSha: z.string(),
  mac: z.string(),
});
export type FixProof = z.infer<typeof FixProofSchema>;

// There is no specRunPassed field: pass or fail is derived from a verified proof.
export const FixResultSchema = z.object({
  ok: z.boolean(),
  patch: z.string(),
  summary: z.string(),
  proof: FixProofSchema.nullable(),
});
export type FixResult = z.infer<typeof FixResultSchema>;

// No token, secret, key or auth field: the fixer never receives credentials.
export const FixerInputSchema = z.object({
  repo: z.string(),
  sha: z.string(),
  failure: FailureSchema,
  specPath: z.string(),
});
export type FixerInput = z.infer<typeof FixerInputSchema>;

export const GuardVerbSchema = z.enum(["status", "chronic", "mute", "investigate"]);
export type GuardVerb = z.infer<typeof GuardVerbSchema>;

export const GuardCommandInputSchema = z.object({
  command: GuardVerbSchema,
  fingerprint: z.string().optional(),
  hours: z.number().optional(),
});
export type GuardCommandInput = z.infer<typeof GuardCommandInputSchema>;

/** The one attribute value the CI hook sets; authorizeCaller and the GitHub delivery override match it. */
export const CI_TURN_KIND = "ci-turn" as const;

export interface ErrorSource {
  fetchSince(iso: string): Promise<ErrorEvent[]>;
  volumeSince?(iso: string): Promise<Record<string, number>>;
}

export type Author = { login: string; type: string };

export type Issue = {
  number: number;
  title: string;
  body: string;
  state: "open" | "closed";
  labels: string[];
  author: Author;
  createdAt: string;
  updatedAt: string;
  closedAt: string | null;
};

export type IssueComment = { id: number; body: string; author: Author; createdAt: string };

export type Permission = "admin" | "write" | "read" | "none";

export type TokenRequest = {
  connector: string;
  scopes?: string[];
  resources?: string[];
  audience?: string;
};

export type TokenSource = (req: TokenRequest) => Promise<string>;

export interface ProbePort {
  getJson(path: string, auth: "none" | "connect"): Promise<unknown>;
}

export interface NotifyPort {
  post(text: string): Promise<void>;
}

export class GitHubPortError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = "GitHubPortError";
    this.status = status;
  }
}

export interface GitHubPort {
  getRunReport(runId: string): Promise<unknown>;
  /** Throws GitHubPortError (status 422, "fork PRs not supported") when the head repository differs from the base repository. */
  getPullRequest(pr: number): Promise<{ number: number; headRef: string; headSha: string }>;
  /** Returns only a comment whose author login equals botLogin and whose type is Bot; a forged comment from anyone else is never returned. */
  findCommentByMarker(
    pr: number,
    marker: string,
    botLogin: string,
  ): Promise<{ id: number; body: string; author: Author } | null>;
  createComment(pr: number, body: string): Promise<{ id: number }>;
  updateComment(id: number, body: string): Promise<void>;
  getFile(path: string, ref?: string): Promise<string | null>;
  getPermission(login: string): Promise<Permission>;
  /** The bot's login, `<appSlug>[bot]`. */
  botLogin(): Promise<string>;
  /** Paginated; pull requests are filtered out. */
  listIssues(q: { label: string; state: "open" | "closed"; since?: string }): Promise<Issue[]>;
  getIssue(n: number): Promise<Issue>;
  createIssue(i: { title: string; body: string; labels: string[] }): Promise<{ number: number }>;
  updateIssueBody(n: number, body: string): Promise<void>;
  commentIssue(n: number, body: string): Promise<{ id: number }>;
  listIssueComments(n: number, since?: string): Promise<IssueComment[]>;
  addLabels(n: number, labels: string[]): Promise<void>;
  /** `headSha` is the commit the patch was proven on; the port refuses when `base` no longer points at it. */
  createDraftPr(i: {
    base: string;
    branch: string;
    headSha: string;
    patch: string;
    title: string;
    body: string;
  }): Promise<{ number: number; url: string }>;
}

export type Ports = {
  github: GitHubPort;
  errors: ErrorSource | null;
  probes: ProbePort | null;
  notify: NotifyPort | null;
};
