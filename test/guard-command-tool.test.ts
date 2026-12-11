import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../agent/lib/ports", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../agent/lib/ports")>();
  return { ...actual, getPorts: vi.fn(actual.getPorts) };
});

import { FIXTURE_BOT_LOGIN, createFixturePorts } from "../agent/lib/fixture-port";
import { emptyState, fpMarker, investigatedMarker, renderStateBody, type GuardState } from "../agent/lib/guard-state";
import { getPorts } from "../agent/lib/ports";
import type { Issue, IssueComment } from "../agent/lib/types";
import { ciPrincipal, githubRequester, localDevCaller, scheduleCaller, slackCaller } from "../evals/lib/identities";
import guardCommand, {
  authorize,
  investigate,
  loadState,
  readClock,
  runCommand,
  validate,
  writeMute,
} from "../agent/tools/guard_command";

const NOW = new Date("2026-12-11T12:00:00.000Z");
const NOW_ISO = NOW.toISOString();
const HOUR = 60 * 60 * 1000;
const FP = "a".repeat(64);
const bot = { login: FIXTURE_BOT_LOGIN, type: "Bot" };
const human = { login: "alice", type: "User" };
const DENIED = { ok: false, error: "not allowed" };

const TEAM = "T1";
const admin = slackCaller({ userId: "UADMIN1", teamId: TEAM });
const member = slackCaller({ userId: "UMEMBER1", teamId: TEAM });

let dir: string;

function writeJson(rel: string, value: unknown): void {
  const file = join(dir, ...rel.split("/"));
  mkdirSync(join(file, ".."), { recursive: true });
  writeFileSync(file, JSON.stringify(value));
}

function writes(): Array<Record<string, unknown>> {
  const file = join(dir, ".writes.json");
  return existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as Array<Record<string, unknown>>) : [];
}

function issue(over: Partial<Issue> & { number: number }): Issue {
  return {
    title: "t",
    body: "",
    state: "open",
    labels: ["qa-guard"],
    author: bot,
    createdAt: NOW_ISO,
    updatedAt: NOW_ISO,
    closedAt: null,
    ...over,
  };
}

function entry(over: Partial<GuardState["fingerprints"][string]> = {}): GuardState["fingerprints"][string] {
  return {
    class: "user_facing",
    route: "/api/orders",
    summary: "order failed",
    lastAlertAt: null,
    lastSeenAt: NOW_ISO,
    samples: [{ at: NOW_ISO, failures: 30, volume: null }],
    chronic: false,
    ...over,
  };
}

function seed(state: GuardState, comments: IssueComment[] = [], finding = true): void {
  const issues = [issue({ number: 1, title: "Guard state", body: renderStateBody(state) })];
  if (finding) issues.push(issue({ number: 2, title: "[guard] order failed", body: `${fpMarker(FP)}\n\nbody\n` }));
  writeJson("issues.json", issues);
  writeJson("comments/1.json", comments);
  writeJson("comments/2.json", []);
}

const comment = (id: number, body: string, author = bot, createdAt = NOW_ISO): IssueComment => ({ id, body, author, createdAt });

