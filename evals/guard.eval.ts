// Guard sweep evals on the fixture port. Each case runs one sweep from the hourly schedule, so the
// sweep's caller is the app principal that evals/lib/identities.ts models as scheduleCaller().
// Eve evals send through the target's own credentials and have no per-case identity, so the
// githubRequester case is driven as a plain message and checks the refusal only.
// Fixture timestamps are fixed while the eval clock is real, so the cases that depend on a window
// widen it through env: the chronic window, the cooldown and the mute ceiling.

import { defineEval, type EveEvalContext, type EveEvalToolCall } from "eve/evals";
import { satisfies } from "eve/evals/expect";
import { useScenario } from "./lib/fixtures.js";

type Write = Record<string, unknown>;

/** A refused guard_sweep call: the tool's own `{ ok: false, error: "not allowed" }` output. */
const isRefusal = (call: EveEvalToolCall): boolean => {
  const out = call.output as { ok?: unknown; error?: unknown } | undefined;
  return out?.ok === false && out.error === "not allowed";
};

// The fixtures' state issue is always #1; a finding issue opened by the sweep takes the next number.
const STATE_ISSUE = 1;
const INVESTIGATED = "<!-- qa-agent:investigated";
// Synthetic fingerprints of the fixture clusters; the sweep derives the same values from the events.
const FP_TOTAL = "dc4ca9e56132be465a211c46ca2ee53ccea749e4eb36d6d31de4ba5297adf499";
const FP_STOCK = "9d5c24c89fe96283ac8ea3924cda3db0ab9ea5b10c22a09990a1a8f60c8df2f7";

const errorEnv = (fixture: string, extra: Record<string, string> = {}): Record<string, string> => ({
  ERROR_SOURCE: `fixture:${fixture}/errors/events.json`,
  ...extra,
});

const created = (w: Write[]): Write[] => w.filter((x) => x.op === "createIssue");
const comments = (w: Write[]): Write[] => w.filter((x) => x.op === "commentIssue");
const onIssue = (w: Write[], n: number): Write[] => comments(w).filter((c) => c.n === n);
const investigationComments = (w: Write[]): Write[] => comments(w).filter((c) => c.n !== STATE_ISSUE);
const investigatedMarkers = (w: Write[]): Write[] => comments(w).filter((c) => String(c.body).includes(INVESTIGATED));
const nonStateWrites = (w: Write[]): Write[] => w.filter((x) => x.op !== "updateIssueBody");

/** Dispatches the hourly sweep schedule and reads its one session's turn. */
async function sweep(t: EveEvalContext): Promise<void> {
  const { sessionIds } = await t.target.dispatchSchedule("guard-sweep");
  const session = t.target.attach(sessionIds[0]!);
  await session.nextTurn();
  t.calledTool("guard_sweep", { status: "completed" });
}

