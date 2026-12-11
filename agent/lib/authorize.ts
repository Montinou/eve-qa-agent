import { isScheduleAuth } from "eve/schedules";
import type { Config } from "./config";
import { GITHUB_ACTIONS_ISSUER } from "./eve-auth";
import { CI_TURN_KIND, type GuardVerb, type Permission } from "./types";

export type Caller =
  | {
      authenticator?: string;
      principalType?: string;
      principalId?: string;
      subject?: string;
      attributes?: Record<string, unknown>;
    }
  | null
  | undefined;

export type ToolName =
  | "select_tests"
  | "triage_run"
  | "propose_fix"
  | "guard_sweep"
  | "integrity_check"
  | "guard_command";

export type Via = "schedule" | "writer" | "ci" | "ci-turn" | "local" | "slack-member" | "slack-admin";
export type Decision = { ok: true; via: Via } | { ok: false; error: "not allowed" };
export type PermissionLookup = (login: string) => Promise<Permission>;

const DENIED = { ok: false, error: "not allowed" } as const;

/** The login of the GitHub commenter. Only a github-webhook subject counts; a principalId never does. */
export function requesterLogin(c: Caller): string | null {
  if (c?.authenticator !== "github-webhook") return null;
  return typeof c.subject === "string" && c.subject.length > 0 ? c.subject : null;
}

/** Looks the commenter up only when a login exists; admin and write pass. */
export async function requireWriter(
  c: Caller,
  getPermission: PermissionLookup,
): Promise<{ ok: true; login: string } | { ok: false; error: "not allowed" }> {
  const login = requesterLogin(c);
  if (login === null) return DENIED;
  const permission = await getPermission(login);
  return permission === "admin" || permission === "write" ? { ok: true, login } : DENIED;
}

export function isCiPrincipal(c: Caller, cfg: Pick<Config, "ciRepository">): boolean {
  return (
    c?.principalType === "service" &&
    typeof c.principalId === "string" &&
    c.principalId.startsWith(`${GITHUB_ACTIONS_ISSUER}:`) &&
    cfg.ciRepository !== null &&
    c.attributes?.repository === cfg.ciRepository
  );
}

export function isCiTurn(c: Caller): boolean {
  return c?.authenticator === "github-webhook" && c.attributes?.kind === CI_TURN_KIND;
}

export function isSlackMember(c: Caller, cfg: Pick<Config, "guardSlackTeamId">): boolean {
  return (
    c?.authenticator === "slack-webhook" &&
    c.principalType === "user" &&
    cfg.guardSlackTeamId !== null &&
    c.attributes?.team_id === cfg.guardSlackTeamId
  );
}

export function slackUserId(c: Caller): string | null {
  const id = c?.authenticator === "slack-webhook" ? c.attributes?.user_id : undefined;
  return typeof id === "string" && id.length > 0 ? id : null;
}

export type AuthorizeDeps = {
  getPermission: PermissionLookup;
  cfg: Pick<Config, "ciRepository" | "guardSlackTeamId" | "guardSlackAdmins">;
  isSchedule?: (c: Caller) => boolean;
  verb?: GuardVerb;
};

const isLocalDev = (c: Caller): boolean => c?.authenticator === "local-dev" && c.principalType === "local-dev";

/** A commenter with write permission. The CI turn carries a login but is not a commenter. */
async function writer(c: Caller, deps: AuthorizeDeps): Promise<Decision> {
  if (isCiTurn(c)) return DENIED;
  return (await requireWriter(c, deps.getPermission)).ok ? { ok: true, via: "writer" } : DENIED;
}

/** The single permission table. Every tool calls this first; hiding a tool from the model is never the control. */
export async function authorizeCaller(tool: ToolName, c: Caller, deps: AuthorizeDeps): Promise<Decision> {
  if (c == null || c.authenticator === "dashboard-panel") return DENIED;
  switch (tool) {
    case "guard_sweep":
    case "integrity_check": {
      const isSchedule = deps.isSchedule ?? ((x: Caller) => isScheduleAuth(x as Parameters<typeof isScheduleAuth>[0]));
      return isSchedule(c) ? { ok: true, via: "schedule" } : DENIED;
    }
    case "select_tests":
      if (isCiPrincipal(c, deps.cfg)) return { ok: true, via: "ci" };
      if (isLocalDev(c)) return { ok: true, via: "local" };
      return writer(c, deps);
    case "triage_run":
      if (isCiTurn(c)) return { ok: true, via: "ci-turn" };
      if (isLocalDev(c)) return { ok: true, via: "local" };
      return writer(c, deps);
    case "propose_fix":
      return writer(c, deps);
    case "guard_command": {
      if (c.authenticator === "github-webhook") return writer(c, deps);
      if (!isSlackMember(c, deps.cfg)) return DENIED;
      if (deps.verb === "status" || deps.verb === "chronic") return { ok: true, via: "slack-member" };
      if (deps.verb === "mute" || deps.verb === "investigate") {
        const id = slackUserId(c);
        return id !== null && deps.cfg.guardSlackAdmins.includes(id) ? { ok: true, via: "slack-admin" } : DENIED;
      }
      return DENIED;
    }
  }
}