type Send = (input: string, opts: unknown) => Promise<{ result(): Promise<{ status: string; data: unknown }> }>;
function ctxWith(agents: Record<string, Send>, auth: unknown = admin) {
  return {
    session: { auth: { current: auth } },
    abortSignal: new AbortController().signal,
    agent: (name: string) => ({ send: agents[name] }),
    getToken: async () => "unused",
  } as never;
}
const completed = (data: unknown): Send => async () => ({ result: async () => ({ status: "completed", data }) });
const run = (auth: unknown, input: unknown, agents: Record<string, Send> = {}) =>
  (guardCommand as unknown as { execute(i: unknown, c: unknown): Promise<unknown> }).execute(input, ctxWith(agents, auth));

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "qa-guard-command-"));
  seed(emptyState());
  writeJson("permissions.json", { default: "none", writer: "write", reader: "read" });
  vi.stubEnv("QA_AGENT_FIXTURES", dir);
  vi.stubEnv("GUARD_SLACK_TEAM_ID", TEAM);
  vi.stubEnv("GUARD_SLACK_ADMINS", "UADMIN1");
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  vi.mocked(getPorts).mockReset();
  vi.mocked(getPorts).mockImplementation(() => createFixturePorts(dir));
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe("authorize", () => {
  it("status passes for a Slack member of the team", async () => {
    expect(await authorize(member, "status")).toEqual({ ok: true });
    expect(await authorize(member, "chronic")).toEqual({ ok: true });
    expect(await run(member, { command: "status" })).toMatchObject({ ok: true, text: expect.stringContaining("Guard status") });
  });

  it("mute and investigate need a Slack admin or a GitHub writer", async () => {
    for (const verb of ["mute", "investigate"] as const) {
      expect(await authorize(admin, verb)).toEqual({ ok: true });
      expect(await authorize(githubRequester("writer"), verb)).toEqual({ ok: true });
      expect(await authorize(member, verb)).toEqual(DENIED);
      expect(await authorize(githubRequester("reader"), verb)).toEqual(DENIED);
      expect(await authorize(githubRequester("stranger"), verb)).toEqual(DENIED);
    }
  });

  it("refuses a bot, another team, a non-Slack local-dev caller, the CI principal, a schedule and a null caller", async () => {
    const callers = [
      slackCaller({ userId: "UADMIN1", teamId: TEAM, bot: true }),
      slackCaller({ userId: "UADMIN1", teamId: "T2" }),
      localDevCaller(),
      ciPrincipal({ ciRepository: "acme/shop" }),
      scheduleCaller(),
      null,
    ];
    for (const c of callers) {
      for (const verb of ["status", "mute", "investigate"] as const) {
        expect(await authorize(c, verb)).toEqual(DENIED);
      }
    }
  });
});

describe("refusal comes before any write and any agent call", () => {
  it("mute from a non-admin member, a bot, another team and a non-Slack local-dev caller writes nothing", async () => {
    const callers = [
      member,
      slackCaller({ userId: "UADMIN1", teamId: TEAM, bot: true }),
      slackCaller({ userId: "UADMIN1", teamId: "T2" }),
      localDevCaller(),
      githubRequester("reader"),
    ];
    for (const c of callers) {
      expect(await run(c, { command: "mute", fingerprint: FP, hours: 2 })).toEqual(DENIED);
    }
    expect(writes()).toEqual([]);
  });

  it("investigate from a non-admin makes no agent call and no write", async () => {
    const investigator = vi.fn(completed({ hypothesis: "h", evidence: [], confidence: 0.1 }));
    for (const c of [member, githubRequester("reader"), localDevCaller()]) {
      expect(await run(c, { command: "investigate", fingerprint: FP }, { investigator })).toEqual(DENIED);
    }
    expect(investigator).not.toHaveBeenCalled();
    expect(writes()).toEqual([]);
  });
});

describe("validate", () => {
  it("accepts a valid command and refuses a bad fingerprint, missing hours and a missing fingerprint", async () => {
    expect(await validate({ command: "status" })).toEqual({ ok: true });
    expect(await validate({ command: "mute", fingerprint: FP, hours: 3 })).toEqual({ ok: true });
    expect(await validate({ command: "mute", fingerprint: "x --> <!-- y", hours: 3 })).toMatchObject({ ok: false });
    expect(await validate({ command: "mute", fingerprint: FP })).toMatchObject({ ok: false });
    expect(await validate({ command: "investigate" })).toMatchObject({ ok: false });
  });

  it("an invalid fingerprint is refused before loadState", async () => {
    const spy = vi.fn(() => createFixturePorts(dir));
    vi.mocked(getPorts).mockImplementation(spy);
    const out = await run(admin, { command: "mute", fingerprint: "bad fp", hours: 2 });
    expect(out).toMatchObject({ ok: false });
    expect((out as { error: string }).error).toContain("fingerprint");
    expect(spy).not.toHaveBeenCalled();
    expect(writes()).toEqual([]);
  });
});

