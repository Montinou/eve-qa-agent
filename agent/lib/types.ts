import { z } from "zod";

export const CatalogEntrySchema = z.object({
  spec: z.string(),
  title: z.string(),
  tags: z.array(z.string()),
  files: z.array(z.string()),
  summary: z.string(),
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
});
export type ErrorEvent = z.infer<typeof ErrorEventSchema>;

export const ClusterSchema = z.object({
  memberIds: z.array(z.string()),
  title: z.string(),
  severity: SeveritySchema,
  hypothesis: z.string(),
});
export type Cluster = z.infer<typeof ClusterSchema>;

export const WatcherResultSchema = z.object({
  clusters: z.array(ClusterSchema),
});
export type WatcherResult = z.infer<typeof WatcherResultSchema>;

export const FixProofSchema = z.object({
  spec: z.string(),
  exitCode: z.number(),
  diffHash: z.string(),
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

export interface ErrorSource {
  fetchSince(iso: string): Promise<ErrorEvent[]>;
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
  findCommentByMarker(pr: number, marker: string): Promise<{ id: number; body: string } | null>;
  createComment(pr: number, body: string): Promise<{ id: number }>;
  updateComment(id: number, body: string): Promise<void>;
  getFile(path: string, ref?: string): Promise<string | null>;
  getPermission(login: string): Promise<"admin" | "write" | "read" | "none">;
  listOpenIssues(label: string): Promise<{ number: number; title: string; body: string }[]>;
  createIssue(i: { title: string; body: string; labels: string[] }): Promise<{ number: number }>;
  updateIssueBody(n: number, body: string): Promise<void>;
  commentIssue(n: number, body: string): Promise<void>;
  createDraftPr(i: {
    base: string;
    branch: string;
    patch: string;
    title: string;
    body: string;
  }): Promise<{ number: number; url: string }>;
}

export type Ports = { github: GitHubPort; errors: ErrorSource | null };
