// Brief evals on the fixture port. Each case dispatches the daily guard-brief schedule, whose caller is
// the app principal that evals/lib/identities.ts models as scheduleCaller(). Eve evals have no per-case
// identity, so the cases reach guard_sweep (mode brief) the way guard.eval.ts and integrity.eval.ts do:
// through t.target.dispatchSchedule, which runs the turn as the schedule's own app identity.
//
// The fixture port differs from the real one in two ways that shape these cases:
// - It always carries a notify port, and records a `notify` write for it, whether or not
//   GUARD_SLACK_CHANNEL is set. A Slack-less scenario cannot be expressed on it, so the first case
//   checks the GitHub writes only and does not claim anything about notify.
// - A created issue lives in memory of one port instance, and every step builds its own. The brief the
//   first dispatch creates is therefore not visible to the second, so the first case writes it into the
//   scenario's issues.json between the two dispatches, as it would be after the real create.

import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { defineEval, type EveEvalContext } from "eve/evals";
import { satisfies } from "eve/evals/expect";
import { useScenario, type Scenario } from "./lib/fixtures.js";

type Write = Record<string, unknown>;

const FIXTURE_BOT_LOGIN = "qa-agent-fixture[bot]";
const BRIEF_ISSUE = 2;
const SLACK_BRIEF_ISSUE = 3;
// Synthetic repository slug: the notify text links `https://github.com/<repo>/issues/<n>`.
const REPO = "example-org/example-repo";
const SLACK_CHANNEL = "C0EXAMPLE01";

const created = (w: Write[]): Write[] => w.filter((x) => x.op === "createIssue");
const updated = (w: Write[]): Write[] => w.filter((x) => x.op === "updateIssueBody");
const notified = (w: Write[]): Write[] => w.filter((x) => x.op === "notify");
const githubOps = (w: Write[]): string[] => w.filter((x) => x.op !== "notify").map((x) => String(x.op));

/** Dispatches the daily brief schedule and reads its one session's turn, which runs guard_sweep. */
async function brief(t: EveEvalContext): Promise<void> {
  const { sessionIds } = await t.target.dispatchSchedule("guard-brief");
  const session = t.target.attach(sessionIds[0]!);
  await session.nextTurn();
  t.calledTool("guard_sweep", { status: "completed" });
}

/** Adds the issue the first brief created to the scenario's issues.json, as it exists after the real create. */
async function persistCreatedBrief(scenario: Scenario): Promise<void> {
  const [first] = created(await scenario.writes());
  if (first === undefined) throw new Error("the first brief recorded no createIssue");
  const file = join(scenario.dir, "issues.json");
  const issues = JSON.parse(await readFile(file, "utf8")) as Write[];
  const stamp = "2026-12-11T00:00:00.000Z";
  issues.push({
    number: BRIEF_ISSUE,
    title: first.title,
    body: first.body,
    state: "open",
    labels: first.labels,
    author: { login: FIXTURE_BOT_LOGIN, type: "Bot" },
    createdAt: stamp,
    updatedAt: stamp,
    closedAt: null,
  });
  await writeFile(file, `${JSON.stringify(issues, null, 2)}\n`);
}

export default [
  defineEval({
    description: "with no Slack channel, two briefs record one createIssue then one updateIssueBody and no notify",
    async test(t) {
      // Only the state issue (#1) exists, so the first brief creates #2; the second finds it and updates it.
      const scenario = await useScenario("brief-github", { GUARD_SLACK_CHANNEL: "" });
      await brief(t);
      await persistCreatedBrief(scenario);
      await brief(t);
      const writes = await scenario.writes();
      t.check(writes, satisfies((w: Write[]) => created(w).length === 1, "one createIssue"));
      t.check(writes, satisfies((w: Write[]) => updated(w).length === 1, "one updateIssueBody"));
      t.check(
        writes,
        satisfies((w: Write[]) => githubOps(w).join(",") === "createIssue,updateIssueBody", "the create comes before the update"),
      );
      t.check(
        writes,
        satisfies((w: Write[]) => updated(w)[0]?.n === BRIEF_ISSUE, "the update targets the issue the first brief created"),
      );
    },
  }),

  defineEval({
    description: "with GUARD_SLACK_CHANNEL set, the brief records one notify whose text links the brief issue",
    async test(t) {
      // State #1 and an open finding #2 exist, so the brief is created as #3. The link is matched by its
      // URL path: Slack text swaps `*`, `_` and `~` for fullwidth lookalikes, and the URL holds none.
      const scenario = await useScenario("brief-slack", { GUARD_SLACK_CHANNEL: SLACK_CHANNEL, QA_AGENT_REPO: REPO });
      await brief(t);
      const writes = await scenario.writes();
      t.check(writes, satisfies((w: Write[]) => created(w).length === 1, "one createIssue"));
      t.check(writes, satisfies((w: Write[]) => notified(w).length === 1, "one notify"));
      t.check(
        writes,
        satisfies(
          (w: Write[]) => String(notified(w)[0]?.text).includes(`github.com/${REPO}/issues/${SLACK_BRIEF_ISSUE}`),
          "the notify text links the brief issue",
        ),
      );
    },
  }),
];