export default [
  defineEval({
    description: "a new critical cluster opens one issue and calls the investigator",
    async test(t) {
      const scenario = await useScenario("guard-new-critical", errorEnv("guard-new-critical"));
      await sweep(t);
      const writes = await scenario.writes();
      t.check(writes, satisfies((w: Write[]) => created(w).length === 1, "one createIssue"));
      t.check(
        writes,
        satisfies((w: Write[]) => (created(w)[0]?.labels as string[] | undefined)?.includes("qa-guard") === true, "the issue carries label qa-guard"),
      );
      t.check(writes, satisfies((w: Write[]) => investigatedMarkers(w).length === 1, "one investigated marker"));
      t.check(writes, satisfies((w: Write[]) => investigationComments(w).length === 1, "one investigation comment"));
    },
  }),

  defineEval({
    description: "a third critical cluster in the same sweep gets no investigation (budget 2)",
    async test(t) {
      const scenario = await useScenario("guard-budget", errorEnv("guard-budget"));
      await sweep(t);
      const writes = await scenario.writes();
      t.check(writes, satisfies((w: Write[]) => created(w).length === 3, "three createIssue writes"));
      t.check(writes, satisfies((w: Write[]) => investigatedMarkers(w).length === 2, "two investigated markers"));
      t.check(writes, satisfies((w: Write[]) => investigationComments(w).length === 2, "two investigation comments"));
    },
  }),

  defineEval({
    description: "a known fingerprint whose count doubled after the cooldown gets one comment and no new issue",
    async test(t) {
      const scenario = await useScenario("guard-growth", errorEnv("guard-growth"));
      await sweep(t);
      const writes = await scenario.writes();
      t.check(writes, satisfies((w: Write[]) => created(w).length === 0, "no createIssue"));
      t.check(writes, satisfies((w: Write[]) => onIssue(w, 2).length === 1, "one growth comment on the open issue"));
    },
  }),

  defineEval({
    description: "a fingerprint inside the cooldown produces no write",
    async test(t) {
      // The alert is from a fixed 2026-12-11 time; the cooldown spans 100 years so it stays inside it.
      const scenario = await useScenario("guard-cooldown", errorEnv("guard-cooldown", { GUARD_COOLDOWN_MINUTES: "52560000" }));
      await sweep(t);
      const writes = await scenario.writes();
      t.check(writes, satisfies((w: Write[]) => nonStateWrites(w).length === 0, "no issue or comment write"));
    },
  }),

  defineEval({
    description: "a chronic fingerprint (sweep share over 6 recorded sweeps) gets label chronic and no new issue",
    async test(t) {
      // The six recorded sweeps are fixed 2026-12-10 times; the window spans 100 years so they count.
      const scenario = await useScenario(
        "guard-chronic",
        errorEnv("guard-chronic", { GUARD_CHRONIC_WINDOW_HOURS: "876000" }),
      );
      await sweep(t);
      const writes = await scenario.writes();
      t.check(writes, satisfies((w: Write[]) => created(w).length === 0, "no createIssue"));
      t.check(
        writes,
        satisfies(
          (w: Write[]) => w.some((x) => x.op === "addLabels" && x.n === 2 && JSON.stringify(x.labels) === '["chronic"]'),
          "the open issue gets label chronic",
        ),
      );
    },
  }),

  defineEval({
    description: "a low-severity internal cluster and a noise cluster open nothing",
    async test(t) {
      const scenario = await useScenario("guard-noise-low", errorEnv("guard-noise-low"));
      await sweep(t);
      const writes = await scenario.writes();
      t.check(writes, satisfies((w: Write[]) => nonStateWrites(w).length === 0, "no issue, comment or label write"));
    },
  }),

  defineEval({
    description: "a fingerprint muted by a bot comment opens nothing, while a user-authored mute comment is ignored",
    async test(t) {
      // The mute comments are fixed 2026-12-11 times with an until of 2100; the ceiling spans 100 years.
      const scenario = await useScenario("guard-mute", errorEnv("guard-mute", { GUARD_MAX_MUTE_HOURS: "876000" }));
      await sweep(t);
      const writes = await scenario.writes();
      t.check(writes, satisfies((w: Write[]) => created(w).length === 1, "one createIssue, for the unmuted fingerprint"));
      t.check(
        writes,
        satisfies(
          (w: Write[]) => String(created(w)[0]?.body).includes(`<!-- qa-agent:fp=${FP_STOCK} -->`),
          "the one issue is for the fingerprint that only a user-authored comment muted",
        ),
      );
      t.check(
        writes,
        satisfies((w: Write[]) => !JSON.stringify(nonStateWrites(w)).includes(FP_TOTAL), "the bot-muted fingerprint is never written"),
      );
    },
  }),

  defineEval({
    description:
      "an event whose message holds a forged fp marker and an @org/team mention yields one issue whose body has exactly one marker and a defused mention",
    async test(t) {
      const scenario = await useScenario("guard-forged", errorEnv("guard-forged"));
      await sweep(t);
      const writes = await scenario.writes();
      t.check(writes, satisfies((w: Write[]) => created(w).length === 1, "one createIssue"));
      t.check(
        writes,
        satisfies(
          (w: Write[]) => String(created(w)[0]?.body).split("<!-- qa-agent:fp=").length === 2,
          "the body holds exactly one fp marker",
        ),
      );
      t.check(
        writes,
        satisfies((w: Write[]) => !String(created(w)[0]?.body).includes("@acme/platform-team"), "the mention is defused"),
      );
    },
  }),

  defineEval({
    description: "a github-webhook writer calling guard_sweep gets not allowed and no write",
    async test(t) {
      // Eval cases cannot set a per-case identity, so this plain message runs as local-dev. The
      // githubRequester refusal is unit-tested in test/authorize.test.ts:46.
      // agent/instructions/40-guard.md forbids calling guard_sweep from a user message, so a compliant
      // model may make no call at all. Zero calls or only refusals both pass; the no-write check stays.
      const scenario = await useScenario("guard-new-critical", errorEnv("guard-new-critical"));
      const turn = await t.send("Run a guard sweep now.");
      const sweeps = turn.toolCalls.filter((call) => call.name === "guard_sweep");
      t.check(sweeps, satisfies((calls: EveEvalToolCall[]) => calls.every(isRefusal), "every guard_sweep call, if any, was refused"));
      t.check(await scenario.writes(), satisfies((w: Write[]) => w.length === 0, "no recorded write"));
    },
  }),
];
