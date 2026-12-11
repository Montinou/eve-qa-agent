import { describe, expect, it, vi } from "vitest";
import {
  authorizeCaller,
  isCiPrincipal,
  isCiTurn,
  isSlackMember,
  requesterLogin,
  requireWriter,
  slackUserId,
  type Caller,
  type ToolName,
} from "../agent/lib/authorize";
import { GITHUB_ACTIONS_ISSUER } from "../agent/lib/eve-auth";
import {
  ciPrincipal,
  ciTurn,
  githubRequester,
  localDevCaller,
  scheduleCaller,
  slackCaller,
} from "../evals/lib/identities";
import type { GuardVerb, Permission } from "../agent/lib/types";

type TestCfg = { ciRepository: string | null; guardSlackTeamId: string | null; guardSlackAdmins: string[] };
const cfg: TestCfg = {
  ciRepository: "acme/shop",
  guardSlackTeamId: "T1",
  guardSlackAdmins: ["U-admin"],
};

function deps(permission: Permission = "write", extra: { verb?: GuardVerb; c?: TestCfg } = {}) {
  const getPermission = vi.fn(async (_login: string) => permission);
  return { getPermission, cfg: extra.c ?? cfg, verb: extra.verb };
}

const ALL_TOOLS: ToolName[] = [
  "select_tests",
  "triage_run",
  "propose_fix",
  "guard_sweep",
  "integrity_check",
  "guard_command",
];

describe("authorizeCaller", () => {
  it("guard_sweep and integrity_check pass only for a schedule caller and refuse a writer, the CI principal and local-dev", async () => {
    for (const tool of ["guard_sweep", "integrity_check"] as const) {
      expect(await authorizeCaller(tool, scheduleCaller(), deps())).toEqual({ ok: true, via: "schedule" });
      for (const c of [githubRequester("dev"), ciPrincipal(cfg), localDevCaller()]) {
        expect(await authorizeCaller(tool, c, deps())).toEqual({ ok: false, error: "not allowed" });
      }
    }
  });

  it("select_tests passes for a writer, the CI principal and local-dev and refuses a reader", async () => {
    expect(await authorizeCaller("select_tests", githubRequester("dev"), deps("write"))).toEqual({ ok: true, via: "writer" });
    expect(await authorizeCaller("select_tests", githubRequester("boss"), deps("admin"))).toEqual({ ok: true, via: "writer" });
    expect(await authorizeCaller("select_tests", ciPrincipal(cfg), deps("none"))).toEqual({ ok: true, via: "ci" });
    expect(await authorizeCaller("select_tests", localDevCaller(), deps("none"))).toEqual({ ok: true, via: "local" });
    expect(await authorizeCaller("select_tests", githubRequester("reader"), deps("read"))).toEqual({ ok: false, error: "not allowed" });
  });

  it("the CI principal with another repository is refused", async () => {
    const other = ciPrincipal({ ciRepository: "acme/other" });
    expect(isCiPrincipal(other, cfg)).toBe(false);
    expect(await authorizeCaller("select_tests", other, deps("none"))).toEqual({ ok: false, error: "not allowed" });
    expect(isCiPrincipal(ciPrincipal(cfg), { ciRepository: null })).toBe(false);
  });

  it("triage_run passes for a CI turn and a writer and refuses the CI principal", async () => {
    expect(await authorizeCaller("triage_run", ciTurn("dev"), deps("none"))).toEqual({ ok: true, via: "ci-turn" });
    expect(await authorizeCaller("triage_run", githubRequester("dev"), deps("write"))).toEqual({ ok: true, via: "writer" });
    expect(await authorizeCaller("triage_run", ciPrincipal(cfg), deps("write"))).toEqual({ ok: false, error: "not allowed" });
  });

  it("triage_run admits a local-dev caller", async () => {
    expect(await authorizeCaller("triage_run", localDevCaller(), deps("none"))).toEqual({ ok: true, via: "local" });
  });

  it("a github-webhook comment turn without kind ci-turn is not a CI turn", async () => {
    expect(isCiTurn(githubRequester("dev"))).toBe(false);
    expect(isCiTurn(ciTurn("dev"))).toBe(true);
    expect(await authorizeCaller("triage_run", githubRequester("dev"), deps("none"))).toEqual({ ok: false, error: "not allowed" });
  });

  it("propose_fix refuses the CI turn, the CI principal and local-dev", async () => {
    for (const c of [ciTurn("dev"), ciPrincipal(cfg), localDevCaller()]) {
      expect(await authorizeCaller("propose_fix", c, deps("write"))).toEqual({ ok: false, error: "not allowed" });
    }
    expect(await authorizeCaller("propose_fix", githubRequester("dev"), deps("write"))).toEqual({ ok: true, via: "writer" });
  });

  it("guard_command status passes for a Slack member of the configured team", async () => {
    const c = slackCaller({ userId: "U-any", teamId: "T1" });
    expect(await authorizeCaller("guard_command", c, deps("none", { verb: "status" }))).toEqual({ ok: true, via: "slack-member" });
    expect(await authorizeCaller("guard_command", c, deps("none", { verb: "chronic" }))).toEqual({ ok: true, via: "slack-member" });
    expect(await authorizeCaller("guard_command", githubRequester("dev"), deps("write", { verb: "mute" }))).toEqual({ ok: true, via: "writer" });
  });

  it("guard_command mute passes only for a member listed in guardSlackAdmins", async () => {
    const admin = slackCaller({ userId: "U-admin", teamId: "T1" });
    const member = slackCaller({ userId: "U-any", teamId: "T1" });
    for (const verb of ["mute", "investigate"] as const) {
      expect(await authorizeCaller("guard_command", admin, deps("none", { verb }))).toEqual({ ok: true, via: "slack-admin" });
      expect(await authorizeCaller("guard_command", member, deps("none", { verb }))).toEqual({ ok: false, error: "not allowed" });
    }
    expect(await authorizeCaller("guard_command", admin, deps("none"))).toEqual({ ok: false, error: "not allowed" });
  });

  it("guard_command from a Slack bot (principalType service), another team, an unset team id and a non-Slack caller is refused", async () => {
    const refused = { ok: false, error: "not allowed" };
    const bot = slackCaller({ userId: "U-admin", teamId: "T1", bot: true });
    expect(await authorizeCaller("guard_command", bot, deps("none", { verb: "status" }))).toEqual(refused);
    const foreign = slackCaller({ userId: "U-admin", teamId: "T2" });
    expect(await authorizeCaller("guard_command", foreign, deps("none", { verb: "status" }))).toEqual(refused);
    const open = slackCaller({ userId: "U-admin", teamId: "T1" });
    const unset = { ...cfg, guardSlackTeamId: null };
    expect(isSlackMember(open, unset)).toBe(false);
    expect(await authorizeCaller("guard_command", open, deps("none", { verb: "status", c: unset }))).toEqual(refused);
    for (const c of [scheduleCaller(), ciPrincipal(cfg), localDevCaller(), null, undefined]) {
      expect(await authorizeCaller("guard_command", c, deps("write", { verb: "status" }))).toEqual(refused);
    }
  });

  it("a dashboard-panel authenticator is refused for every tool", async () => {
    const panel: Caller = {
      authenticator: "dashboard-panel",
      principalType: "user",
      principalId: "dashboard-panel:n1",
      subject: "dev",
      attributes: { runId: "r1", repository: "acme/shop", kind: "ci-turn", team_id: "T1", user_id: "U-admin" },
    };
    for (const tool of ALL_TOOLS) {
      const d = deps("admin", { verb: "mute" });
      expect(await authorizeCaller(tool, panel, d)).toEqual({ ok: false, error: "not allowed" });
      expect(d.getPermission).not.toHaveBeenCalled();
    }
  });

  it("an unknown authenticator is refused for every tool", async () => {
    const odd: Caller = { authenticator: "something-new", principalType: "user", principalId: "x", subject: "dev" };
    for (const tool of ALL_TOOLS) {
      expect(await authorizeCaller(tool, odd, deps("admin", { verb: "mute" }))).toEqual({ ok: false, error: "not allowed" });
    }
  });

  it("an injected isSchedule decides the schedule rows", async () => {
    expect(await authorizeCaller("guard_sweep", githubRequester("dev"), { ...deps(), isSchedule: () => true })).toEqual({ ok: true, via: "schedule" });
  });
});

