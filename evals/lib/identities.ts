import { GITHUB_ACTIONS_ISSUER } from "../../agent/lib/eve-auth";
import { CI_TURN_KIND } from "../../agent/lib/types";
import type { Config } from "../../agent/lib/config";
import type { Caller } from "../../agent/lib/authorize";

/**
 * What localDev() returns on a development server (eve channel/auth/definitions: authenticator,
 * principalId and principalType all "local-dev", empty attributes), plus the allowToolStubs grant
 * that withToolStubs adds. Every eval identity spreads it, so stubs stay allowed in evals only; the
 * grant is never read from a request.
 */
const LOCAL_DEV = {
  attributes: {},
  authenticator: "local-dev",
  principalId: "local-dev",
  principalType: "local-dev",
  allowToolStubs: true,
} as const;

type EvalIdentity = NonNullable<Caller> & { allowToolStubs: true };

export function localDevCaller(): EvalIdentity {
  return { ...LOCAL_DEV };
}

/** A GitHub comment turn, as defaultGitHubAuth builds it for a human commenter. */
export function githubRequester(login: string): EvalIdentity {
  return { ...LOCAL_DEV, authenticator: "github-webhook", principalType: "user", principalId: "github:1", subject: login, attributes: {} };
}

/** The verified GitHub Actions OIDC caller: principalId is `<issuer>:<sub>` and `repository` is a projected claim. */
export function ciPrincipal(cfg: Pick<Config, "ciRepository">): EvalIdentity {
  return {
    ...LOCAL_DEV,
    authenticator: "oidc",
    principalType: "service",
    principalId: `${GITHUB_ACTIONS_ISSUER}:repo:${cfg.ciRepository ?? "unset"}:ref:refs/heads/main`,
    subject: `repo:${cfg.ciRepository ?? "unset"}:ref:refs/heads/main`,
    attributes: { repository: cfg.ciRepository ?? "unset" },
  };
}

/** The turn onWorkflowRun starts: a github-webhook identity carrying the one kind value only the hook sets. */
export function ciTurn(login: string): EvalIdentity {
  return { ...githubRequester(login), attributes: { kind: CI_TURN_KIND } };
}

/** The app identity schedules pass as appAuth (eve isScheduleAuth: authenticator app, principalId eve:app, principalType runtime). */
export function scheduleCaller(): EvalIdentity {
  return { ...LOCAL_DEV, authenticator: "app", principalType: "runtime", principalId: "eve:app", attributes: {} };
}

/** A Slack message author as defaultSlackAuth builds it; a bot is principalType service. */
export function slackCaller(o: { userId: string; teamId: string; bot?: boolean }): EvalIdentity {
  return {
    ...LOCAL_DEV,
    authenticator: "slack-webhook",
    principalType: o.bot ? "service" : "user",
    principalId: o.bot ? `slack:${o.teamId}:bot:${o.userId}` : `slack:${o.teamId}:${o.userId}`,
    attributes: { user_id: o.userId, team_id: o.teamId, author_type: o.bot ? "bot" : "user" },
  };
}