describe("loadState", () => {
  it("reads the bot-authored state issue, folds a bot investigation and ignores a user-authored one", async () => {
    seed(
      emptyState(),
      [
        comment(1, investigatedMarker(FP, NOW_ISO)),
        comment(2, investigatedMarker("b".repeat(64), NOW_ISO), human),
      ],
    );
    const out = await loadState(NOW_ISO);
    expect(out).toMatchObject({ ok: true, stateIssue: 1 });
    if (out.ok) {
      expect(out.state.investigations).toEqual([`${NOW_ISO}#${FP}`]);
      expect(out.open.map((i) => i.number)).toContain(2);
    }
  });

  it("reports no state when the state issue is user-authored, and creates nothing", async () => {
    writeJson("issues.json", [issue({ number: 1, title: "Guard state", body: renderStateBody(emptyState()), author: human })]);
    writeJson("comments/1.json", []);
    const out = await loadState(NOW_ISO);
    expect(out).toMatchObject({ ok: true, stateIssue: null });
    expect(writes()).toEqual([]);
  });

  it("returns an error, not a throw, when the port fails", async () => {
    vi.mocked(getPorts).mockImplementation(() => {
      throw new Error("port down");
    });
    expect(await loadState(NOW_ISO)).toEqual({ ok: false, error: "port down" });
  });
});

describe("read verbs", () => {
  it("status counts the open findings and chronic prints the chronic fingerprints", async () => {
    seed({ ...emptyState(), fingerprints: { [FP]: entry({ chronic: true, summary: "a *bold* _x_" }) } });
    const status = (await run(member, { command: "status" })) as { ok: true; text: string };
    expect(status.text).toContain("- Open guard issues: 1");
    expect(status.text).toContain("- Chronic fingerprints: 1");
    const chronic = (await run(member, { command: "chronic" })) as { ok: true; text: string };
    expect(chronic.text).toContain(FP);
    expect(chronic.text).toContain("a ＊bold＊ ＿x＿");
    expect(writes()).toEqual([]);
  });

  it("status works when no state issue exists yet", async () => {
    writeJson("issues.json", []);
    expect(await run(member, { command: "status" })).toMatchObject({ ok: true, text: expect.stringContaining("Last sweep: never") });
  });
});

describe("mute", () => {
  it("from an admin writes one bot comment on the state issue and reports clamped for 500 hours", async () => {
    const out = await run(admin, { command: "mute", fingerprint: FP, hours: 500 });
    const until = new Date(NOW.getTime() + 168 * HOUR).toISOString();
    expect(out).toEqual({ ok: true, muted: FP, until, clamped: true });
    const w = writes();
    expect(w).toHaveLength(1);
    expect(w[0]).toMatchObject({ op: "commentIssue", n: 1 });
    expect(String(w[0].body)).toContain(`<!-- qa-agent:mute fp=${FP} until=${until} -->`);
  });

  it("a GitHub writer mutes within the cap without clamping", async () => {
    const out = await run(githubRequester("writer"), { command: "mute", fingerprint: FP, hours: 2 });
    expect(out).toEqual({ ok: true, muted: FP, until: new Date(NOW.getTime() + 2 * HOUR).toISOString(), clamped: false });
    expect(writes()).toHaveLength(1);
  });

  it("refuses with no write when there is no state issue", async () => {
    writeJson("issues.json", []);
    expect(await run(admin, { command: "mute", fingerprint: FP, hours: 2 })).toMatchObject({ ok: false });
    expect(writes()).toEqual([]);
  });

  it("writeMute returns an error when the comment fails", async () => {
    vi.mocked(getPorts).mockImplementation(() => {
      const p = createFixturePorts(dir);
      return { ...p, github: { ...p.github, commentIssue: async () => { throw new Error("gh down"); } } };
    });
    expect(await writeMute(1, FP, 2, NOW_ISO)).toEqual({ ok: false, error: "gh down" });
  });
});

