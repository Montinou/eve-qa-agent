# 03 Deploy

This page deploys the agent to Vercel, sets its variables, explains the schedules and ends with the live check you run on a sandbox copy. Do [Connect setup](02-connect-setup.md) first.

## How the pieces fit

```
 GitHub (Connect-managed App) ──► /eve/v1/github ─┐
 Slack (Connect, optional) ─────► /eve/v1/slack ──┤
 CI step (GitHub Actions OIDC) ─► /eve/v1/*  ─────┤        channels
                                                  ▼
 Vercel Schedules ── hourly ──► guard-sweep ─►  qa-lead (root agent, AI Gateway)
                  └─ daily  ──► guard-brief ─►     │ six workflow tools
                                                  │ select_tests  triage_run  propose_fix
                                                  │ guard_sweep   integrity_check  guard_command
                                                  ▼
        ┌──────────────┬──────────────┬─────────────────┬──────────────┬──────────────┐
  test-selector  failure-triager   test-fixer       prod-watcher    investigator     subagents
        │              │          (own sandbox)          │              │
        ▼              ▼              ▼                  ▼              ▼
   GitHub port (Connect token)     GitHub port     error source     integrity probes     ports
   issues, comments, draft PRs     (read-only      (Connect token)  (Connect token or
   and the guard's state           checkout token                    none)
                                   at the sandbox
                                   boundary)
```

<!-- dashboard-diagram: a later task replaces this diagram with the unified one -->

Read it from the left. Three channels and two schedules start a session on the root agent, `qa-lead`. It calls one of six workflow tools; the tools call the five subagents and talk to GitHub, Slack, the error source and the probes only through ports whose tokens come from Vercel Connect. GitHub is the guard's source of truth: every guard issue carries the label `qa-guard`, and the state lives in a bot-authored issue.

## 1. Deploy

From the linked project directory:

```bash
npx eve deploy --non-interactive --yes
```

`npm run deploy` runs the same `eve deploy`. It links the project first if needed and deploys to production. Use a hosted build (this command, `vercel deploy --prod` without `--prebuilt`, or a Git-connected deployment); a prebuilt deployment does not upload eve's agent summary and the project overview shows zero tools and channels.

Give the production deployment a stable domain before you wire CI, because the same URL is used on both sides (step 3). Add it in the Vercel dashboard or with `vercel domains`, and use it as `QA_AGENT_URL` below.

## 2. Environment variables

Set them on the Vercel project. `.env.example` lists every variable the agent and the guard read, each with its default; only the first group is required.

| Group | Variables | Notes |
|---|---|---|
| Required | `QA_AGENT_REPO` (`owner/repo`), `QA_AGENT_URL` | `QA_AGENT_URL` is the audience the CI token must carry, unless you set `QA_AGENT_CI_AUDIENCE` |
| Connectors | `QA_AGENT_GITHUB_CONNECTOR`, `QA_AGENT_SLACK_CONNECTOR` | Defaults `github/qa-agent` and `slack/qa-agent`. Set only if you chose other UIDs |
| CI pins | `QA_AGENT_CI_AUDIENCE`, `QA_AGENT_CI_REPOSITORY`, `QA_AGENT_CI_WORKFLOW` | Default to `QA_AGENT_URL`, `QA_AGENT_REPO` and `Playwright` |
| Fixer | `FIXER_PROOF_SECRET` | The only secret. Empty disables the fix flow |
| Error source | `ERROR_SOURCE`, `ERROR_SOURCE_URL`, `ERROR_SOURCE_CONNECTOR`, `ERROR_SOURCE_SCOPES`, `ERROR_SOURCE_AUDIENCE` | Leave unset for integrity checks only |
| Integrity | `GUARD_INTEGRITY_BASE_URL`, `GUARD_INTEGRITY_CONNECTOR` | Empty base URL disables integrity checks |
| Guard tuning | `GUARD_USER_ROUTES`, `GUARD_MIN_SEVERITY`, `GUARD_CRITICAL_COUNT`, `GUARD_GROWTH_FACTOR`, `GUARD_COOLDOWN_MINUTES`, `GUARD_CHRONIC_*`, `GUARD_STATE_MAX_CHARS`, `GUARD_MAX_MUTE_HOURS`, `GUARD_MAX_INVESTIGATIONS` | All have defaults |
| Slack | `GUARD_SLACK_CHANNEL`, `GUARD_SLACK_TEAM_ID`, `GUARD_SLACK_ADMINS` | See [Connect setup](02-connect-setup.md) |
| Models | `MODEL_LEAD`, `MODEL_SELECTOR`, `MODEL_TRIAGER`, `MODEL_FIXER`, `MODEL_WATCHER`, `MODEL_INVESTIGATOR` | AI Gateway ids; the defaults are Sonnet 5.5, and Haiku 5.5 for the selector |

