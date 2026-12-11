// Decides whether a finished GitHub workflow run starts a failure-triage turn.

export interface CiRun {
  workflowName: string;
  conclusion: string | null;
  pullRequests: Array<{ number: number }>;
  workflowRunId: number;
  headSha: string;
}

export interface CiTurn {
  prompt: string;
  context: string[];
}

/**
 * Returns the turn for a failed run of the configured workflow that belongs to a pull request,
 * and null for everything else (green, cancelled, unfinished, another workflow, no PR). The
 * prompt only carries ids and numbers, never report text.
 */
export function ciTurnFor(run: CiRun, cfg: { ciWorkflow: string }): CiTurn | null {
  if (run.conclusion !== "failure") return null;
  if (run.workflowName !== cfg.ciWorkflow) return null;
  const pullRequest = run.pullRequests[0];
  if (pullRequest === undefined) return null;

  return {
    prompt:
      `The ${cfg.ciWorkflow} workflow run ${run.workflowRunId} failed on pull request ` +
      `#${pullRequest.number}. Call the triage_run tool with run id ${run.workflowRunId} ` +
      `and pull request ${pullRequest.number} to triage its failures.`,
    context: [
      `Workflow run id: ${run.workflowRunId}`,
      `Head commit: ${run.headSha}`,
      `Pull request: #${pullRequest.number}`,
    ],
  };
}
