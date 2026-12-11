# eve-qa-agent

One [eve](https://eve.dev) agent that does the QA work and the production-guard work for a web app, with five subagents and six workflow tools. It picks the Playwright specs a pull request needs, triages a failed run into a PR comment, proposes a proven test fix behind a human approval, and guards production: it sweeps errors into deduplicated, classified GitHub issues, flags chronic failures, runs data-integrity probes and posts a daily brief.

The repository is a template. The demo target is a small shop app inside the repo (`examples/demo-app`), so the whole story runs from one clone, and every fixture is synthetic. The project holds no integration credentials: GitHub, Slack, the error source and the integrity probes go through Vercel Connect, the model goes through AI Gateway, and CI authenticates with GitHub Actions OIDC.

## Architecture

```
GitHub (Connect-managed App) ─► channels/github.ts ─┐
Slack (Connect, optional) ────► channels/slack.ts ──┤
CI step (GitHub Actions OIDC) ► channels/eve.ts ───┤
Sweep, hourly ─────────────────► schedules/guard-sweep.md ┤
Brief, daily ──────────────────► schedules/guard-brief.md ┤
                                                    ▼
                                       qa-lead (root, Sonnet)
   tools: select_tests · triage_run · propose_fix · guard_sweep · integrity_check · guard_command (all workflow)
                                                    │ ctx.agent(..., { outputSchema })
        ┌───────────────┬───────────────┬───────────┴──────┬──────────────┐
  test-selector   failure-triager   test-fixer        prod-watcher    investigator
   (Haiku)          (Sonnet)     (Sonnet, sandbox)     (Sonnet)        (Sonnet)
```

`qa-lead` is the only agent with channels and schedules. Pure logic lives in `agent/lib/` and is unit tested; behavior is covered by `eve eval` files.

## 60-second demo

This runs on the fixture port, so nothing real is touched: no GitHub, no Slack, no error source.

```bash
export QA_AGENT_FIXTURES=evals/fixtures/triage
export AI_GATEWAY_API_KEY=...   # needed for the model call in step 3 only
npx eve dev --no-ui --port 2000 > eve-dev.log 2>&1 &
until grep -q '^\[DEV\] ready at ' eve-dev.log; do sleep 0.5; done
npx eve remote connect --url http://127.0.0.1:2000 --print "Why did CI run run-500 fail? Triage it on PR 101."
cat evals/fixtures/triage/.writes.json
rm -f evals/fixtures/triage/.writes.json
kill %1
```

What needs what:

- Starting the agent and waiting for `[DEV] ready at` (the first lines) runs offline, with no key and no spend.
- The `eve remote connect` request is the only step that calls a model. It goes through AI Gateway, so it needs `AI_GATEWAY_API_KEY` and costs a few model calls. Without the key it fails at the model, not at the agent.
- With the key, `triage_run` reads `runs/run-500/report.json` from the fixtures, asks the triager to classify the failure, and records the PR comment it would post as an entry in `.writes.json` (`{ "op": "createComment", ... }`). The run-500 failure is an API 500, so the verdict is `app_bug` and the comment offers no fix hint. The `rm` matters: the fixture folder is tracked, and the evals copy it whole, so a leftover `.writes.json` would count as earlier writes in the triage eval.

## The six tools

| Tool | What it does | Who may start it |
|---|---|---|
| `select_tests` | Maps changed files to catalog specs: `subset`, `all` or `none`, with a `fallback:` reason whenever it runs everything | A commenter with write permission, the CI principal, local dev |
| `triage_run` | Downloads a run's report, classifies each failure, posts one idempotent PR comment | A commenter with write permission, the CI turn, local dev |
| `propose_fix` | Opens a draft PR with a test fix the fixer subagent proved by rerunning the spec | A commenter with write permission, after `@qa-lead fix <n>` |
| `guard_sweep` | Sweeps production errors into issues (mode `sweep`) or builds the daily brief (mode `brief`) | The schedule only |
| `integrity_check` | Runs the declarative data-integrity rules in `guard/rules/*.json` and opens an issue per violation | The schedule only |
| `guard_command` | `status`, `chronic`, `mute`, `investigate` from Slack or a GitHub comment | Per verb: Slack member (read), Slack admin (state change), GitHub writer |

Every tool authorizes its caller in its first step (`agent/lib/authorize.ts`). Hiding a tool from the model is never the control.

## The guard

The guard turns production errors into a short, trustworthy list of GitHub issues. GitHub is its source of truth, so it works without a dashboard.

- **Sweep, hourly.** Reads events from the error source, fingerprints them (normalized message plus the top app stack frame), classifies each cluster as `user_facing`, `internal` or `noise` with deterministic rules first, and opens one issue per new user-facing cluster. Severity is computed from counts and growth, never by the model.
- **Dedupe, cooldown, mutes.** Issues carry the label `qa-guard` and a `<!-- qa-agent:fp=... -->` marker. A fingerprint is not re-alerted inside the cooldown, and a human mute holds until its expiry. Markers and mutes count only when the author is the GitHub App's bot.
- **Chronic detection.** A route whose failures over requests exceed a rate, or a fingerprint that shows up in at least half of the window's sweeps, is labeled `chronic` and stops alerting as new.
- **Investigator.** A new `critical` cluster gets a hypothesis posted in its issue, within an hourly budget. Every evidence quote must be a substring of the inputs, or it is dropped.
- **Integrity probes.** Declarative rules over an HTTP JSON endpoint. The demo app exposes `GET /api/health/integrity`, and `DEMO_FAULT=integrity-orphan-orders` makes one rule fail.
- **Brief, daily.** One `Guard brief` issue (and a Slack message when Slack is set) with open, chronic and internal findings and the 7-day trend.

## Guard rails in code

These are enforced in TypeScript and tested, not left to a prompt.

- Test selection falls back to running everything when the selector is unsure, leaves a file unmapped, names an unknown spec or sees a stale catalog.
- A test that passed on retry is `flaky`, and a refused connection is `environment`, regardless of what the model says. A triage verdict needs an evidence quote found in the failure output, or it becomes `unknown`.
- A fix is proposed only for a `test_bug` above a confidence threshold, never for an `app_bug`. The fixer writes only under the app's `tests/` folder, gets three spec runs, and holds no credential: its clone token is added at the sandbox network boundary and is read only.
- `propose_fix` opens a PR only for a passing run whose HMAC proof matches the diff and the head commit (`FIXER_PROOF_SECRET`). The proof binds a run to a diff only against the fixer model, not against the checked-out code, so CI on the PR's head branch is the real gate.
- Every string that came from a test report, an error event, a probe or a model passes through `neutralise()` before it enters an issue, a comment or a Slack message, so it cannot forge a marker or ping a team.
- Every tool returns `{ ok: false, error }` on an expected failure instead of throwing, and no step returns or logs a provider token.
- The eve channel accepts CI only with a GitHub Actions OIDC token pinned to this repository, workflow and audience, and `allowToolStubs` is granted only to the local-dev identity.

## Evals

`npm run eval` runs every file below in process against the fixture port, with stubs only for model-called tools and the fixer's sandbox tools. It makes live model calls through AI Gateway, so it needs `AI_GATEWAY_API_KEY` and costs AI Gateway spend. It is a pre-production step. The in-process Evals workflow runs it in CI only when the `AI_GATEWAY_API_KEY` repository secret exists.

eve evals cannot set a per-case identity: a message session runs as local dev, and a schedule eval runs as the schedule's own identity. Who may run which tool is proven by unit tests, not by evals: `test/authorize.test.ts`, `test/guard-command-tool.test.ts` and `test/propose-fix-tool.test.ts`.

| File | What it checks |
|---|---|
| `evals/smoke.eval.ts` | The agent answers a plain greeting without calling a tool |
| `evals/routing.eval.ts` | Each message maps to the right workflow tool and input, with the other tools unused (all stubbed) |
| `evals/selection.eval.ts` | A covered file maps to its spec with no selector call, a low-confidence proposal gives `all`, a docs-only change gives `none` |
| `evals/triage.eval.ts` | Each failure kind is classified (`app_bug` with no fix hint, `test_bug`, `flaky`, `environment`), the list is truncated at the cap, and a rerun edits the same comment |
| `evals/fixer.eval.ts` | `propose_fix` refuses the local-dev caller on every fixture: `not allowed`, no PR, no fixer run |
| `evals/guard.eval.ts` | A sweep opens, comments on, skips, mutes, caps investigations and flags chronic clusters from the fixture error source |
| `evals/integrity.eval.ts` | A violated rule opens one issue, a passing rule writes nothing, and the cooldown holds |
| `evals/brief.eval.ts` | Two briefs record one created issue then one update, and a Slack channel adds one notification |
| `evals/guard-command.eval.ts` | `guard_command` is reached from text, each result agrees with the recorded writes, and a refused call writes nothing |

## Get started

- [Quickstart](docs/01-quickstart.md): clone, `npm ci`, run the demo app and its suite, trigger a fault, run the evals.
- [Connect setup](docs/02-connect-setup.md): every connector and the CI side.
- [Deploy](docs/03-deploy.md), [adapt it to your app](docs/04-adapt-to-your-app.md), [evals](docs/05-evals.md), [design notes](docs/06-design.md).

`.env.example` lists every variable the agent and the guard read, with its default.

```bash
npm ci
npm test
npm run build
```

## License

[MIT](LICENSE)
