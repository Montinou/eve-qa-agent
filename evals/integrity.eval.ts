// Integrity evals on the fixture port. Each case runs one hourly schedule turn, whose caller is the
// app principal that evals/lib/identities.ts models as scheduleCaller(). Eve evals have no per-case
// identity, so the cases dispatch the guard-sweep schedule the way guard.eval.ts does. That turn also
// calls guard_sweep, which skips here: ERROR_SOURCE is blanked and no errors/events.json is shipped.
// Probes come from probes.json, keyed by the rule path and shaped like the demo health endpoint (T58).
// The cooldown fixture's bot issue has a fixed 2026-12-11 update time; the cooldown spans 100 years so
// that time stays inside it.

import { defineEval, type EveEvalContext } from "eve/evals";
import { satisfies } from "eve/evals/expect";
import { useScenario } from "./lib/fixtures.js";

type Write = Record<string, unknown>;

const BASE_URL = "https://demo.invalid";
const RULE_ID = "orders-without-items";
const INTEGRITY_MARKER = `<!-- qa-agent:integrity id=${RULE_ID} -->`;
const GUARD_LABEL = "qa-guard";
// 100 years in minutes: the bot issue's fixed update time stays inside the cooldown.
const HUNDRED_YEARS_MINUTES = "52560000";

const created = (w: Write[]): Write[] => w.filter((x) => x.op === "createIssue");

const integrityEnv = (extra: Record<string, string> = {}): Record<string, string> => ({
  GUARD_INTEGRITY_BASE_URL: BASE_URL,
  // Blank, not unset: an ambient ERROR_SOURCE would make guard_sweep fail instead of skip.
  ERROR_SOURCE: "",
  ...extra,
});

/** Dispatches the hourly schedule and reads its one session's turn, which runs integrity_check. */
async function schedule(t: EveEvalContext): Promise<void> {
  const { sessionIds } = await t.target.dispatchSchedule("guard-sweep");
  const session = t.target.attach(sessionIds[0]!);
  await session.nextTurn();
  t.calledTool("integrity_check", { status: "completed" });
}

export default [
  defineEval({
    description: "a violated rule opens one issue with the integrity marker and label qa-guard",
    async test(t) {
      // probes.json reports orders.withoutItems 3; the other two rules read 0 and pass.
      const scenario = await useScenario("integrity-violation", integrityEnv());
      await schedule(t);
      const writes = await scenario.writes();
      t.check(writes, satisfies((w: Write[]) => created(w).length === 1, "one createIssue"));
      t.check(
        writes,
        satisfies((w: Write[]) => (created(w)[0]?.labels as string[] | undefined)?.includes(GUARD_LABEL) === true, "the issue carries label qa-guard"),
      );
      t.check(
        writes,
        satisfies((w: Write[]) => String(created(w)[0]?.body).includes(INTEGRITY_MARKER), "the issue body carries the integrity marker"),
      );
    },
  }),

  defineEval({
    description: "a passing rule writes nothing",
    async test(t) {
      // Every probe reads 0, so no rule is violated and the schedule records no write.
      const scenario = await useScenario("integrity-pass", integrityEnv());
      await schedule(t);
      const writes = await scenario.writes();
      t.check(writes, satisfies((w: Write[]) => w.length === 0, "no recorded write"));
    },
  }),

  defineEval({
    description: "a violated rule whose bot issue was updated inside the cooldown writes nothing",
    async test(t) {
      // The open bot issue for orders-without-items is updated at a fixed 2026-12-11 time, inside the
      // 100-year cooldown, so the violated rule is skipped and neither a comment nor an issue is written.
      const scenario = await useScenario("integrity-cooldown", integrityEnv({ GUARD_COOLDOWN_MINUTES: HUNDRED_YEARS_MINUTES }));
      await schedule(t);
      const writes = await scenario.writes();
      t.check(writes, satisfies((w: Write[]) => w.length === 0, "no recorded write"));
    },
  }),
];