Add a plain variable:

```bash
vercel env add QA_AGENT_REPO --environment production --value "<owner>/<repo>" --yes
vercel env add QA_AGENT_URL --environment production --value "https://<your-agent-domain>" --yes
```

Generate and store the proof key without ever writing it to a file or your shell history. The value comes from stdin and is stored as a secret:

```bash
openssl rand -hex 32 | vercel env add FIXER_PROOF_SECRET --environment production --sensitive --yes
```

There is no GitHub key, webhook secret, provider token or Vercel token to set: GitHub and Slack are Connect connectors, the model goes through AI Gateway with the project's own OIDC credential, and CI uses GitHub Actions OIDC. A new variable only takes effect on the next deployment, so redeploy after changing any:

```bash
npx eve deploy --non-interactive --yes
```

### What FIXER_PROOF_SECRET guards, and what it does not

`propose_fix` opens a draft pull request only when the fixer's result carries an HMAC proof (keyed by `FIXER_PROOF_SECRET`) that a spec run passed, bound to the diff and to the head commit. The proof binds a run to a diff only against the fixer model. It does not bind the run to the checked-out code: a symlink under `tests/` or a spec that edits `node_modules` between runs falls outside what the proof hashes. **CI on the pull request's head branch is the real gate.** Review a fix PR like any other, and let its checks decide.

## 3. GitHub repository settings

```bash
gh variable set QA_AGENT_URL --body "https://<your-agent-domain>"
gh variable set QA_AGENT_CI_AUDIENCE --body "https://<your-agent-domain>"
gh secret set LEAK_DENYLIST            # reads the value from stdin or a prompt
gh secret set AI_GATEWAY_API_KEY       # optional, see below
```

| Name | Kind | Used by | If missing |
|---|---|---|---|
| `QA_AGENT_URL`, `QA_AGENT_CI_AUDIENCE` | Variables | `.github/workflows/playwright.yml`, the select step | Uncovered files run every spec (`mode=all`) |
| `LEAK_DENYLIST` | Secret | `.github/workflows/leak-scan.yml` | The denylist step warns and scans nothing; gitleaks still runs |
| `AI_GATEWAY_API_KEY` | Secret | `.github/workflows/evals.yml` | The eval step is skipped: nothing runs and nothing is spent |

The variables and the agent's `QA_AGENT_URL` or `QA_AGENT_CI_AUDIENCE` must hold the same value, or the CI token is rejected. See [the CI side](02-connect-setup.md#the-ci-side).

### The Leak scan workflow

`.github/workflows/leak-scan.yml` runs on every push to `main` and every pull request, over the whole repository: agent, guard, docs, fixtures and tests. It has two steps.