describe("requireWriter and requesterLogin", () => {
  it("requireWriter never calls getPermission for a non-github authenticator, a missing identity or an empty subject", async () => {
    const getPermission = vi.fn(async () => "admin" as Permission);
    const callers: Caller[] = [
      localDevCaller(),
      slackCaller({ userId: "U1", teamId: "T1" }),
      { authenticator: "oidc", subject: "dev" },
      null,
      undefined,
      { authenticator: "github-webhook", subject: "" },
      { authenticator: "github-webhook" },
    ];
    for (const c of callers) {
      expect(await requireWriter(c, getPermission)).toEqual({ ok: false, error: "not allowed" });
    }
    expect(getPermission).not.toHaveBeenCalled();
  });

  it("principalId github:1 is never used as a login", async () => {
    const getPermission = vi.fn(async () => "write" as Permission);
    const c: Caller = { authenticator: "github-webhook", principalType: "user", principalId: "github:1" };
    expect(requesterLogin(c)).toBeNull();
    expect(await requireWriter(c, getPermission)).toEqual({ ok: false, error: "not allowed" });
    expect(getPermission).not.toHaveBeenCalled();
  });

  it("requireWriter looks up the subject login and passes write and admin only", async () => {
    for (const [permission, ok] of [["admin", true], ["write", true], ["read", false], ["none", false]] as const) {
      const getPermission = vi.fn(async () => permission);
      const result = await requireWriter(githubRequester("dev"), getPermission);
      expect(getPermission).toHaveBeenCalledWith("dev");
      expect(result).toEqual(ok ? { ok: true, login: "dev" } : { ok: false, error: "not allowed" });
    }
  });

  it("the CI principal id starts with the pinned issuer and slackUserId reads the user_id attribute", () => {
    expect(ciPrincipal(cfg).principalId?.startsWith(`${GITHUB_ACTIONS_ISSUER}:`)).toBe(true);
    expect(slackUserId(slackCaller({ userId: "U9", teamId: "T1" }))).toBe("U9");
    expect(slackUserId(githubRequester("dev"))).toBeNull();
  });
});
