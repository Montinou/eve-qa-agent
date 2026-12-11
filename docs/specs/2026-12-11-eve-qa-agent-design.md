# eve-qa-agent: design

Date: 2026-12-11. Owner: Agustín Montoya (Montinou). Status: approved for autonomous execution by the owner.

## Intent

**Outcome (owner's words):** a proper public project plus a template to reproduce it. One eve agent that does the QA and the production-guard work, with subagents and workflows orchestrating, following eve's official pattern, with proper evals. Nothing from any client: no data, no names, no code. The owner's own project has priority over any client work.

**Who it is for:** hiring managers and engineers who open the GitHub profile (it backs the CV claims on Playwright frameworks and AI agents for QA), and teams who want to run the same pattern on their app.

**Success criteria:**
1. A stranger can clone the repo, run `npm ci && npm test && npm run build`, and run the demo Playwright suite, with no secrets.
2. With an AI Gateway key, `npm run eval` runs every eval locally (in process) and they pass.
3. With a GitHub App and a Vercel project, the documented setup puts the agent on a real repository: it selects tests for a PR, triages a failed Playwright run, proposes a test fix behind an approval, and sweeps production errors into deduplicated issues.
4. The repo is a GitHub template repository, MIT licensed, with docs that show how to point it at another app.
5. A leak scan finds no client names, emails, tokens or data.

**Assumptions (mine):** eve 1.11.x (latest today), scaffolded with `eve init` (npm, `engines.node` 26.x for Vercel; local work runs on Node 24+); npm workspaces; AI Gateway model IDs; the demo target lives inside the repo so the whole story runs from one clone; Slack and Exolar are optional extensions, not required paths. A new repo `Montinou/eve-qa-agent`, built private and made public when the final review passes.

**Prior art reused as lessons, not code:** the owner's `eve-hybrid-agent-template` (public), and two earlier private attempts (`sentinel`, `agent-ops-template`, both on pre-1.0 eve). Lessons kept: never throw out of a tool (return a typed failure), deterministic fallback when the model is unsure, budgets on every model call, synthetic fixtures only, one deploy per team.

## Architecture

One root eve agent, `qa-lead`, deployed on Vercel. It is the only agent with channels and schedules. Four declared subagents do the specialist work. Four workflow tools on the root run the multi-step flows and call the subagents with `ctx.agent(name)` and an `outputSchema`, so every subagent result is typed. Pure logic lives in `agent/lib/` and is unit tested with vitest. Behavior is covered by `eve eval` files with tool stubs.

```
GitHub (App webhooks)  ──► channels/github.ts ──┐
CI step (HTTP, bearer) ──► channels/eve.ts ─────┤
Hourly cron            ──► schedules/prod-sweep ┤
                                                ▼
                                   qa-lead (root, Sonnet)
                     tools: select_tests · triage_run · propose_fix · prod_sweep (workflow)
                                                │ ctx.agent(..., { outputSchema })
             ┌───────────────┬──────────────────┼───────────────────┐
       test-selector   failure-triager      test-fixer          prod-watcher
        (Haiku)          (Sonnet)        (Sonnet, sandbox)        (Sonnet)
```

- **Selection in CI is deterministic first.** `scripts/select-tests.mjs` (wrapped as the composite action `action/select-tests/`) reads the changed files (`git diff --name-only base...head`) and the catalog, and runs `lib/selection.ts` directly, with no model: files matched by `covers` globs give the union of their specs; files that all match `ignore` give `none`. Only when some changed file is uncovered does it call the agent: it sends a fixed prompt ("Call select_tests for these uncovered files…") through `eve/client` with a client `outputSchema` equal to `Selection`. Anything that is not a schema-valid result, any error, timeout or missing `QA_AGENT_URL`/`QA_AGENT_TOKEN` gives `mode=all`. The action runs `npm ci` in the repo, so `eve/client` resolves from the repo's own dependencies.
- **select_tests** (`execute` workflow tool): input `{ files: string[], ref?: string }`. The catalog is read through the GitHub port from `QA_AGENT_CATALOG_PATH` (default `examples/demo-app/tests/catalog.json`) at `ref`, and `QA_AGENT_APP_ROOT` (default `examples/demo-app`) says which folder the catalog's globs are relative to. The repository is the single one in `QA_AGENT_REPO` (`owner/repo`); no tool takes a repo argument. Asks `test-selector` to map uncovered files to catalog specs, applies the guard rails, returns `Selection = { mode: "subset" | "all" | "none", specs, reasons, confidence }`. Also callable from a PR comment (`@qa-lead which tests does this PR need?`).
- **triage_run** (`execute` workflow tool): input `{ runId, pr }`. Downloads the report artifact (step), parses failures (lib), sends them to `failure-triager`, and writes one PR comment with a table of failures and classifications (step; idempotent marker, so a rerun edits it). The triager gives each failure a `confidence` (0 to 1). For each `test_bug` at or above `TRIAGE_FIX_MIN_CONFIDENCE` (default 0.7) the comment says: reply `@qa-lead fix <n>` to get a proposed fix; an `app_bug` never gets the hint, because editing a test would hide a real defect. The comment also carries a `qa-agent:triage-data` marker with each failure's verdict and confidence, which `propose_fix` reads back. The CI turn posts no second comment: the GitHub channel's per-event delivery override (`events`, see `channels/github/reference.mdx`) suppresses the turn reply for CI turns; if 1.11 cannot suppress it, the root's instructions make the CI-turn reply a single line linking the triage comment, and the spec accepts that second line.
- **propose_fix** (`execute` workflow tool): input `{ runId, n, pr }`. Started only by a human comment `@qa-lead fix <n>`, which is the approval: no `ctx.ask`, so no run waits open on an answer. A step checks that the commenter has write permission on the repo; the login is the `subject` of the turn's identity and is trusted only when its `authenticator` is `github-webhook` (`defaultGitHubAuth`'s `principalId` is `github:<numeric id>`, not a login), and any other caller gets `not allowed` before any permission lookup; otherwise it returns `{ ok: false, error: "not allowed" }`. A pull request whose head is a fork is refused (`fork PRs not supported`, raised by the port's `getPullRequest`). Failure `n` must be a `test_bug` at or above `TRIAGE_FIX_MIN_CONFIDENCE` according to the triage comment's data marker, otherwise the tool refuses before any model call. It calls `test-fixer` with the repo, head SHA, failure and spec path. A pass is never taken from model text: `run_spec` returns a proof (spec, exit code, hash of the sandbox diff after the run, and an HMAC keyed by `FIXER_PROOF_SECRET`), the fixer copies it into its output, and a step re-verifies it against the returned patch (a workflow tool cannot read a subagent's session state, so the check travels with the result). The same gate checks that the proof is for the spec of failure `n` and that the patch touches only files under `<app root>/tests/`, so a fix can never edit workflows, application source or package files. With a verified proof for exit code 0, a step opens a draft PR `qa-agent/fix-<run>-<n>` against the PR's head branch. It never pushes to an existing branch and never merges.
- **prod_sweep** (`execute` workflow tool): when `ERROR_SOURCE` is unset it returns `{ ok: true, skipped: "no source configured" }`. Otherwise it reads recent error events from the configured error source (lib adapter, in a step), sends them to `prod-watcher` for clustering and severity, fingerprints each cluster (lib, deterministic), skips clusters that already have an open issue with that fingerprint, opens a GitHub issue for each new cluster at or above the severity threshold, and comments on existing issues when a cluster's count grows by the configured factor. Returns `{ opened, commented, skipped }`. The hourly schedule is markdown-form (`schedules/prod-sweep.md`): its prompt tells the root to call `prod_sweep` and nothing else. A schedule cannot call a tool directly, so a model sits in that loop; the lead model is cheap and the prompt is one line.
- **GitHub channel**: `@qa-lead` comments start a turn with `defaultGitHubAuth(ctx)`; `onWorkflowRun` starts a CI turn when a workflow named in config (default `Playwright`) completes with `failure` and `pullRequests` is not empty (else it returns `null`); the turn's prompt tells the root to call `triage_run`. Self-managed App credentials by default (env), Connect documented as the alternative.
- **eve channel**: a custom `AuthFn` that compares `Authorization: Bearer` with `QA_AGENT_TOKEN` in constant time (eve has no built-in shared-secret helper), plus `localDev()` for local work. `allowToolStubs: true` only on the `localDev()` identity, so evals with stubs run in process (`eve eval` without `--url`) and production callers can never stub.
- **Ports, so evals never touch real services.** Every external read or write outside the model (GitHub REST, artifact download, error source) goes through `lib/ports.ts`: `getPorts()` returns `{ github: GitHubPort, errors: ErrorSource | null }` (`null` when `ERROR_SOURCE` is unset and no fixture is given). With `QA_AGENT_FIXTURES=<dir>` set (evals set it in `evals.config.ts` `setup`), it returns an in-memory fake backed by JSON fixtures in that dir that records writes to `<dir>/.writes.json`; otherwise the real implementations. Workflow tools return what they did (`opened`, `commented`, `prUrl`), so evals assert on tool results and, when needed, the recorded writes. Tool stubs are used only for tools the model calls (`select_tests`, `triage_run`, `propose_fix`, `prod_sweep` in routing evals) and for the fixer's `run_spec`.
- **Steps.** Every port call, `process.env` read and clock read in a workflow tool runs inside a `"use step"` function; workflow bodies only orchestrate (`ctx.agent`, branching).

### Guard rails in code, not in prompts

- `lib/selection.ts`: `mode: "all"` when the selector's confidence is below `SELECTION_MIN_CONFIDENCE` (default 0.7), when an uncovered file is left unmapped by the selector, when the catalog is stale (its hash of spec files does not match), or when the selector names a spec that is not in the catalog. Paths are repo-relative: files under `QA_AGENT_APP_ROOT` are matched by their app-relative path against `covers` and the catalog's `ignore` globs; files outside it are uncovered unless they match the repo-level ignores `docs/**` and `**/*.md`. `mode: "none"` only when every changed file is ignored (docs, markdown). Every `all` result carries a `fallback:` reason naming its cause.
- `lib/triage.ts`: classifications are an enum (`app_bug`, `test_bug`, `flaky`, `environment`, `unknown`). A test that passed on retry is `flaky` regardless of the model. Network-refused and DNS errors are `environment` regardless of the model. The model decides the rest, with an evidence quote that must be a substring of the failure output, else the result becomes `unknown`.
- `lib/fingerprint.ts`: fingerprint = sha256 of normalized message (numbers, ids, hex and quoted values stripped) + top in-app stack frame. The issue body carries `<!-- qa-agent:fp=<hash> -->`, and dedupe searches open issues for that marker.
- Every tool returns `{ ok: false, error }` instead of throwing on expected failures (API 4xx/5xx, missing artifact, empty report).

## Units

### U1 — Agent skeleton
**Purpose:** the eve project, root agent and channels every other unit plugs into.
**Interface:** `agent/agent.ts` (root `defineAgent`, model from `lib/models.ts`, `defaultTools: false` so the root has no built-in shell, file or fetch tools: tool output is untrusted text and must not reach a shell; a unit test pins it), `agent/instructions.md`, `agent/channels/eve.ts` (bearer + localDev, stubs only for localDev), `agent/lib/models.ts` (`MODELS = { lead, selector, triager, fixer, watcher }`, env-overridable), `agent/lib/config.ts` (typed env reader with defaults: thresholds, workflow name, error source), `agent/lib/github.ts` (`githubRequest({ owner, repo }, { method, path, body })`, wrapping eve's `callGitHubApi` with the channel's credentials, or `GITHUB_TOKEN` when no App is configured; only called from steps), `agent/lib/ports.ts` (`getPorts()`, real and fixture implementations), `agent/lib/auth.ts` (the bearer `AuthFn`), `evals/evals.config.ts`, npm scripts `typecheck`, `test` (vitest), `build`, `eval`, `dev`.
**Depends on:** none.
**Acceptance:** `npm run typecheck && npm test && npm run build` pass on a clean clone; the build prints no deprecation notice; `evals/smoke.eval.ts` (agent answers and calls no tool for a greeting) passes locally.

### U2 — Demo app
**Purpose:** a small, deterministic web app the suite and the agent can be shown against.
**Interface:** `examples/demo-app/` workspace package, Node 24 built-in `http` only, `npm start -w examples/demo-app` on `PORT` (default 4173). Pages: sign in, product list with search, product detail, cart, checkout with a total; JSON API `/api/products`, `/api/cart`, `/api/checkout`, `/api/reset`. In-memory store, seeded on start. `DEMO_FAULT` env plants one known defect (`checkout-total`, `search-empty`, `slow-cart`) to demo triage.
**Depends on:** U1 (workspace and root scripts).
**Acceptance:** starts in under 2 s; `/api/reset` restores the seed; each `DEMO_FAULT` value changes exactly the behavior it names.

### U3 — Playwright suite and catalog
**Purpose:** the suite that shows Playwright craft and gives the selector its catalog.
**Interface:** `examples/demo-app/tests/` with page objects (`pages/`), fixtures (`fixtures.ts`: signed-in page, API client, data factory), specs grouped by area (`auth`, `catalog`, `cart`, `checkout`), tags (`@smoke`, `@critical`), `playwright.config.ts` (webServer starts the app, JSON + HTML reporters, retries 1 on CI, sharding by `--shard`). `tests/catalog.json` = `{ version, specsHash, ignore: string[], entries: [{ spec, area, tags, covers: string[] }] }`, generated by `scripts/build-catalog.mjs` from a header comment in each spec (`// @covers src/checkout/**`). A vitest test fails when the committed catalog does not match the generated one.
**Depends on:** U2.
**Acceptance:** suite green with no fault; with `DEMO_FAULT=checkout-total` only checkout specs fail; catalog check fails after an edit to a spec header until the catalog is rebuilt; CI runs it in 2 shards and uploads the JSON report as an artifact named `playwright-report-json`.

### U4 — Test selection
**Purpose:** pick the specs a PR needs, never fewer than it needs.
**Interface:** `agent/subagents/test-selector/` (`agent.ts`: Haiku, `tool: false`; `instructions.md`), `agent/lib/selection.ts` (`applyGuardRails(catalog, files, proposal): Selection`, `matchFiles(catalog, files, appRoot)`), `agent/tools/select_tests.ts` (workflow, `execute`), `scripts/select-tests.mjs` (deterministic match first; eve client only for uncovered files; prints `mode=` and `specs=` to `$GITHUB_OUTPUT`; `mode=all` on any failure, including `eve/client` failing to import, which is loaded dynamically inside the guarded block), `action/select-tests/action.yml` (runs `npm ci --omit=dev` in the action's own package root, `${{ github.action_path }}/../..`, so `eve/client` resolves from the script's own package and nothing is installed into the consumer workspace). The demo's `.github/workflows/playwright.yml` runs the action on pull requests and consumes `mode` and `specs`: `none` skips the suite, `subset` runs only those specs, `all` runs everything; pushes to `main` always run everything.
**Depends on:** U1, U3 (catalog format).
**Acceptance:** unit tests cover every guard rail branch and the script's deterministic path (checkout-only diff selects only checkout specs and makes no network call; docs-only diff gives `none`; stale catalog gives `all`); evals: an uncovered file that clearly belongs to checkout (`src/payments/tax.ts`) maps to checkout specs, an unrelated uncovered file gives `all`, a selector naming an unknown spec gives `all`; the script prints `mode=all` when the agent URL is unreachable.

### U5 — Failure triage
**Purpose:** turn a red Playwright run into a classified, evidenced PR comment.
**Interface:** `agent/subagents/failure-triager/` (Sonnet, `tool: false`), `agent/lib/report.ts` (`parsePlaywrightJson(json): Failure[]` with `{ spec, title, error, retries, passedOnRetry, attachments }`), `agent/lib/triage.ts` (`applyTriageRules(failures, modelResult): Triage[]`), `agent/lib/comment.ts` (`renderTriageComment(runId, triage, opts): string`, `parseTriageData`, idempotent marker `<!-- qa-agent:triage run=<id> -->` so a rerun edits instead of adding), `agent/tools/triage_run.ts` (workflow, `execute`), GitHub channel `onWorkflowRun` hook and CI-turn delivery override in `agent/channels/github.ts`.
**Depends on:** U1.
**Acceptance:** unit tests on real-shape Playwright JSON fixtures (synthetic content); evals (fixture ports): 500-from-API assertion gives `app_bug`, locator-not-found after a renamed test id gives `test_bug`, passed-on-retry gives `flaky`, ECONNREFUSED gives `environment`, evidence not found in output gives `unknown`; rerun of the same run edits the existing comment (recorded writes show one create then one update).

### U6 — Test fixer
**Purpose:** propose a fix for a `test_bug`, proven by rerunning the spec, behind a human approval.
**Interface:** `agent/subagents/test-fixer/` (Sonnet, `tool: false` so the lead model can never reach it and only `propose_fix` calls it through `ctx.agent`, `defaultTools: false`; own `sandbox/`; a unit test pins both). eve's automatic checkout only exists for the GitHub channel turn's own sandbox, so the fixer has its own tools: `prepare_checkout({ repoUrl, sha })` (clones into `/work/repo` in its sandbox with `git clone` + `git checkout <sha>`, runs `npm ci` and `npx playwright install --with-deps chromium`; public repos need no token; for private repos it uses `FIXER_GIT_TOKEN`, a fine-grained read-only token passed as a sandbox env var, and the docs say so; local dev uses eve's local sandbox), `read_file`, `write_file` and `run_spec` (all reject paths outside `/work/repo`), `diff` (returns `git diff`). `run_spec` enforces at most 3 runs per session with a counter in `defineState`, not in the prompt. Output schema `{ ok, patch (unified diff), summary, proof }`, where `proof` is the signed `run_spec` result described under `propose_fix`. `propose_fix` opens the draft PR from the patch with the GitHub port, never from the sandbox.
**Depends on:** U5.
**Acceptance:** evals (fixture ports, stubbed `test-fixer/prepare_checkout` and `test-fixer/run_spec`): a commenter without write permission gets `not allowed` and no PR; a failure triaged `app_bug` is refused; a spec that still fails (proof for a non-zero exit code) opens no PR; a verified passing proof records one draft PR on a `qa-agent/fix-` branch. Unit tests: path guard rejects `../` and absolute paths outside `/work/repo`; the fourth `run_spec` call is refused. A manual live check on the demo repo is documented in `docs/03-deploy.md` with its result.

### U7 — Production watch
**Purpose:** the guard: sweep production errors into deduplicated, severity-ranked issues.
**Interface:** `agent/lib/error-source.ts` (`ErrorSource { fetchSince(iso): Promise<ErrorEvent[]> }`, `ErrorEvent { id, at, message, stack?, route?, count?, release? }`; implementations `fixtureSource(path)` and `httpJsonSource(url, token?)`; selected by `ERROR_SOURCE`), `agent/lib/fingerprint.ts`, `agent/subagents/prod-watcher/` (Sonnet, `tool: false`; output `{ clusters: [{ memberIds, title, severity: "critical"|"high"|"low", hypothesis }] }`), `agent/tools/prod_sweep.ts` (workflow, `execute`), `agent/schedules/prod-sweep.md` (hourly, markdown form), `fixtures/errors/*.json` (synthetic).
**Depends on:** U1.
**Acceptance:** unit tests: fingerprint stable across numbers, ids and quoted values, different for different messages and for a different top app frame; dedupe finds the marker; with `ERROR_SOURCE` unset `sweepDisabledReason` reports `no source configured` and the tool returns `skipped`; evals with fixture ports (errors and open issues as fixtures): new critical cluster opens one issue, a known fingerprint opens none and comments when the count grew past the factor, low severity opens none.

### U8 — Template, docs and CI
**Purpose:** make it reproducible and readable in five minutes.
**Interface:** `README.md` (what it does, diagram, 60-second demo, evals table), `docs/01-quickstart.md`, `docs/02-github-app.md`, `docs/03-deploy.md`, `docs/04-adapt-to-your-app.md` (replace the demo, write catalog headers, pick an error source), `docs/05-evals.md`, `docs/06-design.md` (this spec, trimmed), `AGENTS.md`, `.env.example`, `LICENSE` (MIT), `.github/workflows/ci.yml` (typecheck, unit, build; includes the committed-catalog check as a unit test), `.github/workflows/playwright.yml` (the demo suite in 2 shards with the selection action and the merged JSON report artifact), `.github/workflows/evals.yml` (manual and on PR, in process only, since stubs are granted to `localDev()` alone; runs only when the `AI_GATEWAY_API_KEY` secret exists), `.github/workflows/leak-scan.yml` (gitleaks plus `scripts/leak-scan.mjs` with a denylist read from a secret, not committed), repository marked as a template.
**Depends on:** U1–U7.
**Acceptance:** every command in the README runs as written on a clean clone; CI green on `main`; leak scan clean; template flag set.

## Delivery Slices

### S1 — Skeleton
**Delivers:** U1 on `main` with CI (typecheck, unit, build) green.
**Units:** U1, the CI part of U8.
**Depends on:** none.
**Stands alone because:** an agent that answers and has no tools is a complete, deployable eve app.
**Acceptance:** U1 acceptance; CI green.

### S2 — Demo app and suite
**Delivers:** the demo app, the Playwright suite, the catalog and its check, and the Playwright CI job.
**Units:** U2, U3.
**Depends on:** S1.
**Stands alone because:** the suite runs and is useful without the agent.
**Acceptance:** U2 and U3 acceptance.

### S3 — Test selection
**Delivers:** `select_tests`, the selector subagent, the action, its evals; the demo CI uses the action with `mode=all` fallback (wired in `playwright.yml`, pinned by a test).
**Units:** U4.
**Depends on:** S2.
**Stands alone because:** the fallback runs the whole suite whenever the agent is absent.
**Acceptance:** U4 acceptance.

### S4 — Failure triage
**Delivers:** `triage_run`, the triager subagent, the CI hook, comment rendering, evals.
**Units:** U5.
**Depends on:** S1.
**Stands alone because:** triage only reads and comments.
**Acceptance:** U5 acceptance.

### S5 — Production watch
**Delivers:** the error source adapters, `prod_sweep`, the watcher subagent, the hourly schedule, evals.
**Units:** U7.
**Depends on:** S1.
**Stands alone because:** with `ERROR_SOURCE` unset `prod_sweep` returns `skipped` and opens nothing.
**Acceptance:** U7 acceptance.

### S6 — Test fixer
**Delivers:** the fixer subagent and its sandbox tools, `propose_fix`, and the `@qa-lead fix <n>` hint in the triage comment.
**Units:** U6.
**Depends on:** S4.
**Stands alone because:** nothing is written until a person with write access asks for a fix; triage works as before.
**Acceptance:** U6 acceptance.

### S7 — Template and docs
**Delivers:** README, docs, evals workflow, leak scan, template flag.
**Units:** U8.
**Depends on:** S3, S5, S6.
**Stands alone because:** documentation and CI only.
**Acceptance:** U8 acceptance.

S3, S4 and S5 have no dependency between them and are built at the same time (S3 after S2). S2 and S4 and S5 can also run in parallel once S1 is on `main`. They touch disjoint directories; the shared files (`agent/lib/config.ts`, `README.md`) get additive edits only, and each slice's branch is rebased on `main` before merge.

## Rollout

1. The private repository `Montinou/eve-qa-agent` already exists with `origin` set; push slices as PRs, merge each when CI is green.
2. Live check on a sandbox copy: Vercel project on the personal team, self-managed GitHub App installed only on `eve-qa-agent`, a probe PR with `DEMO_FAULT=checkout-total`; record the result in `docs/03-deploy.md`.
3. Leak scan, final review, then switch the repo to public and mark it a template.

## Out of scope

Slack notifications (documented as an extension), the Exolar dashboard (separate spec: docs/specs/2026-12-11-exolar-dashboard-design.md), multi-tenant deploys, any change to client repositories, a hosted demo with real users.

## Testing

- Unit (vitest): all of `agent/lib/`, the action script's fallback, the catalog check.
- Evals (`eve eval`, in process): smoke, selection (3 cases), triage (6 cases), fixer (4 cases), sweep (3 cases), root routing (comment "why did run X fail" calls `triage_run`; "fix 2" calls `propose_fix`; "which tests does this need" calls `select_tests`; routing evals stub the workflow tools). External services through fixture ports; `--strict` in CI when the key exists.
- Playwright: the demo suite itself, in CI.