1. **gitleaks**, a pinned release binary verified by SHA-256, scans the full git history with `.gitleaks.toml`. That file extends the default rules and allows only two synthetic test fixtures, and only when both the path and the exact value match, so any real secret added to those files is still reported.
2. **`scripts/leak-scan.mjs`** checks every tracked file's name and text against `LEAK_DENYLIST`. The secret holds comma- or newline-separated terms (client names, internal hostnames, real addresses), so the terms themselves are never committed. A finding is printed as `path:line`, never as the matched text. An empty denylist exits 0 with a warning.

Put your own terms in the secret, not in a file. Run the second step locally before you publish the repository:

```bash
LEAK_DENYLIST="term one,term two" node scripts/leak-scan.mjs
```

## 4. Schedules

The two schedules are files: `agent/schedules/guard-sweep.md` (cron `0 * * * *`, hourly: `guard_sweep` in mode `sweep`, then `integrity_check`) and `agent/schedules/guard-brief.md` (cron `0 13 * * *`, daily at 13:00 UTC: `guard_sweep` in mode `brief`). Only the root agent has schedules, and only the schedule identity may call these tools.

- **`eve dev` never fires them on their cadence.** A local dev server only serves the one-shot dispatch route, `POST /eve/v1/dev/schedules/<name>`, which exists in development and never in a production build.
- **On Vercel** the hosted build turns each schedule into a Vercel Schedule that calls a private function with no public route, so no `CRON_SECRET` is needed. Each run starts within a short jitter window after its minute, plan limits apply (on Hobby a schedule can run at most every 15 minutes), failed invocations are not retried, and Vercel Schedules is in beta. Check the schedules in the project's dashboard after the first deployment.
- **Self-hosted** (`npm start`, which is `eve start`) runs every schedule in its process; run it on one replica only.
- Without `ERROR_SOURCE` the hourly sweep reports `skipped` and the integrity check still runs. Without `GUARD_INTEGRITY_BASE_URL` it has nothing to probe.

<!-- dashboard-setup: a later task adds its Neon Marketplace step here -->

## 5. Live check

This is the rollout acceptance check. Run it on the sandbox copy, with the connectors of [Connect setup](02-connect-setup.md) installed on one throwaway repository. It uses the demo app's two planted faults and proves the pipeline end to end: CI, the GitHub channel, triage and the guard. Every write lands on the sandbox repository.

Use your App's slug where a command says `@<slug>` (the docs elsewhere use `@qa-lead`).

### A. Probe pull request with `DEMO_FAULT=checkout-total`

1. On a throwaway branch, plant the fault for CI by adding one line to the `Run shard` step of `.github/workflows/playwright.yml`:

```yaml
        env:
          SPECS: ${{ needs.select.outputs.mode == 'subset' && needs.select.outputs.specs || inputs.specs }}
          DEMO_FAULT: checkout-total
```

   The demo's Playwright config starts the app with the runner's environment, so the fault reaches it. Open a pull request against the sandbox repository's `main`.
2. **Selection.** The `Select specs` job runs the action. The diff touches only a workflow file, which is outside the app root, so it prints `mode=all` and every spec runs. (A diff limited to `examples/demo-app/src/checkout/**` would give `mode=subset` with the checkout spec; try that on a second pull request if you want to see the subset path.)
3. **Failure.** Expected: one test fails in both shards combined, `tests/checkout.spec.ts` "order total is 45.00 for one Desk Lamp", and the `Playwright` workflow ends red.
4. **Triage.** The failed workflow run starts a triage turn through the `workflow_run` webhook. Expected: exactly one comment on the pull request, carrying the marker `<!-- qa-agent:triage run=<run id> -->`, with a verdict, the evidence quote taken from the failure output and no fix hint when the verdict is `app_bug`. If no comment appears, ask for it by hand: `@<slug> why did run <run id> fail? Triage it on this PR.`
5. **Idempotence.** Re-run the failed workflow. Expected: the same comment is edited, not a second one added.
6. **Authorization.** From an account with no write access to the sandbox repository, comment `@<slug> which tests does examples/demo-app/src/cart/cart.mjs need`. Expected: refused (`not allowed`), and no tool ran.

