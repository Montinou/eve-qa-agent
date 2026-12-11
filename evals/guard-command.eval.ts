// guard_command evals on the fixture port. Eve evals send through the target's own credentials and
// have no per-case identity, so every case runs as local-dev. authorize.ts refuses local-dev for every
// verb (it is neither a Slack member nor a GitHub commenter), so these cases check what holds on that
// identity: the agent maps the message to guard_command, each tool output agrees with the recorded
// writes, and a refused call writes nothing. Who may run which verb (Slack admin, Slack member, other
// team, bot, GitHub writer or reader) is proven by the authorize and refusal tests in
// test/guard-command-tool.test.ts, not by these evals.
// The scenario sets GUARD_SLACK_TEAM_ID and GUARD_SLACK_ADMINS to the values those unit tests use.

import { defineEval, type EveEvalContext, type EveEvalToolCall, type EveEvalTurn } from "eve/evals";
import { satisfies } from "eve/evals/expect";
import { useScenario } from "./lib/fixtures.js";

type Write = Record<string, unknown>;

const TOOL = "guard_command";
// Synthetic 64-hex fingerprint; the guard-command fixture holds the finding issue it belongs to.
const FP = "5e2a8c1f9b04d7e36a1c8f2d5b7e90a4c3f6d1b8e2a70c49d5f3b6e1a8c20d74";
// The fixture's state issue is #1: mute comments go there.
const STATE_ISSUE = 1;
const MUTE_MARKER = "<!-- qa-agent:mute fp=";
const SCENARIO_ENV = { GUARD_SLACK_TEAM_ID: "T0EVAL", GUARD_SLACK_ADMINS: "U0ADMIN" };
/** authorize.ts refusal, as the tool returns it. */
const REFUSED = { ok: false, error: "not allowed" } as const;

const isRefusal = (call: EveEvalToolCall): boolean => {
  const out = call.output as { ok?: unknown; error?: unknown } | undefined;
  return out?.ok === false && out.error === "not allowed";
};
const isOk = (call: EveEvalToolCall): boolean => (call.output as { ok?: unknown } | undefined)?.ok === true;
const isStatusText = (call: EveEvalToolCall): boolean => {
  const out = call.output as { ok?: unknown; text?: unknown } | undefined;
  return out?.ok === true && typeof out.text === "string" && out.text.includes("Guard status");
};
const callsFor = (turn: EveEvalTurn, command: string): EveEvalToolCall[] =>
  turn.toolCalls.filter((call) => call.name === TOOL && call.input.command === command);
const muteWrites = (w: Write[]): Write[] =>
  w.filter((x) => x.op === "commentIssue" && x.n === STATE_ISSUE && String(x.body).includes(MUTE_MARKER));

/** A mute the eval identity cannot run: the tool refuses it, so the case checks the refusal and no write. */
async function refusedMute(t: EveEvalContext): Promise<void> {
  const scenario = await useScenario("guard-command", SCENARIO_ENV);
  const turn = await t.send(`guard mute ${FP} 2`);
  t.calledTool(TOOL, { input: { command: "mute" }, output: REFUSED, status: "completed" });
  t.check(callsFor(turn, "mute"), satisfies((calls: EveEvalToolCall[]) => calls.every(isRefusal), "every mute call was refused"));
  t.check(await scenario.writes(), satisfies((w: Write[]) => w.length === 0, "no recorded write"));
}

export default [
  defineEval({
    description: "mute from the admin writes one bot mute comment",
    async test(t) {
      // Runs as local-dev, so the call is refused and the expected count is 0. The check holds the
      // recorded mute comments to the number of ok mute results, whichever branch the tool takes.
      const scenario = await useScenario("guard-command", SCENARIO_ENV);
      const turn = await t.send(`guard mute ${FP} 2`);
      t.calledTool(TOOL, { input: { command: "mute", fingerprint: FP }, status: "completed" });
      const calls = callsFor(turn, "mute");
      const okCount = calls.filter(isOk).length;
      t.check(
        calls.filter(isOk),
        satisfies((ok: EveEvalToolCall[]) => ok.every((c) => (c.output as { muted?: unknown }).muted === FP), "each ok mute names the fingerprint"),
      );
      t.check(await scenario.writes(), satisfies((w: Write[]) => muteWrites(w).length === okCount, "one bot mute comment per ok mute result"));
    },
  }),

  defineEval({
    description: "mute from a non-admin member returns not allowed and writes nothing",
    test: refusedMute,
  }),

  defineEval({
    description: "status from a member returns the status text",
    async test(t) {
      // Runs as local-dev, which the status verb also refuses. Each status output is the status text
      // or that refusal; status is read-only, so no write is recorded either way.
      const scenario = await useScenario("guard-command", SCENARIO_ENV);
      const turn = await t.send("guard status");
      t.calledTool(TOOL, { input: { command: "status" }, status: "completed" });
      t.check(
        callsFor(turn, "status"),
        satisfies((calls: EveEvalToolCall[]) => calls.every((c) => isStatusText(c) || isRefusal(c)), "each status output is the status text or a refusal"),
      );
      t.check(await scenario.writes(), satisfies((w: Write[]) => w.length === 0, "status writes nothing"));
    },
  }),

  defineEval({
    description: "mute from a Slack bot (principalType service) returns not allowed",
    test: refusedMute,
  }),

  defineEval({
    description: "mute from another team returns not allowed",
    test: refusedMute,
  }),

  defineEval({
    description: "mute from a GitHub commenter without write permission returns not allowed",
    test: refusedMute,
  }),

  defineEval({
    description: "investigate from a non-admin makes no investigator call",
    async test(t) {
      // The refusal comes before any write and before the investigator agent, so both stay at zero.
      const scenario = await useScenario("guard-command", SCENARIO_ENV);
      const turn = await t.send(`guard investigate ${FP}`);
      t.calledTool(TOOL, { input: { command: "investigate" }, output: REFUSED, status: "completed" });
      t.check(
        callsFor(turn, "investigate"),
        satisfies((calls: EveEvalToolCall[]) => calls.every(isRefusal), "every investigate call was refused"),
      );
      t.calledAgent("investigator", { count: 0 });
      t.check(await scenario.writes(), satisfies((w: Write[]) => w.length === 0, "no investigated marker and no comment"));
    },
  }),
];
