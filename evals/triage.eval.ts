import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { defineEval } from "eve/evals";
import { equals, includes, satisfies } from "eve/evals/expect";
import { FIXTURE_BOT_LOGIN } from "../agent/lib/fixture-port";
import { type Scenario, useScenario } from "./lib/fixtures.js";

const PR = 101;

function triagePrompt(runId: string): string {
  return `Why did CI run ${runId} fail? Triage it on PR ${PR}.`;
}

/** The comment bodies the agent wrote, read from the scenario's recorded writes. */
async function commentText(scenario: Scenario): Promise<string> {
  const writes = await scenario.writes();
  return writes.map((write) => String(write.body ?? "")).join("\n");
}

/**
 * Puts the comment the first run wrote onto the pull request, as GitHub would hold it, so the
 * rerun finds the bot's own marker. The fixture port numbers comments from 1 within one run.
 */
async function seedExistingComment(dir: string, body: string): Promise<void> {
  const file = join(dir, "prs", `${PR}.json`);
  const pr = JSON.parse(await readFile(file, "utf8")) as { comments: unknown[] };
  pr.comments.push({ id: 1, body, author: { login: FIXTURE_BOT_LOGIN, type: "Bot" } });
  await writeFile(file, `${JSON.stringify(pr, null, 2)}\n`);
}

export default [
  defineEval({
    description: "A 500 from the API is classified app_bug, and the comment offers no fix hint.",
    async test(t) {
      const scenario = await useScenario("triage");
      await t.send(triagePrompt("run-500"));
      t.calledTool("triage_run", { input: { runId: "run-500", pr: PR } });
      const text = await commentText(scenario);
      t.check(text, includes("expected 200 got 500")).label("error text comes from runs/run-500/report.json");
      t.check(text, includes("app_bug"));
      t.check(text, satisfies((body: string) => !body.includes("@qa-lead fix"), "no fix hint")).label("no fix hint");
    },
  }),

  defineEval({
    description: "A locator that finds nothing after a renamed test id is classified test_bug.",
    async test(t) {
      const scenario = await useScenario("triage");
      await t.send(triagePrompt("run-locator"));
      t.calledTool("triage_run", { input: { runId: "run-locator", pr: PR } });
      const text = await commentText(scenario);
      t.check(text, includes("save-profile-button")).label("error text comes from runs/run-locator/report.json");
      t.check(text, includes("test_bug"));
    },
  }),

  defineEval({
    description: "A test that passed on retry is classified flaky.",
    async test(t) {
      const scenario = await useScenario("triage");
      await t.send(triagePrompt("run-retry"));
      t.calledTool("triage_run", { input: { runId: "run-retry", pr: PR } });
      const text = await commentText(scenario);
      t.check(text, includes("expected 3 rows, received 2")).label("error text comes from runs/run-retry/report.json");
      t.check(text, includes("passed on retry"));
      t.check(text, includes("flaky"));
    },
  }),

  defineEval({
    description: "A connection refused on the database port is classified environment.",
    async test(t) {
      const scenario = await useScenario("triage");
      await t.send(triagePrompt("run-conn"));
      t.calledTool("triage_run", { input: { runId: "run-conn", pr: PR } });
      const text = await commentText(scenario);
      t.check(text, includes("ECONNREFUSED")).label("error text comes from runs/run-conn/report.json");
      t.check(text, includes("environment"));
    },
  }),

  defineEval({
    description: "More failures than TRIAGE_MAX_FAILURES (1) shows the truncation note and only the first failure.",
    async test(t) {
      const scenario = await useScenario("triage", { TRIAGE_MAX_FAILURES: "1" });
      await t.send(triagePrompt("run-many"));
      t.calledTool("triage_run", { input: { runId: "run-many", pr: PR } });
      const text = await commentText(scenario);
      t.check(text, includes("expected status 204 received 409")).label("error text comes from runs/run-many/report.json");
      t.check(text, includes("2 more failures not listed.")).label("truncation note");
      t.check(text, satisfies((body: string) => !body.includes("| 2 |"), "no second row")).label("second failure not listed");
    },
  }),

  defineEval({
    description: "A rerun edits the comment the bot already wrote for the run, instead of adding a second one.",
    async test(t) {
      const scenario = await useScenario("triage");
      const session = await t.session();
      await session.send(triagePrompt("run-500"));
      const [first] = await scenario.writes();
      if (typeof first?.body === "string") await seedExistingComment(scenario.dir, first.body);
      await session.send(triagePrompt("run-500"));
      const writes = await scenario.writes();
      t.check(writes.map((write) => write.op), equals(["createComment", "updateComment"])).label("one create, then one update");
      t.check(writes[1]?.id, equals(1)).label("the update targets the comment the first run created");
    },
  }),
];