### B. Fix proposal (the fixer's manual check)

Needs `FIXER_PROOF_SECRET`. On a second throwaway branch rename the `order-total` test id in the demo app's UI source so a spec locator no longer matches, open the pull request and wait for triage to call it a `test_bug`. Then, as a writer, comment `@<slug> fix <n>` using the number in the triage comment's hint. Expected: a draft pull request on a branch named `qa-agent/fix-...`, whose diff touches only files under `examples/demo-app/tests/`. Then read the checks on that draft pull request: they, not the proof, decide whether the fix is good (see the note on `FIXER_PROOF_SECRET`).

### C. Guard run with `DEMO_FAULT=integrity-orphan-orders`

1. Run the demo app somewhere the deployed agent can reach over HTTPS, with the fault on. For example, on a machine of yours behind a tunnel or on any small host:

```bash
DEMO_FAULT=integrity-orphan-orders PORT=4173 npm start -w examples/demo-app
```

   `GET /api/health/integrity` then reports orders without items.
2. On the Vercel project set `GUARD_INTEGRITY_BASE_URL` to that origin (no trailing path), leave `ERROR_SOURCE` unset unless you have one, and redeploy.
3. Run the sweep. The hourly schedule does it at the next hour, plus jitter. To run it now, fire it once from a local dev server that uses the pulled development environment (this uses the real connectors, so it writes to the sandbox repository):

```bash
vercel env pull
npx eve dev --no-ui --port 2000 > eve-dev.log 2>&1 &
until grep -q '^\[DEV\] ready at ' eve-dev.log; do sleep 0.5; done
curl -X POST http://localhost:2000/eve/v1/dev/schedules/guard-sweep
```

4. Expected: one new issue on the sandbox repository with the label `qa-guard` and the marker `<!-- qa-agent:integrity id=orders-without-items -->`. The other two shipped rules pass and write nothing.
5. Fire the sweep again within `GUARD_COOLDOWN_MINUTES` (default 60). Expected: no second issue and no new comment.
6. Fire the brief: `curl -X POST http://localhost:2000/eve/v1/dev/schedules/guard-brief`. Expected: one `Guard brief` issue (marker `<!-- qa-agent:guard-brief -->`), or a Slack message when `GUARD_SLACK_CHANNEL` is set; firing it again updates the same issue.
7. If Slack is set up, say `guard status` in the channel as a workspace member. Expected: a short status. `guard mute` from a user who is not in `GUARD_SLACK_ADMINS` is refused.
8. Stop the dev server (`kill %1`) and the demo app, and remove the planted faults from the sandbox.

### Results

Filled in by the After Merge check. Until then every row stays `pending`.

| Check | Expected | Result | Date |
|---|---|---|---|
| A2 selection prints `mode=all` | one `Select specs` result | pending | pending |
| A3 one failing checkout test | red `Playwright` workflow | pending | pending |
| A4 one triage comment with the run marker | exactly one comment | pending | pending |
| A5 rerun edits the comment | still one comment | pending | pending |
| A6 non-writer refused | `not allowed`, no tool ran | pending | pending |
| B fix draft PR | `qa-agent/fix-` branch, only `tests/` files | pending | pending |
| C4 integrity issue | one issue, label `qa-guard`, integrity marker | pending | pending |
| C5 cooldown | no second issue | pending | pending |
| C6 brief | one `Guard brief` issue, then an update | pending | pending |
| C7 Slack authorization | member reads, non-admin cannot mute | pending | pending |

## Next

- [04 Adapt it to your app](04-adapt-to-your-app.md): replace the demo, write catalog headers, choose an error source, write integrity rules.
- [05 Evals](05-evals.md): the eval files and the live run, which is a pre-production step that needs `AI_GATEWAY_API_KEY` and AI Gateway spend.
- [06 Design](06-design.md): why it is built this way.