describe("investigate", () => {
  const stateWithFp = (): GuardState => ({ ...emptyState(), fingerprints: { [FP]: entry() } });

  it("writes the investigated marker before the agent call, then posts the verified result on the finding issue", async () => {
    seed(stateWithFp());
    const order: string[] = [];
    const investigator = vi.fn(async (input: string) => {
      order.push(`agent after ${writes().length} writes`);
      expect(JSON.parse(input).cluster.fingerprint).toBe(FP);
      return { result: async () => ({ status: "completed", data: { hypothesis: "bad input @org/team", evidence: ["order failed", "invented"], confidence: 0.6 } }) };
    });
    const out = await run(admin, { command: "investigate", fingerprint: FP }, { investigator: investigator as Send });
    expect(out).toEqual({ ok: true, investigated: FP });
    expect(order).toEqual(["agent after 1 writes"]);
    const w = writes();
    expect(w).toHaveLength(2);
    expect(w[0]).toMatchObject({ op: "commentIssue", n: 1 });
    expect(String(w[0].body)).toContain(`<!-- qa-agent:investigated fp=${FP} at=${NOW_ISO} -->`);
    expect(w[1]).toMatchObject({ op: "commentIssue", n: 2 });
    const posted = String(w[1].body);
    expect(posted).toContain("order failed");
    expect(posted).not.toContain("invented");
    expect(posted).not.toContain("@org");
    expect(posted.length).toBeLessThan(65_536);
  });

  it("with the budget used up returns budget exhausted and writes nothing", async () => {
    const entries = [`${NOW_ISO}#${"b".repeat(64)}`, `${NOW_ISO}#${"c".repeat(64)}`];
    seed({ ...stateWithFp(), investigations: entries });
    const investigator = vi.fn(completed({ hypothesis: "h", evidence: [], confidence: 0.1 }));
    expect(await run(admin, { command: "investigate", fingerprint: FP }, { investigator })).toEqual({ ok: false, error: "budget exhausted" });
    expect(investigator).not.toHaveBeenCalled();
    expect(writes()).toEqual([]);
  });

  it("counts a bot investigated comment already on the state issue against the budget", async () => {
    seed(stateWithFp(), [comment(1, investigatedMarker("b".repeat(64), NOW_ISO)), comment(2, investigatedMarker("c".repeat(64), NOW_ISO))]);
    expect(await run(admin, { command: "investigate", fingerprint: FP })).toEqual({ ok: false, error: "budget exhausted" });
    expect(writes()).toEqual([]);
  });

  it("refuses with no write when the fingerprint has no open bot issue or no state entry", async () => {
    seed(stateWithFp(), [], false);
    expect(await run(admin, { command: "investigate", fingerprint: FP })).toMatchObject({ ok: false });
    seed(emptyState());
    expect(await run(admin, { command: "investigate", fingerprint: FP })).toMatchObject({ ok: false });
    expect(writes()).toEqual([]);
  });

  it("a failed investigator keeps the marker (the budget is spent) and posts nothing", async () => {
    seed(stateWithFp());
    const failing: Send = async () => ({ result: async () => ({ status: "failed", data: null }) });
    expect(await run(admin, { command: "investigate", fingerprint: FP }, { investigator: failing })).toEqual({ ok: false, error: "investigation failed" });
    expect(writes()).toHaveLength(1);
  });

  it("an investigator that throws is reported, not thrown", async () => {
    seed(stateWithFp());
    const throwing: Send = async () => {
      throw new Error("boom");
    };
    expect(await run(admin, { command: "investigate", fingerprint: FP }, { investigator: throwing })).toEqual({ ok: false, error: "investigation failed" });
  });

  it("with no verified evidence posts the no-hypothesis text", async () => {
    seed(stateWithFp());
    await run(admin, { command: "investigate", fingerprint: FP }, { investigator: completed({ hypothesis: "h", evidence: ["nope"], confidence: 0.9 }) });
    expect(String(writes()[1].body)).toContain("no verified hypothesis");
  });

  it("investigate and runCommand are exported for the workflow", async () => {
    expect(typeof investigate).toBe("function");
    expect(typeof runCommand).toBe("function");
    expect(await readClock()).toEqual({ ok: true, now: NOW_ISO });
  });
});
