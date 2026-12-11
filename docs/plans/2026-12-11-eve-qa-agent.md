# eve QA Agent Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use methodology:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build a reusable eve QA agent (one root `qa-lead`, four subagents, four workflow tools) with a demo app, a Playwright suite, deterministic guard rails in code, evals, docs and CI, ready to publish as a template.

**Architecture:** A single root eve agent owns the channels and the schedule. Four workflow tools (`select_tests`, `triage_run`, `propose_fix`, `prod_sweep`) run all I/O inside `"use step"` functions and call four `tool: false` subagents through `ctx.agent(name).send(...)` with an `outputSchema`. Every decision that must not depend on a model (selection fallback, triage verdict rules, evidence check, fingerprints, path guards, permissions) is plain TypeScript in `agent/lib/`, unit-tested with vitest. Behavior is covered by `eve eval` files that run against a fixture port.

**Tech Stack:** eve 1.11.0, TypeScript, Node 24+ (scaffold pins 26.x), npm workspaces, vitest, zod, Playwright (demo suite only), `fflate` and `diff` (GitHub adapter).

**Spec:** `docs/specs/2026-12-11-eve-qa-agent-design.md`

**Branch prefix:** qa-agent

**Sensitive paths:** `agent/lib/auth.ts`, `agent/lib/github*.ts`, `agent/lib/fixer-*.ts`, `agent/subagents/test-fixer/tools/**`, `agent/subagents/test-fixer/sandbox/**`, `scripts/leak-scan.mjs`, `action/**`

**Landing test:** `npx vitest run {files}`

## Global Constraints

- License MIT. No client names, emails, tokens or data anywhere in the repo, fixtures included (all fixtures are synthetic). No em dashes in any doc or README.
- Models (AI Gateway ids), overridable by env in `agent/lib/models.ts`: lead `anthropic/claude-sonnet-5.5` (`MODEL_LEAD`), selector `anthropic/claude-haiku-5.5` (`MODEL_SELECTOR`), triager `anthropic/claude-sonnet-5.5` (`MODEL_TRIAGER`), fixer `anthropic/claude-sonnet-5.5` (`MODEL_FIXER`), watcher `anthropic/claude-sonnet-5.5` (`MODEL_WATCHER`).
- Every tool returns `{ ok: false, error }` on an expected failure instead of throwing. All I/O (network, `process.env`, clocks, files) in workflow tools lives in top-level `"use step"` functions; workflow bodies stay deterministic. No `ctx.ask` anywhere.
- Subagents are declared with `tool: false`, live under `agent/subagents/<name>/`, and have no channels or schedules. Only the root agent has channels and schedules. No tool file may share a name with a subagent.
- The agent never merges and never pushes to an existing branch. The only write to a repo is a draft PR on a new `qa-agent/fix-<run>-<n>` branch, made by the GitHub port, never from a sandbox.
- Evals use the fixture port (`QA_AGENT_FIXTURES=<dir>`) and stubs only for model-called tools and the fixer's sandbox tools. `allowToolStubs: true` is set only on the `localDev()` identity, never from the request. Eval-writing tasks verify with `npx eve eval --list` and `npx tsc` only; the one live `npm run eval` is the last task of the plan.
- Unit tests live in `test/*.test.ts` (vitest, relative imports). Playwright specs live in `examples/demo-app/tests/`. A phase check runs named files only.
- Every file in `agent/lib/` must export something (eve build rejects non-modules there). Files that `scripts/*.mjs` import from `agent/lib/` use erasable TypeScript only (Node type stripping): Node built-in imports such as `node:path` are allowed, relative `.ts` value imports are banned (type-only imports are erased and fine).
- Fixture port layout (`<dir>` is `QA_AGENT_FIXTURES`): `runs/<id>/report.json`, `prs/<n>.json` (`{headRef, headSha, comments:[{id, body}]}`), `files/<path>`, `permissions.json` (`{default, <login>}`), `issues.json`, `errors/events.json`. Writes append to `<dir>/.writes.json` as `{ op, ...args }`.
- Demo app contract (shared by the app and the suite): routes `/signin`, `/products`, `/products/:id`, `/cart`, `/checkout`; API `GET /api/products?q=`, `GET|POST /api/cart`, `POST /api/checkout`, `POST /api/reset`; test ids `email`, `password`, `signin-submit`, `search-input`, `product-card`, `add-to-cart`, `cart-line`, `cart-total`, `checkout-submit`, `order-confirmation`, `order-total`; seeded products `p-1 Desk Lamp 40.00`, `p-2 Notebook 5.00`, `p-3 Backpack 60.00`; sign-in `demo@example.test` / `demo-pass`; checkout total is subtotal plus flat shipping 5.00; `DEMO_FAULT` is `checkout-total` (omits shipping), `search-empty` (search returns nothing) or `slow-cart` (cart responds after 4000 ms); `PORT` defaults to 4173; source folders `src/auth`, `src/catalog`, `src/cart`, `src/checkout`, `src/ui`.
- Spec header contract (catalog source): the first lines of each spec carry `// @covers <glob>[, <glob>]` and `// @area <name>`; tags are the `@smoke` and `@critical` strings in test titles.

## Review Focus

- A Playwright JSON report that is empty, truncated, not an object, or has zero failures: expect `[]` from the parser and a clear `{ ok: false }` or "no failures" result, never a throw (T23).
- An empty diff, or a diff with deleted and renamed files: expect `mode=none` for an empty list, both old and new paths considered for renames, and `mode=all` when a file is outside the app root (T17).
- GitHub returning 403, 404, 422 or 5xx, or a model-supplied PR or run number that is not a positive integer: expect a typed port error that the tool turns into `{ ok: false, error }`, and no request built from unvalidated input (T2).
- An error source that returns thousands of events, duplicates, or counts that are negative, NaN or huge: expect a capped, deduplicated list with sanitized counts (T30).
- A fix result whose proof is missing, forged, for a failing run, or signed before the patch was edited, and a failure that triage marked `app_bug` or scored under `TRIAGE_FIX_MIN_CONFIDENCE`: expect `propose_fix` to refuse before opening anything (T36, T39).
- A run id or PR number that reaches a branch name: expect `qa-agent/fix-<run>-<n>` built only from `[A-Za-z0-9_-]` characters, with anything else rejected (T39).

---

## Setup (before Phase 1)

The repository already exists: `https://github.com/Montinou/eve-qa-agent` (private, `origin` is set, trunk `main`, scaffold commit `5aee7cd`). Do not create it. Before the first task confirm `git remote -v` shows that `origin` and that `gh repo view Montinou/eve-qa-agent` answers (the GitHub account for this repo is `Montinou`, not the work account). Phase branches are pushed as draft PRs by the executing-plans handoff.

## Phase 1: Tooling and contracts
**Slice:** S1
**Branch:** qa-agent/01-tooling-contracts
**Parent:** trunk
**PR title:** chore: test tooling, workspace stub and shared contracts
**Stands alone because:** it installs vitest, the npm workspace and the demo-app package stub, and fixes the shared types and config that every later phase imports, so the rest of the plan fans out in lanes without touching `package.json`, `package-lock.json`, `tsconfig.json` or `agent/lib/types.ts` again.
**Phase check:** `npx vitest run test/config.test.ts test/result.test.ts` → all pass; `npx tsc` clean
**Sequential because:** one task: the install and the shared contracts must exist before any lane's tests can run, and every later task imports them.
**Validate:** none

### Task 1: Tooling, workspace stub and shared contracts

**Tier:** heavy
Contract other code parses: the shared zod schemas and the `GitHubPort` interface that every later phase imports and both adapters implement.
**Role:** roles:tdd-implementer

**Files:**
- Modify: `package.json`, `package-lock.json`, `tsconfig.json`
- Create: `vitest.config.ts`, `examples/demo-app/package.json`, `agent/lib/types.ts`, `agent/lib/config.ts`, `agent/lib/result.ts`
- Test: `test/config.test.ts`, `test/result.test.ts`

**Interfaces:**
- Consumes: nothing.
- Produces (every later phase imports these; names are final):
  - `agent/lib/types.ts` exports zod schemas and inferred types: `Catalog` (`{version, specsHash, ignore:string[], entries: CatalogEntry[]}`), `CatalogEntry`, `SelectionProposalSchema` / `SelectionProposal` (`{specs:string[], reasons:string[], confidence:number}`), `SelectionSchema` / `Selection` (`{mode:"subset"|"all"|"none", specs, reasons, confidence}`), `Failure` (`{spec,title,error,retries,passedOnRetry,attachments:string[]}`), `Verdict` (`"app_bug"|"test_bug"|"flaky"|"environment"|"unknown"`), `TriageModelResultSchema` / `TriageModelResult` (`{items:{index:number, verdict:Verdict, confidence:number (0..1), evidence:string, explanation:string}[]}`), `Triage` (`{index, failure, verdict, confidence, evidence, explanation}`), `Severity` (`"critical"|"high"|"low"`), `ErrorEvent` (`{id, at, message, stack?, route?, count?, release?}`), `Cluster` (`{memberIds, title, severity, hypothesis}`), `WatcherResultSchema` / `WatcherResult` (`{clusters:Cluster[]}`), `FixProof` (`{spec:string, exitCode:number, diffHash:string, mac:string}`), `FixResultSchema` / `FixResult` (`{ok:boolean, patch:string, summary:string, proof: FixProof | null}`), `interface ErrorSource { fetchSince(iso: string): Promise<ErrorEvent[]> }`, and `interface GitHubPort` with: `getRunReport(runId: string): Promise<unknown>`, `getPullRequest(pr: number): Promise<{number:number, headRef:string, headSha:string}> (throws `GitHubPortError` with status 422 and message `fork PRs not supported` when the head repository differs from the base repository)`, `findCommentByMarker(pr: number, marker: string): Promise<{id:number, body:string} | null>`, `createComment(pr: number, body: string): Promise<{id:number}>`, `updateComment(id: number, body: string): Promise<void>`, `getFile(path: string, ref?: string): Promise<string | null>`, `getPermission(login: string): Promise<"admin"|"write"|"read"|"none">`, `listOpenIssues(label: string): Promise<{number:number, title:string, body:string}[]>`, `createIssue(i:{title:string, body:string, labels:string[]}): Promise<{number:number}>`, `updateIssueBody(n: number, body: string): Promise<void>`, `commentIssue(n: number, body: string): Promise<void>`, `createDraftPr(i:{base:string, branch:string, patch:string, title:string, body:string}): Promise<{number:number, url:string}>`; and `type Ports = { github: GitHubPort; errors: ErrorSource | null }`. There is no `specRunPassed` field: pass or fail is derived from a verified `proof`.
  - `agent/lib/config.ts`: `getConfig(env?: NodeJS.ProcessEnv): Config`, `class ConfigError extends Error`, `Config = { repo: {owner:string, repo:string} | null; selectionMinConfidence: number; ciWorkflowName: string; catalogPath: string; appRoot: string; errorSource: {kind:"http", url:string, token?:string} | {kind:"fixture", path:string} | null; sweepMinSeverity: Severity; sweepGrowthFactor: number; sweepMaxEvents: number; triageMaxFailures: number; triageFixMinConfidence: number; fixerMaxSpecRuns: number; fixerRepoDir: string; fixerProofSecret: string | null }`. Env names and defaults: `QA_AGENT_REPO` (`owner/repo`, default none), `SELECTION_MIN_CONFIDENCE` (0.7), `CI_WORKFLOW_NAME` (`Playwright`), `QA_AGENT_CATALOG_PATH` (`examples/demo-app/tests/catalog.json`), `QA_AGENT_APP_ROOT` (`examples/demo-app`), `ERROR_SOURCE` (`http` or `fixture:<path>`, default none) with `ERROR_SOURCE_URL` and `ERROR_SOURCE_TOKEN`, `SWEEP_MIN_SEVERITY` (`high`), `SWEEP_GROWTH_FACTOR` (2), `SWEEP_MAX_EVENTS` (500), `TRIAGE_MAX_FAILURES` (20), `TRIAGE_FIX_MIN_CONFIDENCE` (0.7), `FIXER_MAX_SPEC_RUNS` (3), `FIXER_REPO_DIR` (`/work/repo`), `FIXER_PROOF_SECRET` (default none).
  - `agent/lib/result.ts`: `type Failed = { ok: false; error: string }`, `guard<T>(fn: () => Promise<T>): Promise<({ ok: true } & { value: T }) | Failed>` (never throws; the error text is the error message, with no stack), `toErrorMessage(e: unknown): string`.
  - Tooling: root `package.json` has `"workspaces": ["examples/*"]` and scripts `test` (`vitest run`) and `catalog` (`node scripts/build-catalog.mjs`); `examples/demo-app/package.json` is the `demo-app` package with scripts `start` (`node src/main.mjs`), `test` and `test:ci` (`playwright test`) and devDependency `@playwright/test`; `vitest.config.ts` includes `test/**/*.test.ts`; `tsconfig.json` includes `test/**/*.ts`.

- [ ] **Step 1: Install tooling.** `npm i -D vitest`, `npm i fflate diff`; add the workspace, scripts and `tsconfig.json` include; create `examples/demo-app/package.json` and run `npm i -D @playwright/test -w demo-app` so the lockfile is complete once; create `vitest.config.ts`.
- [ ] **Step 2: Write the failing tests.** `test/config.test.ts`: `defaults match the spec` (0.7, `Playwright`, 2, 500, 20, 3, `/work/repo`, catalog `examples/demo-app/tests/catalog.json`, app root `examples/demo-app`, `triageFixMinConfidence` 0.7, `fixerProofSecret` null); `reads overrides from env`; `SELECTION_MIN_CONFIDENCE and TRIAGE_FIX_MIN_CONFIDENCE reject abc and 2 with ConfigError`; `ERROR_SOURCE unset gives null`; `ERROR_SOURCE=fixture:/x gives kind fixture`; `ERROR_SOURCE=http without ERROR_SOURCE_URL throws ConfigError`; `QA_AGENT_REPO=owner/repo splits, malformed throws`. `test/result.test.ts`: `guard returns ok with value`; `guard turns a thrown Error into {ok:false,error:message}`; `guard never includes a stack`.
- [ ] **Step 3: Run** `npx vitest run test/config.test.ts test/result.test.ts`. Expected: FAIL (modules missing).
- [ ] **Step 4: Implement** the three `agent/lib` files per Interfaces; `types.ts` defines each schema once with zod and derives the types from it.
- [ ] **Step 5: Run** the Step 3 command and `npx tsc`. Expected: PASS, tsc clean.
- [ ] **Step 6: Commit**

```bash
git add package.json package-lock.json tsconfig.json vitest.config.ts examples/demo-app/package.json agent/lib/types.ts agent/lib/config.ts agent/lib/result.ts test/config.test.ts test/result.test.ts
git commit -m "chore: test tooling, workspace stub and shared contracts"
```

---

## Phase 2: Skeleton
**Slice:** S1
**Branch:** qa-agent/02-skeleton
**Parent:** P1
**PR title:** feat: agent skeleton, ports, auth and CI
**Stands alone because:** it turns the eve scaffold into the `qa-lead` root agent with models, the GitHub and fixture ports, the bearer and localDev channel auth, the eval harness and a green CI, so every later slice only adds files.
**Phase check:** `npx vitest run test/github-port.test.ts test/ports.test.ts test/auth.test.ts test/eve-channel.test.ts test/models.test.ts test/agent-config.test.ts test/ci-workflow.test.ts` → all pass; `npx tsc` clean; `npx eve eval --list` lists `smoke`
**Validate:** none

### Task 2: Real GitHub adapter

**Tier:** heavy
Security: handles repository credentials and builds API paths from caller-supplied numbers and names.
**Lane:** A
**Depends on:** T1
**Role:** roles:tdd-implementer

**Files:**
- Create: `agent/lib/github.ts`, `agent/lib/github-port.ts`
- Test: `test/github-port.test.ts`

**Interfaces:**
- Consumes: `GitHubPort`, `Config["repo"]` (T1).
- Produces: `github.ts`: `type GitHubRequest = (o: {method: string; path: string; body?: unknown; raw?: boolean}) => Promise<{status:number; body: unknown; bytes?: Uint8Array}>`, `githubRequest: GitHubRequest` (uses `callGitHubApi` from `eve/channels/github` when app credentials exist, else `GITHUB_TOKEN`; `raw: true` returns bytes and needs `GITHUB_TOKEN`), `class GitHubPortError extends Error { status: number }`. `github-port.ts`: `createGitHubPort(request: GitHubRequest, repo: {owner:string; repo:string}): GitHubPort`.

- [ ] **Step 1: Probe.** Read `node_modules/eve/dist/src/channels/github/` d.ts for `callGitHubApi` (binary and redirect support, thrown `GitHubApiError`). Record in the commit body whether `raw` downloads need `GITHUB_TOKEN`. If `callGitHubApi` cannot return bytes, `raw` uses `fetch` with `GITHUB_TOKEN` and returns `{ok:false}`-able `GitHubPortError(401)` when it is unset.
- [ ] **Step 2: Write the failing tests** with a stub `request` recording calls. Names and assertions: `getPermission reads /repos/o/r/collaborators/<login>/permission and maps the permission field`; `findCommentByMarker pages issue comments and returns the first body containing the marker, else null`; `createComment and updateComment use POST issues/<n>/comments and PATCH issues/comments/<id>`; `getFile returns decoded base64 content and null on 404`; `getRunReport lists run artifacts, downloads playwright-report-json as zip bytes and returns the parsed report.json` (zip built with `fflate` in the test); `getRunReport throws GitHubPortError when the artifact is missing`; `createDraftPr refuses when the branch already exists (GET ref 200) and never issues PUT or PATCH on refs`; `createDraftPr applies the patch with diff.applyPatch to base file contents, creates blobs, tree, commit, ref, then a PR with draft:true`; `getPullRequest throws GitHubPortError(422, "fork PRs not supported") when head.repo.full_name differs from base.repo.full_name, and returns headRef and headSha otherwise`; `every port method rejects a non-positive-integer pr, comment id or issue number before any request`; `non-2xx responses throw GitHubPortError carrying status (403, 404, 422, 500)`.
- [ ] **Step 3: Run** `npx vitest run test/github-port.test.ts`. Expected: FAIL.
- [ ] **Step 4: Implement** `createGitHubPort` (one function per port method; a private `assertPositiveInt`; every path built from validated numbers or `encodeURIComponent`-ed names) and `github.ts` per Interfaces.
- [ ] **Step 5: Run** the Step 3 command and `npx tsc`. Expected: PASS.
- [ ] **Step 6: Commit**

```bash
git add agent/lib/github.ts agent/lib/github-port.ts test/github-port.test.ts
git commit -m "feat: real GitHub port with validated paths and draft PR creation"
```

### Task 3: Port selection and the fixture port

**Tier:** light
**Lane:** A
**Depends on:** T2
**Role:** roles:tdd-implementer

**Files:**
- Create: `agent/lib/ports.ts`, `agent/lib/fixture-port.ts`
- Test: `test/ports.test.ts`

**Interfaces:**
- Consumes: `GitHubPort`, `Ports`, `getConfig`, `ConfigError` (T1); `createGitHubPort`, `githubRequest` (T2).
- Produces: `getPorts(env?: NodeJS.ProcessEnv): Ports` (with `QA_AGENT_FIXTURES` set returns `createFixturePorts(dir)`; otherwise the real port, `errors: null`, and throws `ConfigError` when `QA_AGENT_REPO` is unset); `createFixturePorts(dir: string): Ports`; `readWrites(dir: string): Promise<Array<Record<string, unknown>>>`.

- [ ] **Step 1: Write the failing tests.** `getPorts without QA_AGENT_REPO or fixtures throws ConfigError`; `QA_AGENT_FIXTURES returns the fake and never calls githubRequest`; `fake getRunReport reads runs/<id>/report.json and throws for an unknown run`; `fake getPermission uses the login entry, else default, else none`; `fake createComment then findCommentByMarker finds it (comment list is fixture comments plus created ones from .writes.json)`; `fake updateComment is recorded as op updateComment`; `fake createDraftPr records one write with the branch and patch and returns number and url`; `fake listOpenIssues reads issues.json and includes issues created earlier in .writes.json`; `fake errors.fetchSince returns errors/events.json, and [] when the file is absent`; `writes accumulate across getPorts calls`.
- [ ] **Step 2: Run** `npx vitest run test/ports.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** both files; the fake reads and appends JSON on every call (stateless between calls, so two turns of one eval see each other's writes).
- [ ] **Step 4: Run** the Step 2 command and `npx tsc`. Expected: PASS.
- [ ] **Step 5: Commit**

```bash
git add agent/lib/ports.ts agent/lib/fixture-port.ts test/ports.test.ts
git commit -m "feat: getPorts with a recording fixture port for evals"
```

### Task 4: Bearer auth and eve channel

**Tier:** heavy
Security: authentication, and the grant of tool-stub rights to the verified caller.
**Lane:** B
**Depends on:** T1
**Role:** roles:tdd-implementer

**Files:**
- Create: `agent/lib/auth.ts`
- Modify: `agent/channels/eve.ts`
- Test: `test/auth.test.ts`, `test/eve-channel.test.ts`

**Interfaces:**
- Consumes: `AuthFn`, `localDev`, `extractBearerToken`, `UnauthenticatedError` from `eve/channels/auth`; `EveAuthFn`, `eveChannel` from `eve/channels/eve`.
- Produces: `bearerAuth(env?: NodeJS.ProcessEnv): AuthFn` (constant-time compare against `QA_AGENT_TOKEN`; identity `{principalType:"service", authenticator:"qa-agent-bearer", principalId:"qa-agent-client", attributes:{}}`); `withToolStubs(auth: EveAuthFn): EveAuthFn` (adds `allowToolStubs: true` to the result); `agent/channels/eve.ts` default export `eveChannel({ auth: [bearerAuth(), withToolStubs(localDev())] })`. `allowToolStubs` is never read from the request.

- [ ] **Step 1: Probe.** Read `node_modules/eve/docs/guides/auth-and-route-protection.md` and the `AuthFn` and `EveAuthFn` d.ts: confirm what an AuthFn returns when the credential is absent (null) versus wrong (throw `UnauthenticatedError`), and that `eveChannel` accepts an array. Adjust the tests below to the confirmed contract; keep the behaviors.
- [ ] **Step 2: Write the failing tests.** `test/auth.test.ts`: `accepts the exact token`; `rejects a wrong token of the same length`; `rejects a token of a different length without throwing RangeError`; `rejects a missing or non-Bearer header`; `rejects everything when QA_AGENT_TOKEN is unset or empty (fail closed)`; `returned identity has principalType service`. `test/eve-channel.test.ts`: `a bearer caller does not get allowToolStubs`; `a localDev caller gets allowToolStubs true`; `a request body or header claiming allowToolStubs is ignored`; `a request with no credentials is rejected`.
- [ ] **Step 3: Run** `npx vitest run test/auth.test.ts test/eve-channel.test.ts`. Expected: FAIL.
- [ ] **Step 4: Implement** per Interfaces; compare with `crypto.timingSafeEqual` over SHA-256 digests of both values so lengths always match.
- [ ] **Step 5: Run** the Step 3 command and `npx tsc`. Expected: PASS.
- [ ] **Step 6: Commit**

```bash
git add agent/lib/auth.ts agent/channels/eve.ts test/auth.test.ts test/eve-channel.test.ts
git commit -m "feat: bearer auth and localDev-only tool stubs on the eve channel"
```

### Task 5: Models and the qa-lead root agent

**Tier:** standard
Prompt-like Markdown: `instructions.md` is the root system prompt and shapes every turn.
**Lane:** C
**Depends on:** T1
**Role:** roles:tdd-implementer

**Files:**
- Create: `agent/lib/models.ts`
- Modify: `agent/agent.ts`, `agent/instructions.md`
- Test: `test/models.test.ts`, `test/agent-config.test.ts`

**Interfaces:**
- Consumes: `defineAgent` from `eve`.
- Produces: `MODELS: { lead: string; selector: string; triager: string; fixer: string; watcher: string }` (defaults per Global Constraints, read from env at import), `agent/agent.ts` default `defineAgent({ model: MODELS.lead, defaultTools: false, ... })`: the root agent turns the built-in default tools (bash, file tools, `web_fetch`, the built-in agent tool) off and adds none back. Test output and PR text reach the model as data, so a shell or fetch tool would be a prompt-injection path. `instructions.md` defines `qa-lead`: calls a tool before answering questions about tests, runs or errors; never merges, never pushes; replies on CI-triggered turns are one line; no `ctx.ask`; instructions for slices live in `agent/instructions/NN-*.md` (added by later phases).

- [ ] **Step 1: Probe and write the failing tests.** Read `node_modules/eve/docs/concepts/built-in-tools.md` and confirm the exact option that disables default tools and the way to re-enable one by name; keep the behavior below even if the spelling differs. `test/models.test.ts`: `defaults equal the five spec ids`; `MODEL_LEAD overrides lead only`; `an empty env value falls back to the default`. `test/agent-config.test.ts`: `the root agent disables the default tools (agent/agent.ts contains defaultTools: false)`; `agent/tools/ holds only the four workflow tools (every file is select_tests, triage_run, propose_fix or prod_sweep, so no shell, file or fetch tool can be added by accident)`.
- [ ] **Step 2: Run** `npx vitest run test/models.test.ts test/agent-config.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** `models.ts` (a function `readModels(env)` plus `export const MODELS = readModels(process.env)`; test calls `readModels`), then replace the scaffold model and generic prompt in `agent.ts` and `instructions.md`.
- [ ] **Step 4: Run** the Step 2 command, `npx tsc`, and `npx eve build`. Expected: PASS; build succeeds. Note in the commit body whether `eve build` prints a deprecation notice.
- [ ] **Step 5: Commit**

```bash
git add agent/lib/models.ts agent/agent.ts agent/instructions.md test/models.test.ts test/agent-config.test.ts
git commit -m "feat: qa-lead root agent with env-overridable models"
```

### Task 6: Eval harness and smoke eval

**Tier:** light
**Lane:** C
**Depends on:** T5
**Role:** roles:tdd-implementer

**Files:**
- Create: `evals/evals.config.ts`, `evals/lib/fixtures.ts`, `evals/smoke.eval.ts`, `evals/fixtures/base/permissions.json`

**Interfaces:**
- Consumes: `defineEvalConfig`, `defineEval` from `eve/evals`.
- Produces: `evals/lib/fixtures.ts` exports `useScenario(name: string, env?: Record<string, string>): Promise<{ dir: string; writes(): Promise<Array<Record<string, unknown>>> }>` (copies `evals/fixtures/<name>/` into a fresh temp dir, sets `process.env.QA_AGENT_FIXTURES` to it plus any `env` overrides, restoring them before the next scenario; `writes()` reads `<dir>/.writes.json` or `[]`). `evals.config.ts` sets `maxConcurrency: 1` (the env is process-global) and `setup` points `QA_AGENT_FIXTURES` at a copy of `evals/fixtures/base`. Later phases add `evals/<name>.eval.ts` and `evals/fixtures/<scenario>/` only.

- [ ] **Step 1: Write the eval.** `smoke.eval.ts`: greet the agent, `t.succeeded()` and `t.usedNoTools()`.
- [ ] **Step 2: Implement** the config and the helper per Interfaces.
- [ ] **Step 3: Verify.** Run `npx tsc` (clean) and `npx eve eval --list`. Expected: output lists `smoke`. If listing needs the config's `targetAuth`, set it to the `localDev` identity and say so in the commit body. No live eval run.
- [ ] **Step 4: Commit**

```bash
git add evals
git commit -m "feat: eval harness, scenario helper and smoke eval"
```

### Task 7: CI workflow

**Tier:** heavy
`.github/**` is a sensitive path (workflow permissions and secrets context).
**Lane:** D
**Depends on:** T1
**Role:** roles:tdd-implementer

**Files:**
- Create: `.github/workflows/ci.yml`
- Test: `test/ci-workflow.test.ts`

**Interfaces:**
- Consumes: npm scripts `typecheck`, `test`, `build` (T1 and scaffold).
- Produces: workflow named `CI` on `push` to `main` and on `pull_request`, with `permissions: contents: read`, Node 24, `npm ci`, then `npm run typecheck`, `npm test`, `npm run build`.

- [ ] **Step 1: Write the failing test.** `test/ci-workflow.test.ts` reads the YAML as text: `is named CI`, `grants only contents: read`, `runs typecheck, test and build in that order`, `uses node-version 24`, `contains no secrets context`.
- [ ] **Step 2: Run** `npx vitest run test/ci-workflow.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** the workflow.
- [ ] **Step 4: Run** the Step 2 command. Expected: PASS.
- [ ] **Step 5: Commit**

```bash
git add .github/workflows/ci.yml test/ci-workflow.test.ts
git commit -m "ci: typecheck, unit tests and build"
```

### Task 8: Phase 2 milestone

**Tier:** light
**Lane:** E
**Depends on:** T3, T4, T6, T7
**Role:** coordinator

- [ ] **Step 1:** Run the phase check commands exactly as written under Phase 2. Expected: all pass, tsc clean, `eve eval --list` shows `smoke`.
- [ ] **Step 2:** Run `npx eve build` and confirm it succeeds. No commit.

---

## Phase 3: Demo app and Playwright suite
**Slice:** S2
**Branch:** qa-agent/03-demo-app-suite
**Parent:** P1
**PR title:** feat: demo app, Playwright suite and generated catalog
**Stands alone because:** it adds the self-contained app under test, its Playwright suite with sharded CI, and the catalog generator, so selection and triage have a real target and nothing else changes.
**Phase check:** `npx vitest run test/demo-app.test.ts test/demo-ui.test.ts test/catalog-lib.test.ts test/playwright-workflow.test.ts test/catalog-committed.test.ts` → all pass
**Validate:** none

### Task 9: Demo app server and API

**Tier:** light
**Lane:** A
**Depends on:** T1
**Role:** roles:tdd-implementer

**Files:**
- Create: `examples/demo-app/src/server.mjs`, `examples/demo-app/src/main.mjs`, `examples/demo-app/src/auth/session.mjs`, `examples/demo-app/src/catalog/products.mjs`, `examples/demo-app/src/cart/cart.mjs`, `examples/demo-app/src/checkout/checkout.mjs`
- Test: `test/demo-app.test.ts`

**Interfaces:**
- Consumes: the demo app contract in Global Constraints.
- Produces: `createApp(opts?: { fault?: "checkout-total" | "search-empty" | "slow-cart" }): import("node:http").Server` from `src/server.mjs`; `main.mjs` reads `PORT` and `DEMO_FAULT`; the `demo-app` package, its scripts and `@playwright/test` already exist from T1.

- [ ] **Step 1: Write the failing tests.** `test/demo-app.test.ts` starts `createApp()` on port 0: `GET /api/products returns three seeded products`; `GET /api/products?q=lamp filters`; `POST /api/cart adds p-1 twice and GET /api/cart totals 80.00`; `POST /api/checkout returns total subtotal plus 5.00`; `POST /api/reset empties the cart`; `fault checkout-total omits shipping`; `fault search-empty returns []`; `fault slow-cart delays GET /api/cart by about 4000 ms (fake timers or a 3500 ms floor)`; `unknown route returns 404 JSON`; `malformed JSON body returns 400 not a crash`.
- [ ] **Step 2: Run** `npx vitest run test/demo-app.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** with Node built-in `http`, in-memory seeded state, one module per area folder.
- [ ] **Step 4: Run** the Step 2 command. Expected: PASS.
- [ ] **Step 5: Commit**

```bash
git add examples/demo-app test/demo-app.test.ts
git commit -m "feat: demo app server and JSON API with injectable faults"
```

### Task 10: Demo app pages

**Tier:** light
**Lane:** A
**Depends on:** T9
**Role:** roles:tdd-implementer

**Files:**
- Create: `examples/demo-app/src/ui/pages.mjs`, `examples/demo-app/src/ui/layout.mjs`
- Modify: `examples/demo-app/src/server.mjs`
- Test: `test/demo-ui.test.ts`

**Interfaces:**
- Consumes: `createApp` (T9), the route and test-id contract.
- Produces: server-rendered HTML for `/signin`, `/products`, `/products/:id`, `/cart`, `/checkout` with the exact test ids in Global Constraints; `GET /` redirects to `/signin`.

- [ ] **Step 1: Write the failing tests.** `test/demo-ui.test.ts`: `/signin has email, password and signin-submit`; `/products lists product-card three times and has search-input`; `/products/p-1 has add-to-cart`; `/cart shows cart-line and cart-total after an API add`; `/checkout has checkout-submit; submitting shows order-confirmation and order-total`; `unknown product id returns 404 page`; `HTML escapes the q parameter`.
- [ ] **Step 2: Run** `npx vitest run test/demo-ui.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** page renderers (plain template strings, one inline form each, no client framework) and register them in `server.mjs`.
- [ ] **Step 4: Run** the Step 2 command and `npx vitest run test/demo-app.test.ts`. Expected: PASS.
- [ ] **Step 5: Commit**

```bash
git add examples/demo-app/src test/demo-ui.test.ts
git commit -m "feat: demo app pages with stable test ids"
```

### Task 11: Playwright config, page objects and fixtures

**Tier:** light
**Lane:** B
**Depends on:** T1
**Role:** roles:tdd-implementer

**Files:**
- Create: `examples/demo-app/playwright.config.ts`, `examples/demo-app/tests/fixtures.ts`, `examples/demo-app/tests/pages/sign-in.ts`, `examples/demo-app/tests/pages/catalog.ts`, `examples/demo-app/tests/pages/cart.ts`, `examples/demo-app/tests/pages/checkout.ts`

**Interfaces:**
- Consumes: the demo app contract (test ids, routes, credentials).
- Produces: config with `webServer` (`npm start`, port 4173), `retries: 1` when `CI`, reporters `[["json", {outputFile: "playwright-report/report.json"}], ["html"]]` locally and `[["blob"]]` when `CI`; `fixtures.ts` exports `test` and `expect` with page-object fixtures (`signIn`, `catalog`, `cart`, `checkout`) and an `auto` fixture that calls `POST /api/reset` before each test.

- [ ] **Step 1: Write** the config, page objects and fixtures against the contract.
- [ ] **Step 2: Verify.** From `examples/demo-app` run `npx playwright test --list`. Expected: exits 0 (no specs yet is fine).
- [ ] **Step 3: Commit**

```bash
git add examples/demo-app/playwright.config.ts examples/demo-app/tests
git commit -m "feat: Playwright config, page objects and fixtures for the demo app"
```

### Task 12: Playwright specs

**Tier:** light
**Lane:** B
**Depends on:** T11
**Role:** roles:tdd-implementer

**Files:**
- Create: `examples/demo-app/tests/auth.spec.ts`, `examples/demo-app/tests/catalog.spec.ts`, `examples/demo-app/tests/cart.spec.ts`, `examples/demo-app/tests/checkout.spec.ts`

**Interfaces:**
- Consumes: `test`, `expect` and page objects (T11).
- Produces: four specs, each starting with the header contract. Headers: auth `@covers src/auth/**, src/ui/**` `@area auth`; catalog `@covers src/catalog/**, src/ui/**` `@area catalog`; cart `@covers src/cart/**, src/ui/**` `@area cart`; checkout `@covers src/checkout/**, src/cart/**, src/ui/**` `@area checkout`. Titles carry `@smoke` or `@critical`. The checkout total spec fails under `DEMO_FAULT=checkout-total`, the search spec under `search-empty`, the cart spec under `slow-cart` (its assertion timeout is 2000 ms).

- [ ] **Step 1: Write** the specs: auth (valid sign in, invalid password stays on `/signin`), catalog (list shows 3, search filters, detail page), cart (add, quantity total), checkout (confirmation, `order-total` equals 45.00 for one Desk Lamp).
- [ ] **Step 2: Verify.** `npx playwright test --list` from `examples/demo-app` lists every spec with its tags. Full execution happens in the milestone task once the app has landed.
- [ ] **Step 3: Commit**

```bash
git add examples/demo-app/tests
git commit -m "test: demo app Playwright specs with covers headers"
```

### Task 13: Catalog library and generator

**Tier:** heavy
Contract other code parses: the catalog JSON format and `specsHash` are read by the selection script and guard rails.
**Lane:** C
**Depends on:** T1
**Role:** roles:tdd-implementer

**Files:**
- Create: `scripts/catalog-lib.mjs`, `scripts/build-catalog.mjs`
- Test: `test/catalog-lib.test.ts`

**Interfaces:**
- Consumes: the spec header contract in Global Constraints.
- Produces: `catalog-lib.mjs` exports `parseSpecHeader(source: string): { covers: string[]; area: string; tags: string[] }`, `computeSpecsHash(specs: Array<{ spec: string; content: string }>): string` (sha256 hex over specs sorted by path, each as `path\0sha256(content)\n`), `buildCatalog(specs: Array<{ spec: string; content: string }>, ignore: string[]): { version: 1; specsHash: string; ignore: string[]; entries: Array<{ spec: string; area: string; tags: string[]; covers: string[] }> }`. `build-catalog.mjs [--dir <tests dir>] [--out <file>]` reads `*.spec.ts`, uses default ignore `["**/*.md", "docs/**"]`, writes `<dir>/catalog.json` with sorted keys and a trailing newline. A spec path in the catalog is relative to the directory that contains `--dir` (the app root), so `examples/demo-app/tests/auth.spec.ts` is recorded as `tests/auth.spec.ts`; `covers` and `ignore` globs are app-relative too.

- [ ] **Step 1: Write the failing tests** with synthetic spec strings. `parses covers list and area from the header`; `collects @smoke and @critical tags once each from titles`; `a spec with no @covers header yields covers [] (and the build warns on stderr)`; `specsHash is stable under input order and changes when one byte of a spec changes`; `entries are sorted by spec path`; `CRLF headers parse`; `generator writes a file that equals buildCatalog output byte for byte`.
- [ ] **Step 2: Run** `npx vitest run test/catalog-lib.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** both scripts (ESM `.mjs`, no deps).
- [ ] **Step 4: Run** the Step 2 command. Expected: PASS.
- [ ] **Step 5: Commit**

```bash
git add scripts/catalog-lib.mjs scripts/build-catalog.mjs test/catalog-lib.test.ts
git commit -m "feat: catalog generator and spec hash library"
```

### Task 14: Playwright workflow with sharding

**Tier:** heavy
`.github/**` is a sensitive path.
**Lane:** B
**Depends on:** T11
**Role:** roles:tdd-implementer

**Files:**
- Create: `.github/workflows/playwright.yml`
- Test: `test/playwright-workflow.test.ts`

**Interfaces:**
- Consumes: `playwright.config.ts` reporters (T11): `blob` on CI.
- Produces: workflow named `Playwright` (the default `CI_WORKFLOW_NAME` the GitHub channel watches), on `pull_request` and `push` to `main`, `permissions: contents: read`; a matrix job with `--shard=${{ matrix.shard }}/2` that uploads blob reports; a merge job that downloads them, runs `npx playwright merge-reports --reporter=json` with `PLAYWRIGHT_JSON_OUTPUT_NAME=report.json`, and uploads artifact `playwright-report-json`; optional input `specs` for selected runs.

- [ ] **Step 1: Write the failing test.** `test/playwright-workflow.test.ts`: `is named Playwright`; `matrix shards are 1 and 2 of 2`; `uploads an artifact named playwright-report-json`; `permissions are read-only`; `installs chromium with deps`; `no secrets context`.
- [ ] **Step 2: Run** `npx vitest run test/playwright-workflow.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** the workflow.
- [ ] **Step 4: Run** the Step 2 command. Expected: PASS.
- [ ] **Step 5: Commit**

```bash
git add .github/workflows/playwright.yml test/playwright-workflow.test.ts
git commit -m "ci: sharded Playwright workflow with merged JSON report artifact"
```

### Task 15: Phase 3 milestone and committed catalog

**Tier:** light
**Lane:** D
**Depends on:** T10, T12, T13, T14
**Role:** roles:tdd-implementer
Why not a coordinator: `catalog.json` exists only after the specs (T12) and the generator (T13) have both landed, so it belongs to neither lane, and its pinning test must live with the file it pins.

**Files:**
- Create: `examples/demo-app/tests/catalog.json`
- Test: `test/catalog-committed.test.ts`

- [ ] **Step 1:** `npx playwright install --with-deps chromium` then `npm -w demo-app test`. Expected: all specs pass with no fault.
- [ ] **Step 2:** For each `DEMO_FAULT` value run the matching spec and confirm it fails (checkout-total: checkout spec; search-empty: catalog spec; slow-cart: cart spec). Record the three results in the commit body.
- [ ] **Step 3:** Run `npm run catalog -- --dir examples/demo-app/tests`. Write `test/catalog-committed.test.ts`: `committed catalog.json equals buildCatalog over the current spec files` and `every spec file has an entry`.
- [ ] **Step 4:** Run the phase check commands. Expected: all pass.
- [ ] **Step 5: Commit**

```bash
git add examples/demo-app/tests/catalog.json test/catalog-committed.test.ts
git commit -m "chore: generate the demo catalog and pin it with a test"
```

---

## Phase 4: Test selection
**Slice:** S3
**Branch:** qa-agent/04-selection
**Parent:** P2, P3
**PR title:** feat: select_tests tool, test-selector subagent and CI action
**Stands alone because:** it adds the deterministic selection guard rails, the `select_tests` tool with its Haiku subagent, and the composite action that falls back to the full suite, using only the catalog from the previous phase.
**Phase check:** `npx vitest run test/selection.test.ts test/select-tests-script.test.ts test/playwright-select-wiring.test.ts test/playwright-workflow.test.ts` → all pass; `npx tsc` clean; `npx eve eval --list` lists `selection`
**Validate:** none

### Task 16: Selection guard rails

**Tier:** light
**Lane:** A
**Role:** roles:tdd-implementer

**Files:**
- Create: `agent/lib/selection.ts`
- Test: `test/selection.test.ts`

**Interfaces:**
- Consumes: `Catalog`, `Selection`, `SelectionProposal` types (T1, import type only).
- Produces: `export const REPO_IGNORE = ["docs/**", "**/*.md"]` (repo-relative ignore globs that always apply); `matchFiles(catalog: Catalog, files: string[], appRoot = "."): { mapped: Record<string, string[]>; uncovered: string[]; ignored: string[] }` (glob match with `path.matchesGlob`); `applyGuardRails(catalog: Catalog, files: string[], proposal?: SelectionProposal, opts?: { currentSpecsHash?: string; minConfidence?: number; appRoot?: string }): Selection` (default `minConfidence` 0.7, default `appRoot` `"."`). `appRoot` is normalized (leading `./` and trailing `/` stripped; `.` means the repo root). A file under `appRoot` is matched by its app-relative path against `covers` and `catalog.ignore` (ignore globs are app-relative); a file outside `appRoot` is `ignored` only when it matches `REPO_IGNORE`, otherwise `uncovered`; `REPO_IGNORE` is also checked against the full path of files under `appRoot`. Rules: empty `files` or every file ignored gives `none`; no uncovered file gives `subset` with the mapped specs and confidence 1; an uncovered file with no proposal gives `all`; a proposal below `minConfidence`, or naming a spec not in the catalog, gives `all`; `currentSpecsHash` differing from `catalog.specsHash` gives `all`; a valid proposal gives `subset` of mapped plus proposed specs. `all` lists every catalog spec. Every `all` result carries, after any proposal reasons, one reason that starts with `fallback:` naming the cause (`fallback: no proposal`, `fallback: confidence 0.4 below 0.7`, `fallback: unknown spec`, `fallback: stale catalog`), so a caller can tell a model that ran from a model that did not. Erasable TypeScript only; `node:path` is the only import.

- [ ] **Step 1: Write the failing tests** with a synthetic catalog: `maps src/checkout/pay.ts to the checkout specs`; `ignored files only gives none`; `empty file list gives none`; `uncovered file without proposal gives all`; `proposal below 0.7 gives all`; `opts.minConfidence raises the bar`; `proposal naming an unknown spec gives all`; `stale specsHash gives all even when every file maps`; `valid proposal for an uncovered file gives subset with mapped plus proposed specs`; `all lists every catalog spec`; `glob with ** matches nested paths and does not match a sibling folder prefix`; `with appRoot examples/demo-app, examples/demo-app/src/checkout/x.mjs matches the checkout specs`; `appRoot ./examples/demo-app/ normalizes to the same result`; `a docs-only change (docs/a.md, README.md, examples/demo-app/README.md) gives none`; `a file outside appRoot that REPO_IGNORE does not match is uncovered and gives all`; `catalog ignore globs are app-relative (examples/demo-app/docs/x.txt is ignored by docs/**, src/docs/x.txt is not)`; `every all result has a reason starting with fallback: and the low-confidence case names both numbers`.
- [ ] **Step 2: Run** `npx vitest run test/selection.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** both functions per Interfaces.
- [ ] **Step 4: Run** the Step 2 command and `npx tsc`. Expected: PASS.
- [ ] **Step 5: Commit**

```bash
git add agent/lib/selection.ts test/selection.test.ts
git commit -m "feat: deterministic test-selection guard rails"
```

### Task 17: Selection script and composite action

**Tier:** heavy
Contract other code parses (`$GITHUB_OUTPUT` keys) and handles `QA_AGENT_TOKEN`; `action/**` is a sensitive path.
**Lane:** A
**Depends on:** T16, T13
**Role:** roles:tdd-implementer

**Files:**
- Create: `scripts/select-tests.mjs`, `action/select-tests/action.yml`
- Test: `test/select-tests-script.test.ts`

**Interfaces:**
- Consumes: `applyGuardRails`, `matchFiles` (T16, imported from `../agent/lib/selection.ts`; the app-root prefix handling lives there, the script passes `appRoot` through); `computeSpecsHash` (T13); `Client` from `eve/client`, loaded lazily.
- Produces: `scripts/select-tests.mjs` exports `runSelection(o: { files: string[]; catalog: object; currentSpecsHash: string; appRoot: string; callAgent?: (uncovered: string[]) => Promise<unknown>; loadClient?: () => Promise<{ Client: new (o: { url: string; token: string }) => unknown }>; timeoutMs: number }): Promise<Selection>` and a CLI that reads `git diff --name-only --no-renames <base>...<head>`, with `--base --head --app-root --catalog --specs-dir`, and appends `mode=<subset|all|none>` and `specs=<space-separated spec paths relative to the app root>` to `$GITHUB_OUTPUT`. The default `loadClient` is `() => import("eve/client")` and is awaited inside the same `try` as the agent call, so an uninstalled or broken `eve` package ends in `mode=all`, never in a crash and never in a missing output. `action.yml` inputs: `base`, `head`, `app-root` (default `examples/demo-app`), `catalog` (default `examples/demo-app/tests/catalog.json`), `agent-url`, `agent-token`, outputs `mode`, `specs`. There is no `install` input: the action always runs `npm ci --omit=dev` with `working-directory: ${{ github.action_path }}/../..`, the root of the package that holds the script (`eve` is a runtime dependency there), so `eve/client` resolves from the script's own package whether the action is used from the same repository (`./action/select-tests`) or from another one. It never installs into the consumer workspace. The script exports `clientModuleUrl(): string` (`import.meta.resolve("eve/client")`) so that resolution is testable. Any error, timeout, failed import, missing `QA_AGENT_URL` or `QA_AGENT_TOKEN`, or unparsable agent reply yields `mode=all`. The agent is called only when there are uncovered files, with `outputSchema` = Selection schema.

- [ ] **Step 1: Write the failing tests** on `runSelection` and the CLI in a temp git repo. `no agent call when every file is mapped`; `agent called once with only the uncovered files`; `agent throws gives mode all`; `agent never resolves gives mode all after timeoutMs`; `missing url or token gives mode all when files are uncovered`; `empty diff gives mode none`; `a deleted file and both sides of a rename are matched`; `a file outside app-root is uncovered and gives all`; `a docs-only diff gives none and examples/demo-app/src/checkout/x.mjs maps to checkout with appRoot examples/demo-app`; `loadClient rejecting (module not found) gives mode all and still prints both output lines`; `the CLI copied into a temp tree with no node_modules prints mode=all when a file is uncovered`; `run from a separate checkout path: with cwd in an unrelated temp directory, clientModuleUrl() still resolves under the script's own checkout (node_modules/eve), never under cwd`; `action.yml runs npm ci --omit=dev with working-directory github.action_path/../.., has no install input and no other npm step`; `stale catalog hash gives all`; `CLI writes exactly mode= and specs= lines to GITHUB_OUTPUT`; `agent-token is never printed to stdout or stderr`.
- [ ] **Step 2: Run** `npx vitest run test/select-tests-script.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** the script and the action (composite, `actions/setup-node` 24, runs `npm ci --omit=dev` in `${{ github.action_path }}/../..`, then `node ${{ github.action_path }}/../../scripts/select-tests.mjs`, passes the token through `env`, never as an argument).
- [ ] **Step 4: Run** the Step 2 command. Expected: PASS.
- [ ] **Step 5: Commit**

```bash
git add scripts/select-tests.mjs action/select-tests/action.yml test/select-tests-script.test.ts
git commit -m "feat: select-tests script and composite action with full-suite fallback"
```

### Task 18: Wire the selection action into the Playwright workflow

**Tier:** heavy
`.github/**` is a sensitive path, and the workflow now reads a repository secret and feeds model-influenced values to a shell step.
**Lane:** A
**Depends on:** T17
**Role:** roles:tdd-implementer

**Files:**
- Modify: `.github/workflows/playwright.yml`, `test/playwright-workflow.test.ts`
- Test: `test/playwright-select-wiring.test.ts`

**Interfaces:**
- Consumes: the `Playwright` workflow (T14) and the action `./action/select-tests` with its `mode` and `specs` outputs (T17).
- Produces: in `playwright.yml` a `select` job that runs only on `pull_request`, checks out with `fetch-depth: 0`, and runs `uses: ./action/select-tests` with `base: ${{ github.event.pull_request.base.sha }}`, `head: ${{ github.event.pull_request.head.sha }}`, `app-root: examples/demo-app`, `catalog: examples/demo-app/tests/catalog.json`, `agent-url: ${{ vars.QA_AGENT_URL }}`, `agent-token: ${{ secrets.QA_AGENT_TOKEN }}`, and exposes `mode` and `specs` as job outputs. The shard matrix job needs `select`, is skipped when `mode` is `none`, runs `npx playwright test --shard=... $SPECS` when `mode` is `subset`, and runs the whole suite when `mode` is `all` or when the event is not a pull request (push to `main` always runs everything). `SPECS` reaches the shell through `env`, never through `${{ }}` inside `run`. The merge job runs only when the shard job ran. The only secret the file references is `QA_AGENT_TOKEN`; the T14 case `no secrets context` becomes `references no secret other than QA_AGENT_TOKEN`.

- [ ] **Step 1: Write the failing tests.** `test/playwright-select-wiring.test.ts` reads the YAML as text: `the select job runs only on pull_request`; `select checks out with fetch-depth 0`; `select uses ./action/select-tests with app-root examples/demo-app and the demo catalog path`; `the shard job needs select and is skipped when mode is none`; `a subset run passes the specs through an env variable, never inline in run`; `mode all and push events run the whole suite (no specs argument)`; `the merge job does not run when the shard job was skipped`; `only QA_AGENT_TOKEN is read from secrets`; `the workflow is still named Playwright and still uploads playwright-report-json`. Update the T14 case in `test/playwright-workflow.test.ts`.
- [ ] **Step 2: Run** `npx vitest run test/playwright-select-wiring.test.ts test/playwright-workflow.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** the workflow edit.
- [ ] **Step 4: Run** the Step 2 command. Expected: PASS.
- [ ] **Step 5: Commit**

```bash
git add .github/workflows/playwright.yml test/playwright-workflow.test.ts test/playwright-select-wiring.test.ts
git commit -m "ci: run only the specs the selection action picks on pull requests"
```

### Task 19: select_tests workflow tool

**Tier:** light
**Lane:** A
**Depends on:** T17, T3
**Role:** roles:tdd-implementer

**Files:**
- Create: `agent/tools/select_tests.ts`

**Interfaces:**
- Consumes: `applyGuardRails`, `matchFiles` (T16, called with `config.appRoot`); `getPorts`, `getConfig`, `guard`, `SelectionProposalSchema` (T1, T3); subagent name `test-selector` (T20).
- Produces: tool `select_tests` with input `{ files: string[]; ref?: string }`; step functions `loadCatalog` (port `getFile(config.catalogPath, ref)`; `config.catalogPath` and `config.appRoot` default to `examples/demo-app/tests/catalog.json` and `examples/demo-app`, both read from `getConfig`) and `finish`; between them `ctx.agent("test-selector").send(<catalog entries plus uncovered files>, { outputSchema: SelectionProposalSchema, signal: ctx.abortSignal })` and `await response.result()`, only when `matchFiles` reports uncovered files. Returns `{ ok: true, selection: Selection }` or `{ ok: false, error }` (missing catalog, bad JSON, port error, subagent error becomes `mode: "all"` with the reason).

- [ ] **Step 1: Probe.** Read `node_modules/eve/docs/tools/workflows.mdx` for the `defineWorkflowTool` shape and the `response.result()` fields; confirm `currentSpecsHash` cannot be recomputed here (no spec contents), so the tool passes `currentSpecsHash` undefined and the CI script owns the stale check. Note this in the commit body.
- [ ] **Step 2: Implement** the tool with `"use step"` helpers for every read; wrap each in `guard`.
- [ ] **Step 3: Verify.** `npx tsc` clean and `npx eve build` succeeds. Behavior is pinned by the selection eval (T21) and the final live run.
- [ ] **Step 4: Commit**

```bash
git add agent/tools/select_tests.ts
git commit -m "feat: select_tests workflow tool"
```

### Task 20: test-selector subagent

**Tier:** standard
Prompt-like Markdown: the subagent instructions and the root routing note steer model behavior.
**Lane:** B
**Depends on:** T5
**Role:** roles:tdd-implementer

**Files:**
- Create: `agent/subagents/test-selector/agent.ts`, `agent/subagents/test-selector/instructions.md`, `agent/instructions/20-selection.md`

**Interfaces:**
- Consumes: `MODELS.selector` (T5), `SelectionProposalSchema` (T1).
- Produces: subagent `test-selector` (`description` set, `tool: false`, model `MODELS.selector`); `20-selection.md` tells the root to call `select_tests` for "which tests does this need" questions. The subagent returns only `{specs, reasons, confidence}`, must name specs exactly as listed, and states low confidence when unsure.

- [ ] **Step 1: Write** the three files.
- [ ] **Step 2: Verify.** `npx tsc` clean and `npx eve build` succeeds; confirm the build lists the subagent and no tool/subagent name collision.
- [ ] **Step 3: Commit**

```bash
git add agent/subagents/test-selector agent/instructions/20-selection.md
git commit -m "feat: test-selector subagent and selection routing note"
```

### Task 21: Selection evals

**Tier:** light
**Lane:** B
**Depends on:** T20, T6
**Role:** roles:tdd-implementer

**Files:**
- Create: `evals/selection.eval.ts`, `evals/fixtures/selection/files/examples/demo-app/tests/catalog.json`

**Interfaces:**
- Consumes: `useScenario` (T6); `select_tests` and `test-selector` names (T19, T20). The fixture catalog is synthetic: specs `tests/checkout.spec.ts` (covers `src/payments/**`, `src/checkout/**`), `tests/auth.spec.ts` (covers `src/auth/**`), ignore `["docs/**"]`, hash `fixture-hash`, read through the default `QA_AGENT_CATALOG_PATH` and `QA_AGENT_APP_ROOT`; file inputs in the prompts are written as `examples/demo-app/src/...`.
- Produces: three cases, none stubbing the subagent: `maps a payments file to checkout specs` (`t.calledTool("select_tests")` and output `selection.mode` equals `subset` containing `tests/checkout.spec.ts`); `an unrelated uncovered file gives all` (scenario env `SELECTION_MIN_CONFIDENCE=1`, so any model confidence below 1 falls back to the full suite; the assertion is `selection.mode` equals `all` AND `selection.reasons` contains an entry starting `fallback: confidence`, which only the guard rail writes after a selector proposal arrived, so the case proves the selector ran; `fallback: no proposal` fails it); `a docs-only change gives none` (every file matches `ignore`). The unknown-spec rule cannot be forced on a live model and is pinned by `test/selection.test.ts` (T16).

- [ ] **Step 1: Probe.** Run one scenario through `useScenario` with an env override and confirm a workflow step function reads it in the in-process eval server. If it does not, set the variables once in `evals.config.ts setup` and make the unrelated-file case rely on the catalog having no spec the file could belong to; record the outcome in the commit body.
- [ ] **Step 2: Write** the eval and fixture.
- [ ] **Step 3: Verify.** `npx tsc` clean; `npx eve eval --list` lists the three cases. No live run.
- [ ] **Step 4: Commit**

```bash
git add evals/selection.eval.ts evals/fixtures/selection
git commit -m "test: selection evals on the fixture port"
```

### Task 22: Phase 4 milestone

**Tier:** light
**Lane:** C
**Depends on:** T18, T19, T21
**Role:** coordinator

- [ ] **Step 1:** Run the phase check commands. Expected: unit tests pass, tsc clean, `eve eval --list` lists `selection`.
- [ ] **Step 2:** Run `npx eve build`. Expected: succeeds. No commit.

---

## Phase 5: Failure triage
**Slice:** S4
**Branch:** qa-agent/05-triage
**Parent:** P2
**PR title:** feat: triage_run tool, failure-triager subagent and GitHub channel
**Stands alone because:** it adds the Playwright report parser, the verdict rules, the idempotent PR comment, the Sonnet triager and the GitHub channel that starts a turn when the Playwright workflow fails, with nothing from the demo app required.
**Phase check:** `npx vitest run test/report.test.ts test/triage.test.ts test/comment.test.ts test/ci-event.test.ts` → all pass; `npx tsc` clean; `npx eve eval --list` lists `triage`
**Validate:** none

### Task 23: Playwright report parser

**Tier:** heavy
Parsing untrusted input: the report JSON comes from a CI artifact.
**Lane:** A
**Depends on:** T1
**Role:** roles:tdd-implementer

**Files:**
- Create: `agent/lib/report.ts`, `test/fixtures/report-failed.json`, `test/fixtures/report-retry-pass.json`, `test/fixtures/report-malformed.json`
- Test: `test/report.test.ts`

**Interfaces:**
- Consumes: `Failure` (T1).
- Produces: `isPlaywrightReport(json: unknown): boolean`; `parsePlaywrightJson(json: unknown): Failure[]` (never throws; real report shape: `suites[].suites[].specs[].tests[].results[]` with `status`, `retry`, `error.message`, `attachments[].path`; a test whose last result is `passed` after an earlier failure yields `passedOnRetry: true`; sorted by `(spec, title)` so the n-th failure is stable for `propose_fix`); the n-th element of this list is the failure `propose_fix` calls number n. Fixtures are synthetic and carry the real nesting.

- [ ] **Step 1: Write the failing tests.** `parses a failed test with spec path, title, error and attachments`; `marks passedOnRetry when a later result passed`; `skips tests that passed first time`; `sorts by spec then title and keeps order stable across runs`; `returns [] for {}, [], null, a string and a truncated structure`; `isPlaywrightReport is false for malformed and true for a report with zero failures`; `strips ANSI colour codes from error messages`; `caps one error message at 4000 characters`.
- [ ] **Step 2: Run** `npx vitest run test/report.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** with defensive property access (a small `asArray` and `asString` helper, no zod needed).
- [ ] **Step 4: Run** the Step 2 command and `npx tsc`. Expected: PASS.
- [ ] **Step 5: Commit**

```bash
git add agent/lib/report.ts test/report.test.ts test/fixtures/report-failed.json test/fixtures/report-retry-pass.json test/fixtures/report-malformed.json
git commit -m "feat: defensive Playwright JSON report parser"
```

### Task 24: Triage rules and comment rendering

**Tier:** heavy
Contract other code parses: the triage comment marker and the data marker that `propose_fix` reads back to decide whether a failure qualifies for a fix.
**Lane:** A
**Depends on:** T23
**Role:** roles:tdd-implementer

**Files:**
- Create: `agent/lib/triage.ts`, `agent/lib/comment.ts`
- Test: `test/triage.test.ts`, `test/comment.test.ts`

**Interfaces:**
- Consumes: `Failure`, `Triage`, `TriageModelResult`, `Verdict` (T1).
- Produces: `applyTriageRules(failures: Failure[], modelResult: TriageModelResult): Triage[]` (index is 1-based over `failures`); `renderTriageComment(runId: string, triage: Triage[], opts?: { truncated?: number; fixMinConfidence?: number }): string` (default `fixMinConfidence` 0.7); `triageMarker(runId: string): string` returning `<!-- qa-agent:triage run=<id> -->`; `triageDataMarker(runId: string, triage: Triage[]): string` returning `<!-- qa-agent:triage-data run=<id> items=<index>:<verdict>:<confidence to 2 decimals>;... -->`; `parseTriageData(body: string, runId: string): Array<{ index: number; verdict: Verdict; confidence: number }>` (`[]` for a missing or malformed marker or another run id); `qualifiesForFix(item: { verdict: Verdict; confidence: number }, min: number): boolean` (true only for `test_bug` at or above `min`). Rules in order: `passedOnRetry` gives `flaky` with confidence 1; error text matching `ECONNREFUSED`, `ENOTFOUND`, `EAI_AGAIN` or `getaddrinfo` gives `environment` with confidence 1; otherwise the model verdict and its confidence stand only when `evidence` is a non-empty substring of `failure.error`, else `unknown` with confidence 0; a missing model item gives `unknown` with confidence 0. The rendered comment contains both markers.

- [ ] **Step 1: Write the failing tests.** `triage.test.ts`: `passed on retry is flaky even if the model says app_bug`; `ECONNREFUSED is environment`; `DNS errors are environment`; `a quote that is a substring keeps the model verdict`; `a quote not in the output becomes unknown`; `an empty quote becomes unknown`; `missing model item becomes unknown`; `rule-derived verdicts carry confidence 1 and unknown carries 0`; `a kept model verdict carries the model confidence`; `indexes are 1-based and follow input order`. `comment.test.ts`: `starts with the marker for the run`; `lists each failure numbered with verdict, spec, title and the quoted evidence`; `shows the fix hint "@qa-lead fix <n>" only for test_bug at or above fixMinConfidence (shown at exactly the threshold, hidden just below it, never for app_bug even at confidence 1, never for flaky, environment or unknown)`; `parseTriageData round-trips the markers of a rendered comment, returns [] for another run id and for a damaged marker`; `qualifiesForFix is true for test_bug 0.7 at min 0.7, false for test_bug 0.69, false for app_bug 1`; `escapes backticks and pipes in titles`; `notes how many failures were truncated`; `renders deterministically for the same input`.
- [ ] **Step 2: Run** `npx vitest run test/triage.test.ts test/comment.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** both files.
- [ ] **Step 4: Run** the Step 2 command and `npx tsc`. Expected: PASS.
- [ ] **Step 5: Commit**

```bash
git add agent/lib/triage.ts agent/lib/comment.ts test/triage.test.ts test/comment.test.ts
git commit -m "feat: triage verdict rules and idempotent PR comment rendering"
```

### Task 25: triage_run workflow tool

**Tier:** heavy
Writes live state to GitHub (the triage comment) from model output.
**Lane:** A
**Depends on:** T24, T3
**Role:** roles:tdd-implementer

**Files:**
- Create: `agent/tools/triage_run.ts`

**Interfaces:**
- Consumes: `parsePlaywrightJson`, `isPlaywrightReport` (T23); `applyTriageRules`, `renderTriageComment`, `triageMarker` (T24); `getPorts`, `getConfig`, `guard`, `TriageModelResultSchema` (T1, T3); subagent `failure-triager` (T26).
- Produces: tool `triage_run` with input `{ runId: string; pr: number }` returning `{ ok: true, triaged: number, comment: "created" | "updated" | "none" }` or `{ ok: false, error }`. Steps: `fetchReport` (port `getRunReport`), parse (no failures gives `comment: "none"` and no model call), truncate to `triageMaxFailures`, `ctx.agent("failure-triager").send(failures, { outputSchema: TriageModelResultSchema, signal: ctx.abortSignal })`, `applyTriageRules`, `upsertComment` step (renders with `fixMinConfidence: config.triageFixMinConfidence`; `findCommentByMarker` then `updateComment` or `createComment`).

- [ ] **Step 1: Implement** with each I/O call in a `"use step"` function wrapped in `guard`; validate `pr` and `runId` shape (`^[A-Za-z0-9_-]{1,40}$`) before any port call.
- [ ] **Step 2: Verify.** `npx tsc` clean and `npx eve build` succeeds. Behavior is pinned by the triage evals (T27) and the final live run.
- [ ] **Step 3: Commit**

```bash
git add agent/tools/triage_run.ts
git commit -m "feat: triage_run workflow tool"
```

### Task 26: failure-triager subagent

**Tier:** standard
Prompt-like Markdown: the triager instructions decide verdict quality, and the root note limits CI-turn replies.
**Lane:** B
**Depends on:** T5
**Role:** roles:tdd-implementer

**Files:**
- Create: `agent/subagents/failure-triager/agent.ts`, `agent/subagents/failure-triager/instructions.md`, `agent/instructions/30-triage.md`

**Interfaces:**
- Consumes: `MODELS.triager` (T5), `TriageModelResultSchema` (T1).
- Produces: subagent `failure-triager` (`tool: false`). Instructions: classify each failure as `app_bug | test_bug | flaky | environment | unknown`, quote evidence verbatim from the failure output, never invent a quote, and give a `confidence` from 0 to 1 per failure (at least 0.7 only when the output itself points at a stale selector or assertion in the test, never because the app looks wrong). `30-triage.md`: call `triage_run` for "why did run X fail"; on a CI-triggered turn reply with one line (the comment is the report).

- [ ] **Step 1: Write** the three files.
- [ ] **Step 2: Verify.** `npx tsc` clean and `npx eve build` succeeds.
- [ ] **Step 3: Commit**

```bash
git add agent/subagents/failure-triager agent/instructions/30-triage.md
git commit -m "feat: failure-triager subagent and triage routing note"
```

### Task 27: Triage evals

**Tier:** light
**Lane:** B
**Depends on:** T26, T6
**Role:** roles:tdd-implementer

**Files:**
- Create: `evals/triage.eval.ts`, `evals/fixtures/triage/runs/run-500/report.json`, `evals/fixtures/triage/runs/run-locator/report.json`, `evals/fixtures/triage/runs/run-retry/report.json`, `evals/fixtures/triage/runs/run-conn/report.json`, `evals/fixtures/triage/runs/run-many/report.json`, `evals/fixtures/triage/prs/101.json`

**Interfaces:**
- Consumes: `useScenario` (T6); `triage_run`, `failure-triager` (T25, T26); fixture port layout (Global Constraints).
- Produces: six cases: `500 from the API is app_bug` (error text `expected 200 got 500`); `locator not found after a renamed test id is test_bug`; `passed on retry is flaky`; `ECONNREFUSED is environment`; `a report with more failures than TRIAGE_MAX_FAILURES (set to 1) shows the truncation note in the comment`; `a rerun edits the existing comment` (two turns for the same run: recorded writes show one `createComment` then one `updateComment`). Each asserts `t.calledTool("triage_run")` and the verdict through the recorded writes body; the `app_bug` case also asserts the comment body does not contain `@qa-lead fix`.

- [ ] **Step 1: Probe.** Confirm the env change from `useScenario` is visible to workflow step functions in the in-process server (same probe as T21); if not, point `QA_AGENT_FIXTURES` once in `evals.config.ts setup` at one directory that holds every run id, and drop the `TRIAGE_MAX_FAILURES` case. The evidence-quote rule is pinned by `test/triage.test.ts` (T24), since a live model cannot be forced to invent a quote. Record the outcome in the commit body.
- [ ] **Step 2: Write** the eval and fixtures (synthetic reports with the real nesting).
- [ ] **Step 3: Verify.** `npx tsc` clean; `npx eve eval --list` lists the six cases. No live run.
- [ ] **Step 4: Commit**

```bash
git add evals/triage.eval.ts evals/fixtures/triage
git commit -m "test: triage evals on the fixture port"
```

### Task 28: GitHub channel and CI event handling

**Tier:** heavy
Security: webhook intake and the authentication of every turn it starts.
**Lane:** C
**Depends on:** T1
**Role:** roles:tdd-implementer

**Files:**
- Create: `agent/lib/ci-event.ts`, `agent/channels/github.ts`
- Test: `test/ci-event.test.ts`

**Interfaces:**
- Consumes: `githubChannel`, `defaultGitHubAuth` from `eve/channels/github`; `getConfig` (T1).
- Produces: `ciTurnFor(run: { workflowName: string; conclusion: string | null; pullRequests: Array<{ number: number }>; workflowRunId: number; headSha: string }, cfg: { ciWorkflowName: string }): { prompt: string; context: string[] } | null` (non-null only when the workflow name equals `ciWorkflowName`, `conclusion` is `failure` and there is at least one PR; the prompt tells the root to call `triage_run` with the run id and the first PR number; `context` is plain strings); `agent/channels/github.ts` default `githubChannel({ botName: "qa-lead", onComment, onWorkflowRun })`, where `onComment` starts a turn for `@qa-lead` comments using `defaultGitHubAuth(ctx)` and `onWorkflowRun` uses `ciTurnFor`.

- [ ] **Step 1: Probe.** Read `node_modules/eve/dist/src/channels/github/inbound-types.d.ts` (`GitHubCiEvent`, `GitHubWorkflowRunEvent`): confirm the field that carries the workflow name, the exact `onWorkflowRun(ctx, run)` and `onComment` signatures and return shape, and whether a reply can be suppressed per delivery. Map the confirmed field into `ciTurnFor`'s `workflowName` input in the channel. If the workflow name is not on the event, `ciTurnFor` receives it from a `workflow_run.name` lookup through `callGitHubApi` inside the handler; record the choice in the commit body. If per-delivery reply suppression is not available, rely on the one-line reply rule in `30-triage.md` (already written in T26).
- [ ] **Step 2: Write the failing tests.** `test/ci-event.test.ts`: `failure of the configured workflow with a PR starts a turn naming triage_run, the run id and the PR`; `success returns null`; `cancelled and null conclusion return null`; `another workflow name returns null`; `no pull request returns null`; `a custom ciWorkflowName is honoured`; `context is an array of strings and contains the head sha`.
- [ ] **Step 3: Run** `npx vitest run test/ci-event.test.ts`. Expected: FAIL.
- [ ] **Step 4: Implement** both files per the probe result.
- [ ] **Step 5: Run** the Step 3 command, `npx tsc` and `npx eve build`. Expected: PASS; build lists the GitHub channel.
- [ ] **Step 6: Commit**

```bash
git add agent/lib/ci-event.ts agent/channels/github.ts test/ci-event.test.ts
git commit -m "feat: GitHub channel starting triage turns from failed Playwright runs"
```

### Task 29: Phase 5 milestone

**Tier:** light
**Lane:** D
**Depends on:** T25, T27, T28
**Role:** coordinator

- [ ] **Step 1:** Run the phase check commands. Expected: unit tests pass, tsc clean, `eve eval --list` lists `triage`.
- [ ] **Step 2:** Run `npx eve build`. Expected: succeeds. No commit.

---

## Phase 6: Production watch
**Slice:** S5
**Branch:** qa-agent/06-prod-watch
**Parent:** P2
**PR title:** feat: prod_sweep tool, prod-watcher subagent and hourly schedule
**Stands alone because:** it adds the pluggable error source, fingerprint dedupe, the Sonnet watcher and the hourly schedule, and skips cleanly when no source is configured.
**Phase check:** `npx vitest run test/error-source.test.ts test/sweep.test.ts` → all pass; `npx tsc` clean; `npx eve eval --list` lists `sweep`
**Validate:** none

### Task 30: Error source

**Tier:** heavy
Security: fetches from an operator-configured URL with a bearer token and parses untrusted JSON.
**Lane:** A
**Depends on:** T1
**Role:** roles:tdd-implementer

**Files:**
- Create: `agent/lib/error-source.ts`
- Test: `test/error-source.test.ts`

**Interfaces:**
- Consumes: `ErrorSource`, `ErrorEvent`, `Config["errorSource"]` (T1).
- Produces: `fixtureSource(path: string): ErrorSource`; `httpJsonSource(url: string, token?: string, fetchImpl?: typeof fetch): ErrorSource` (GET `<url>?since=<iso>`, `Authorization: Bearer` only when a token is set, `redirect: "error"`, 10 s timeout); `createErrorSource(cfg: Config["errorSource"]): ErrorSource | null` (null when unset); `sanitizeEvents(raw: unknown, max: number): ErrorEvent[]` (drops entries without string `id`, `at`, `message`; dedupes by `id`; clamps `count` to an integer from 1 to 1_000_000 and treats NaN or negative as 1; keeps the newest `max`). The ErrorEvent contract is the one in T1.

- [ ] **Step 1: Write the failing tests.** `createErrorSource(null) is null`; `fixtureSource reads a JSON file and sanitizes`; `httpJsonSource sends the since query and the bearer header`; `no Authorization header without a token`; `non-2xx throws an Error with the status and no token in the message`; `a redirect response is an error`; `sanitizeEvents drops malformed entries, dedupes by id, clamps negative, NaN and huge counts`; `sanitizeEvents keeps only the newest max events from a 5000-event list`; `a body that is not an array yields []`.
- [ ] **Step 2: Run** `npx vitest run test/error-source.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** the four functions.
- [ ] **Step 4: Run** the Step 2 command and `npx tsc`. Expected: PASS.
- [ ] **Step 5: Commit**

```bash
git add agent/lib/error-source.ts test/error-source.test.ts
git commit -m "feat: pluggable error source with sanitized events"
```

### Task 31: Fingerprints and sweep rules

**Tier:** heavy
Contract other code parses: the `qa-agent:fp` marker in issue bodies, read back by every later sweep to dedupe.
**Lane:** A
**Depends on:** T30
**Role:** roles:tdd-implementer

**Files:**
- Create: `agent/lib/fingerprint.ts`, `agent/lib/sweep.ts`
- Test: `test/sweep.test.ts`

**Interfaces:**
- Consumes: `ErrorEvent`, `Cluster`, `Severity`, `WatcherResult`, `ErrorSource`, `Config` (T1, types only).
- Produces: `fingerprint(e: Pick<ErrorEvent, "message" | "stack">): string` (sha256 hex of the normalized message, with numbers, uuids, hex runs and quoted values replaced by placeholders, plus the first stack frame outside `node_modules`); `fpMarker(hash: string, count?: number): string` returning `<!-- qa-agent:fp=<hash> count=<n> -->`; `parseFpMarkers(body: string): Array<{ hash: string; count: number }>`; `meetsSeverity(s: Severity, min: Severity): boolean`; `planSweep(clusters: Cluster[], events: ErrorEvent[], openIssues: Array<{ number: number; body: string }>, cfg: { sweepMinSeverity: Severity; sweepGrowthFactor: number }): { open: Array<{ cluster: Cluster; hash: string; count: number }>; grow: Array<{ issue: number; hash: string; from: number; to: number }>; skipped: number }`; `renderIssue(c: Cluster, hash: string, count: number): { title: string; body: string }`; `sweepDisabledReason(cfg: { errorSource: Config["errorSource"] }, ports: { errors: ErrorSource | null }): string | null` (returns `"no source configured"` when `ports.errors` is null and `cfg.errorSource` is null, else null). A cluster's hash is the fingerprint of its member event with the highest `count`, and its count is the sum of its members' counts.

- [ ] **Step 1: Write the failing tests.** `fingerprint is stable when numbers, ids and quoted values change`; `fingerprint differs for different messages`; `fingerprint differs for a different top app frame`; `a known fingerprint in an open issue is never opened again`; `count growth at or above the factor grows the issue, below it does not`; `low severity is skipped when min is high`; `critical opens even when min is high`; `renderIssue embeds the fp marker with the count`; `parseFpMarkers ignores malformed markers`; `a cluster whose members have no events is skipped`; `sweepDisabledReason gives "no source configured" for getConfig({}) with ports.errors null (ERROR_SOURCE unset), null when ports.errors is a source, and null when ERROR_SOURCE is configured`.
- [ ] **Step 2: Run** `npx vitest run test/sweep.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** both files; `planSweep` is pure.
- [ ] **Step 4: Run** the Step 2 command and `npx tsc`. Expected: PASS.
- [ ] **Step 5: Commit**

```bash
git add agent/lib/fingerprint.ts agent/lib/sweep.ts test/sweep.test.ts
git commit -m "feat: error fingerprints, dedupe and sweep planning"
```

### Task 32: prod_sweep workflow tool

**Tier:** heavy
Writes live state to GitHub (issues and comments) from model output.
**Lane:** A
**Depends on:** T31, T3
**Role:** roles:tdd-implementer

**Files:**
- Create: `agent/tools/prod_sweep.ts`

**Interfaces:**
- Consumes: `createErrorSource` (T30); `planSweep`, `renderIssue`, `fpMarker`, `sweepDisabledReason` (T31); `getPorts`, `getConfig`, `guard`, `WatcherResultSchema` (T1, T3); subagent `prod-watcher` (T33).
- Produces: tool `prod_sweep` with input `{}` returning `{ ok: true, skipped: <reason> }` when `sweepDisabledReason(config, ports)` returns a reason (the tool contains no skip logic of its own; the source used otherwise is `ports.errors ?? createErrorSource(config.errorSource)`), otherwise `{ ok: true, opened: number, commented: number, skipped: number }` or `{ ok: false, error }`. Steps: fetch events since one hour before the step's own clock reading, `ctx.agent("prod-watcher").send(events, { outputSchema: WatcherResultSchema, signal: ctx.abortSignal })`, `listOpenIssues("qa-agent")`, `planSweep`, then per item `createIssue` (label `qa-agent`) or `updateIssueBody` plus `commentIssue`.

- [ ] **Step 1: Implement** with every I/O call in a `"use step"` function wrapped in `guard`; no model call when there are no events.
- [ ] **Step 2: Verify.** `npx tsc` clean and `npx eve build` succeeds. Behavior is pinned by the sweep evals (T34).
- [ ] **Step 3: Commit**

```bash
git add agent/tools/prod_sweep.ts
git commit -m "feat: prod_sweep workflow tool"
```

### Task 33: prod-watcher subagent and schedule

**Tier:** standard
Prompt-like Markdown: the watcher instructions and the schedule prompt drive an unattended hourly job.
**Lane:** B
**Depends on:** T5
**Role:** roles:tdd-implementer

**Files:**
- Create: `agent/subagents/prod-watcher/agent.ts`, `agent/subagents/prod-watcher/instructions.md`, `agent/schedules/prod-sweep.md`, `agent/instructions/40-prod-watch.md`

**Interfaces:**
- Consumes: `MODELS.watcher` (T5), `WatcherResultSchema` (T1).
- Produces: subagent `prod-watcher` (`tool: false`) that clusters events by likely cause and returns `{clusters:[{memberIds,title,severity,hypothesis}]}` with `severity` in `critical | high | low`; schedule file with frontmatter `cron: "0 * * * *"` and the one-line prompt "call prod_sweep and nothing else"; `40-prod-watch.md` routes "check production errors" to `prod_sweep`.

- [ ] **Step 1: Write** the four files.
- [ ] **Step 2: Verify.** `npx tsc` clean, `npx eve build` succeeds and lists the schedule.
- [ ] **Step 3: Commit**

```bash
git add agent/subagents/prod-watcher agent/schedules/prod-sweep.md agent/instructions/40-prod-watch.md
git commit -m "feat: prod-watcher subagent and hourly sweep schedule"
```

### Task 34: Sweep evals

**Tier:** light
**Lane:** B
**Depends on:** T33, T6
**Role:** roles:tdd-implementer

**Files:**
- Create: `evals/sweep.eval.ts`, `evals/fixtures/sweep-new/errors/events.json`, `evals/fixtures/sweep-known/errors/events.json`, `evals/fixtures/sweep-low/errors/events.json`

**Interfaces:**
- Consumes: `useScenario` (T6); `prod_sweep`, `prod-watcher` (T32, T33); `fingerprint` and `fpMarker` (T31), used by the eval itself to write `issues.json` into the scenario dir before the turn (so the known-issue marker always matches the fixture event).
- Produces: three cases: `a new critical cluster opens one issue` (recorded writes hold one `createIssue`); `a known fingerprint opens none and comments when the count grew past the factor` (one `updateIssueBody` and one `commentIssue`, zero `createIssue`); `a low severity cluster opens none`. No subagent is stubbed: the fixture events are unambiguous (a payment failure with count 900 for critical, a deprecation warning with count 3 for low). If the env-visibility probe of T21 failed, apply the same fallback here.

- [ ] **Step 1: Write** the eval and fixtures (synthetic events, no real routes or hosts).
- [ ] **Step 2: Verify.** `npx tsc` clean; `npx eve eval --list` lists the three cases. No live run.
- [ ] **Step 3: Commit**

```bash
git add evals/sweep.eval.ts evals/fixtures/sweep-new evals/fixtures/sweep-known evals/fixtures/sweep-low
git commit -m "test: production sweep evals on the fixture port"
```

### Task 35: Phase 6 milestone

**Tier:** light
**Lane:** C
**Depends on:** T32, T34
**Role:** coordinator

- [ ] **Step 1:** Run the phase check commands. Expected: unit tests pass, tsc clean, `eve eval --list` lists `sweep`.
- [ ] **Step 2:** Run `npx eve build`. Expected: succeeds and lists `prod-sweep`. No commit.

---

## Phase 7: Test fixer
**Slice:** S6
**Branch:** qa-agent/07-fixer
**Parent:** P5
**PR title:** feat: propose_fix tool and sandboxed test-fixer subagent
**Stands alone because:** it adds the permission-gated `propose_fix` tool and the fixer subagent with its own sandbox, path-guarded tools and run cap, building on the triage numbering and report parser of the previous slice.
**Phase check:** `npx vitest run test/fixer-guard.test.ts test/fixer-tools.test.ts test/fixer-proof.test.ts test/fix.test.ts test/test-fixer-config.test.ts` → all pass; `npx tsc` clean; `npx eve eval --list` lists `fixer`
**Validate:** none

### Task 36: Fixer path guard and tool logic

**Tier:** heavy
Security: sandbox path guard and the cap on spec runs.
**Lane:** A
**Depends on:** T1
**Role:** roles:tdd-implementer

**Files:**
- Create: `agent/lib/fixer-guard.ts`, `agent/lib/fixer-tools.ts`, `agent/lib/fixer-proof.ts`
- Test: `test/fixer-guard.test.ts`, `test/fixer-tools.test.ts`, `test/fixer-proof.test.ts`

**Interfaces:**
- Consumes: `guard` (T1).
- Produces: `resolveInRepo(p: string, root?: string): string | null` (POSIX-normalizes; relative paths resolve against `root` default `/work/repo`; returns null for paths that leave the root, for a sibling prefix such as `/work/repository`, for NUL bytes, and for empty input); `interface SandboxLike { readTextFile(a:{path:string}): Promise<string>; writeTextFile(a:{path:string; content:string}): Promise<void>; run(a:{command:string}): Promise<{exitCode:number; stdout:string; stderr:string}> }`; `createRunLimiter(max: number, state: { get(): number; set(n: number): void }): { take(): boolean }`; `captureDiff(sandbox: SandboxLike): Promise<string>` (the single diff helper: runs `git add -N . && git diff` in the repo, so files the fixer created are included; used by both `runSpec` and `runDiff`); pure functions `runReadFile`, `runWriteFile`, `runSpec`, `runDiff`, `runPrepareCheckout` each taking `(input, sandbox: SandboxLike, deps)` and returning `{ ok: true, ... } | { ok: false, error }`. `runSpec` builds the command from a validated spec path (must end `.spec.ts`, no shell metacharacters, resolved with `resolveInRepo`), is refused after `max` calls, and after the run calls `captureDiff` and returns `{ ok: true, passed: boolean, exitCode: number, output: string, proof: FixProof | null }`: `passed` is true only for exit code 0 and `proof` is `signProof({ spec, exitCode, diffHash: sha256(diff) }, deps.proofSecret)` (null when no secret is configured). `fixer-proof.ts` exports `sha256Hex(text: string): string`, `signProof(i: { spec: string; exitCode: number; diffHash: string }, secret: string): FixProof` (HMAC-SHA256 over `spec\0exitCode\0diffHash`) and `verifyProof(proof: FixProof | null, patch: string, secret: string | null): { ok: true } | { ok: false; error: string }`: it fails closed for a null proof, a null or empty secret, a bad mac (constant-time compare), an exit code other than 0, and a `diffHash` that is not `sha256Hex(patch)`, so a patch edited after the passing run is rejected. This is how `propose_fix` learns that the spec really passed: a workflow tool cannot read a subagent's session state, so the verifiable result travels in the fixer's output and is re-checked in code, never trusted from model text. `runPrepareCheckout` takes `{ repoUrl, sha }`, validates `https` URL and a 7 to 40 hex sha, uses `FIXER_GIT_TOKEN` through git config for the command only and never echoes it into output.

- [ ] **Step 1: Write the failing tests.** `fixer-guard.test.ts`: `accepts a relative path inside the repo`; `rejects ../ escapes, absolute paths outside, /work/repository, encoded NUL and empty`; `accepts /work/repo itself and nested files`; `normalizes dot segments before checking`. `fixer-tools.test.ts` with a fake sandbox: `write_file outside the repo returns ok false and writes nothing`; `read_file outside the repo returns ok false`; `run_spec refuses the 4th call with ok false`; `run_spec rejects a path with a semicolon or a non-spec extension`; `run_spec returns passed true only for exit code 0, with a proof whose diffHash is the sha256 of the `captureDiff` output taken after the run`; `run_spec without a proof secret returns proof null`; `prepare_checkout rejects a non-https url and a short sha`; `prepare_checkout output and errors never contain the token`; `diff returns the sandbox git diff output`; `a file created by the fixer (untracked) appears in the diff output and changes the diffHash of the proof`; `runSpec and runDiff call the same captureDiff (same command string)`. `fixer-proof.test.ts`: `a signed proof verifies against its patch`; `verifyProof rejects a null proof, a null secret and an empty secret`; `a changed exit code, spec, diffHash or mac is rejected`; `a patch edited after signing is rejected`; `a proof signed with another secret is rejected`; `exit code 1 is rejected even with a valid mac`.
- [ ] **Step 2: Run** `npx vitest run test/fixer-guard.test.ts test/fixer-tools.test.ts test/fixer-proof.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** the three files (`fixer-guard.ts`, `fixer-tools.ts`, `fixer-proof.ts`).
- [ ] **Step 4: Run** the Step 2 command and `npx tsc`. Expected: PASS.
- [ ] **Step 5: Commit**

```bash
git add agent/lib/fixer-guard.ts agent/lib/fixer-tools.ts agent/lib/fixer-proof.ts test/fixer-guard.test.ts test/fixer-tools.test.ts test/fixer-proof.test.ts
git commit -m "feat: fixer path guard, run cap and sandbox tool logic"
```

### Task 37: test-fixer subagent and sandbox

**Tier:** heavy
Security: sandbox environment (checkout, git token, network), the fixer prompt that edits code, and the rule that the model can never reach this agent directly.
**Lane:** A
**Depends on:** T5
**Role:** roles:tdd-implementer
Lane note: T38 discovers its tools under this subagent's folder, so T37 lands before T38; lane A runs in numeric order T36, T37, T38, T39, T40.

**Files:**
- Create: `agent/subagents/test-fixer/agent.ts`, `agent/subagents/test-fixer/instructions.md`, `agent/subagents/test-fixer/sandbox/sandbox.ts`, `agent/instructions/50-fix.md`
- Test: `test/test-fixer-config.test.ts`

**Interfaces:**
- Consumes: `MODELS.fixer` (T5), `FixResultSchema` (T1); `DefaultSandbox`, `defineSandbox` from `eve/sandbox`.
- Produces: subagent `test-fixer` (`tool: false`, own sandbox with `DefaultSandbox.environment({ prepare })` installing Node tooling only; the repo is cloned by `prepare_checkout`, not at image build). Instructions: edit specs and page objects only, never application source or workflow files; run the single failing spec at most three times; return `{ok, patch, summary, proof}` where `patch` is the `diff` tool output verbatim and `proof` is copied verbatim from the last `run_spec` result (never written by the model; the tool re-verifies it); `agent.ts` sets `tool: false` and `defaultTools: false`, so the lead model cannot call the fixer or any built-in shell tool of it, and only `propose_fix` reaches it through `ctx.agent`. `50-fix.md` routes "fix <n>" comments to `propose_fix` with the run id from the triage comment marker and states the agent never merges.

- [ ] **Step 1: Probe.** Read `node_modules/eve/docs/sandbox/index.mdx` and the subagent sandbox section: confirm a subagent `sandbox/sandbox.ts` is discovered and isolated from the root's. Note the confirmed shape in the commit body.
- [ ] **Step 2: Write the failing test.** `test/test-fixer-config.test.ts` reads `agent/subagents/test-fixer/agent.ts` as text: `test-fixer sets tool: false`; `test-fixer sets defaultTools: false`; `no file under agent/tools/ is named test-fixer`; `instructions.md tells the model to copy the proof verbatim and never to edit application source`. Run `npx vitest run test/test-fixer-config.test.ts`. Expected: FAIL.
- [ ] **Step 3: Write** the four files.
- [ ] **Step 4: Verify.** The Step 2 command passes, `npx tsc` is clean and `npx eve build` succeeds with the subagent and its sandbox listed. (Its five tools arrive in T38; no check here depends on them.)
- [ ] **Step 5: Commit**

```bash
git add agent/subagents/test-fixer/agent.ts agent/subagents/test-fixer/instructions.md agent/subagents/test-fixer/sandbox agent/instructions/50-fix.md test/test-fixer-config.test.ts
git commit -m "feat: test-fixer subagent with its own sandbox"
```

### Task 38: test-fixer tool wrappers

**Tier:** heavy
Security: the wrappers are the only place the path guard and run cap reach the sandbox; a wiring mistake bypasses them.
**Lane:** A
**Depends on:** T36, T37
**Role:** roles:tdd-implementer

**Files:**
- Create: `agent/subagents/test-fixer/tools/prepare_checkout.ts`, `agent/subagents/test-fixer/tools/read_file.ts`, `agent/subagents/test-fixer/tools/write_file.ts`, `agent/subagents/test-fixer/tools/run_spec.ts`, `agent/subagents/test-fixer/tools/diff.ts`

**Interfaces:**
- Consumes: `defineTool` from `eve/tools`; `defineState` from `eve/context`; the pure functions and `createRunLimiter` (T36); `getConfig` (T1).
- Produces: five tools named as the files. Each passes `ctx.getSandbox()` to the matching pure function; `run_spec` wires the limiter to `defineState("fixer-run-spec-count", 0)` with the cap from `getConfig().fixerMaxSpecRuns`, passes `deps.proofSecret` from `getConfig().fixerProofSecret`; every tool returns the pure function result unchanged. `propose_fix` relies on the signed proof in the fixer's output (T36), not on session state.

- [ ] **Step 1: Probe.** Read `node_modules/eve/docs/concepts/state.md` and `docs/subagents/index.mdx`: confirm `defineState` works in an ordinary tool inside a subagent and is fresh per subagent session, and that `ctx.getSandbox()` resolves the subagent's own sandbox. If a workflow tool turns out to be able to read the subagent's session state, still keep the proof check (it is stronger). If state is unavailable there, keep the counter in the sandbox filesystem (`/work/.run-count`) through `SandboxLike` and say so in the commit body.
- [ ] **Step 2: Implement** the five thin wrappers.
- [ ] **Step 3: Verify.** `npx tsc` clean and `npx eve build` succeeds listing the five subagent tools. Guard behavior is pinned by `test/fixer-tools.test.ts` (T36).
- [ ] **Step 4: Commit**

```bash
git add agent/subagents/test-fixer/tools
git commit -m "feat: test-fixer sandbox tool wrappers over the guarded logic"
```

### Task 39: propose_fix workflow tool

**Tier:** heavy
Security: permission check on the requester and branch names built from external input.
**Lane:** A
**Depends on:** T38, T37, T23, T24
**Role:** roles:tdd-implementer

**Files:**
- Create: `agent/lib/fix.ts`, `agent/tools/propose_fix.ts`
- Modify: `agent/channels/github.ts` (only if the Step 1 probe finds no verified caller in the workflow ctx)
- Test: `test/fix.test.ts`

**Interfaces:**
- Consumes: `parsePlaywrightJson` (T23); `triageMarker`, `parseTriageData`, `qualifiesForFix` (T24); `verifyProof`, `sha256Hex` (T36); `getPorts`, `getConfig`, `guard`, `FixResultSchema` (T1, T3); `parsePatch` from `diff`; subagent `test-fixer` (T37).
- Produces: `fix.ts`: `isWriter(p: "admin" | "write" | "read" | "none"): boolean`; `requesterLogin(auth: { authenticator?: string; subject?: string } | null | undefined): string | null` (the subject only for `authenticator === "github-webhook"` with a non-empty string subject, else null); `authorizeRequester(auth, getPermission: (login: string) => Promise<"admin" | "write" | "read" | "none">): Promise<{ ok: true; login: string } | { ok: false; error: "not allowed" }>` (null login is refused without calling `getPermission`; a non-writer permission is refused); `fixPreflight(data: ReturnType<typeof parseTriageData>, n: number, min: number): { ok: true } | { ok: false; error: string }`; `fixBranchName(runId: string, n: number): string | null` (`qa-agent/fix-<run>-<n>`, only when `runId` matches `^[A-Za-z0-9_-]{1,40}$` and `n` is a positive integer, else null); `renderFixPr(f: Failure, r: FixResult, runId: string, n: number): { title: string; body: string }`; `normalizeSpecPath(p: string, appRoot: string): string` (strips a leading `./` and a leading `<appRoot>/`, and adds the `tests/` prefix when it is missing, so `examples/demo-app/tests/a.spec.ts`, `tests/a.spec.ts` and the Playwright report form `a.spec.ts` all become `tests/a.spec.ts`); `fixGate(r: FixResult, secret: string | null, expect: { spec: string; appRoot: string }): { ok: true } | { ok: false; error: string }`. It refuses, in this order: `r.ok === false`; an empty patch; a proof that does not verify (`verifyProof(r.proof, r.patch, secret)`); a proof whose `spec` differs from `expect.spec` after `normalizeSpecPath` on both (a pass for another spec proves nothing about this failure); and any patch that touches a path outside `<appRoot>/tests/`. The patch is parsed with `parsePatch` from `diff`; the old and new file name of every file header are taken without the `a/` and `b/` prefixes (`/dev/null` is ignored), and a path with a `..` segment, a backslash, a leading `/`, a rename out of `tests/`, an unparsable patch or a patch with no file header is refused. That blocks `.github/`, application source and package files even when the fixer's own guard is bypassed. Tool `propose_fix`, input `{ runId: string; n: number; pr: number }`: step 1 calls `authorizeRequester(ctx.session.auth.current, getPermission)`: the requester login is `ctx.session.auth.current?.subject`, and only when `authenticator === "github-webhook"` (`defaultGitHubAuth` sets `principalId: "github:<numeric id>"`, which is not a login, and puts the login in `subject`; see `node_modules/eve/dist/src/channels/github/defaults.d.ts`); any other authenticator, a missing identity or an empty subject returns `{ ok: false, error: "not allowed" }` before `getPermission` is called; the login is never read from tool input or model text; a non-writer returns `{ ok: false, error: "not allowed" }` before any other call; then `getPullRequest(pr)` (the port throws `GitHubPortError` "fork PRs not supported" for a fork head, which the tool turns into `{ ok: false, error }`), the triage comment through `findCommentByMarker(pr, triageMarker(runId))` and `parseTriageData`: a failure `n` that is missing from the data or does not satisfy `qualifiesForFix(item, config.triageFixMinConfidence)` returns `{ ok: false, error: "failure does not qualify for an automatic fix" }` before any model call (an `app_bug` is never fixed by editing a test); then `getRunReport`, the n-th failure, `ctx.agent("test-fixer").send(<failure, repo url, head sha>, { outputSchema: FixResultSchema, signal: ctx.abortSignal })`; only when `fixGate(result, config.fixerProofSecret, { spec: <failure n spec>, appRoot: config.appRoot })` is ok does it call `createDraftPr({ base: headRef, branch, patch, ... })`; otherwise `{ ok: true, opened: false, summary }` (the summary says why: no proof, spec still failing, proof for another spec, patch changed after the run, patch outside the tests folder).

- [ ] **Step 1: Probe.** Confirm in `node_modules/eve/dist/src/channels/github/defaults.d.ts` and the workflow tool context d.ts that `ctx.session.auth.current` is reachable from a workflow tool and carries `{ authenticator: "github-webhook", principalId: "github:<id>", subject: <login> }` on a GitHub turn. The login must never come from model input. If the workflow ctx exposes no verified caller, make `agent/channels/github.ts` (T28, same chain) check `getPermission` before it starts a turn whose comment text matches `fix <n>`, and have the tool read the checked result from the turn context; record the choice in the commit body.
- [ ] **Step 2: Write the failing tests.** `test/fix.test.ts`: `isWriter is true for admin and write only`; `an identity {authenticator: "github-webhook", principalId: "github:1", subject: "alice"} makes getPermission receive "alice"`; `a non-github authenticator (for example qa-agent-bearer or local-dev), a missing identity and an empty subject are refused with not allowed and getPermission is never called`; `a github-webhook identity whose permission is read is refused`; `fixBranchName builds qa-agent/fix-run42-2`; `fixBranchName rejects slashes, dots, spaces, empty and 41-character run ids`; `fixBranchName rejects n of 0, -1, 1.5 and NaN`; `renderFixPr names the spec, the failure title and the run and states the fix is a proposal`; `normalizeSpecPath maps examples/demo-app/tests/a.spec.ts, ./tests/a.spec.ts, tests/a.spec.ts and a.spec.ts to tests/a.spec.ts`; `fixGate accepts a result whose proof verifies against its patch, whose spec matches and whose patch only touches a tests file`; `fixGate refuses a null proof, an unset secret, a proof for exit code 1, a patch changed after the proof and an empty patch`; `proof for another spec is rejected (valid mac, spec b.spec.ts, failure n is a.spec.ts)`; `a patch touching .github/workflows/x.yml, examples/demo-app/src/cart/cart.mjs or package.json is rejected even with a valid proof`; `a patch that also adds a new file under examples/demo-app/tests/ is accepted when every path is under tests/`; `a path with .. or a rename from tests/ to src/ is rejected`; `a patch that parsePatch cannot read, or with no file header, is rejected`; `a tool-level case with the fixture port: a failure the triage data marks app_bug, or whose confidence is under TRIAGE_FIX_MIN_CONFIDENCE, is refused before the model is called` (a pure helper `fixPreflight(data, n, min)` returns the refusal, so this runs without eve).
- [ ] **Step 3: Run** `npx vitest run test/fix.test.ts`. Expected: FAIL.
- [ ] **Step 4: Implement** `fix.ts` and the tool (every I/O call in a `"use step"` function wrapped in `guard`).
- [ ] **Step 5: Run** the Step 3 command, `npx tsc` and `npx eve build`. Expected: PASS.
- [ ] **Step 6: Commit**

```bash
git add agent/lib/fix.ts agent/tools/propose_fix.ts agent/channels/github.ts test/fix.test.ts
git commit -m "feat: propose_fix tool gated on write permission"
```

### Task 40: Fixer evals

**Tier:** light
**Lane:** A
**Depends on:** T37, T39, T6
**Role:** roles:tdd-implementer

**Files:**
- Modify: `evals/lib/fixtures.ts` (adds `githubRequester`), `evals/evals.config.ts` (only when the probe finds `targetAuth` is global)
- Create: `evals/fixer.eval.ts`, `evals/fixtures/fixer-denied/permissions.json`, `evals/fixtures/fixer-denied/runs/run-fix/report.json`, `evals/fixtures/fixer-denied/prs/101.json`, `evals/fixtures/fixer-failed/permissions.json`, `evals/fixtures/fixer-failed/runs/run-fix/report.json`, `evals/fixtures/fixer-failed/prs/101.json`, `evals/fixtures/fixer-appbug/permissions.json`, `evals/fixtures/fixer-appbug/runs/run-fix/report.json`, `evals/fixtures/fixer-appbug/prs/101.json`, `evals/fixtures/fixer-ok/permissions.json`, `evals/fixtures/fixer-ok/runs/run-fix/report.json`, `evals/fixtures/fixer-ok/prs/101.json`

**Interfaces:**
- Consumes: `useScenario` (T6); `propose_fix` (T39); the five `test-fixer/*` tool names (T38); `signProof`, `sha256Hex` (T36) to build canned proofs. Every scenario sets `FIXER_PROOF_SECRET=eval-secret` through `useScenario` env, and every PR fixture carries a triage comment whose data marker lists failure 1 (`test_bug:0.90` for ok, failed and denied, `app_bug:0.90` for the app-bug case). Permissions fixtures name the requester explicitly so a wrong principal field cannot pass by luck: the eval runs the turn as an identity whose `authenticator` is `"github-webhook"`, `principalId` is `"github:1"` (not a login) and `subject` is `"eval-requester"`, and the denied case's `permissions.json` is `{ "default": "write", "eval-requester": "read" }` (a tool that read the wrong field would fall to `default` and open a PR, failing the case), while the other cases use `{ "default": "read", "eval-requester": "write" }` (a wrong field would be denied and fail them). The assertion path is the one T39 reads, `ctx.session.auth.current?.subject` under `authenticator === "github-webhook"`: a tool that read `principalId` (`github:1`) would look up a non-login, fall to `default` and fail both kinds of case.
- Produces: four cases: `a requester without write permission gets not allowed and no PR` (recorded writes empty); `a failure the triage comment marks app_bug is refused and no PR is opened`; `a spec that still fails (canned proof for exit code 1) opens no PR`; `a passing spec with a valid proof records one draft PR on a qa-agent/fix- branch against the PR head`. All five fixer tools are stubbed (`test-fixer/prepare_checkout`, `read_file`, `write_file`, `run_spec`, `diff`) with canned responses; the canned `diff` patch hashes to the proof's `diffHash`; the fix tool is not stubbed.

- [ ] **Step 1: Probe and write.** Find how an eval sets the caller identity (per-eval auth, or `targetAuth` in `evals.config.ts`) and run the fixer evals with that identity. The identity is the `localDev()` result spread with `authenticator`, `principalId` and `subject` overridden (so it keeps `allowToolStubs`), built by a helper `githubRequester(login)` in `evals/lib/fixtures.ts` and used only as an eval target identity: the runtime `agent/channels/eve.ts` still grants stubs to `localDev()` alone. If `targetAuth` can only be set globally, set it in `evals/evals.config.ts` (created by T6 in an earlier phase; list it under Modify). Then write the eval and fixtures.
- [ ] **Step 2: Verify.** `npx tsc` clean; `npx eve eval --list` lists the four cases. No live run.
- [ ] **Step 3: Commit**

```bash
git add evals/lib/fixtures.ts evals/evals.config.ts evals/fixer.eval.ts evals/fixtures/fixer-denied evals/fixtures/fixer-failed evals/fixtures/fixer-appbug evals/fixtures/fixer-ok
git commit -m "test: fixer evals with stubbed sandbox tools"
```

### Task 41: Phase 7 milestone

**Tier:** light
**Lane:** C
**Depends on:** T39, T40
**Role:** coordinator

- [ ] **Step 1:** Run the phase check commands. Expected: unit tests pass, tsc clean, `eve eval --list` lists `fixer`.
- [ ] **Step 2:** Run `npx eve build`. Expected: succeeds. No commit.

---

## Phase 8: Template, docs and CI
**Slice:** S7
**Branch:** qa-agent/08-template-docs
**Parent:** P4, P6, P7
**PR title:** docs: template documentation, eval and leak-scan workflows
**Stands alone because:** it joins every capability into a publishable template with docs, the license, an env example pinned to the config, an in-process eval workflow and a leak scan, and ends with the one live eval run.
**Phase check:** `npx eve eval --list` lists `routing`; `npx vitest run test/docs-hygiene.test.ts test/env-example.test.ts test/evals-workflow.test.ts test/leak-scan.test.ts` → all pass; `npx tsc` clean
**Validate:** none

### Task 42: Routing eval

**Tier:** light
**Lane:** A
**Depends on:** T19, T25, T39, T6
**Role:** roles:tdd-implementer

**Files:**
- Create: `evals/routing.eval.ts`

**Interfaces:**
- Consumes: `defineEval` from `eve/evals`; the tool names `select_tests` (T19), `triage_run` (T25), `propose_fix` (T39); the base fixture scenario (T6). Stubs are allowed because the workflow tools are model-called tools and the eval runs on the `localDev()` identity.
- Produces: three cases, each with all three workflow tools stubbed to a canned `{ ok: true, ... }` result so only the root agent's routing is under test: `"why did run run-500 fail on PR 101" calls triage_run with runId run-500 and pr 101`; `"fix 2 for run run-500 on PR 101" calls propose_fix with n 2`; `"which tests does examples/demo-app/src/cart/cart.mjs need" calls select_tests with that file`. Each case also asserts that the other two tools were not called.

- [ ] **Step 1: Probe.** Read `node_modules/eve/docs/` for the eval stub syntax and the tool-call assertions (`calledTool` with input matching, a "not called" check) and use exactly those; record the spelling in the commit body.
- [ ] **Step 2: Write** the eval.
- [ ] **Step 3: Verify.** `npx tsc` clean; `npx eve eval --list` lists the three cases. No live run.
- [ ] **Step 4: Commit**

```bash
git add evals/routing.eval.ts
git commit -m "test: routing eval with the workflow tools stubbed"
```

### Task 43: README, license and env example

**Tier:** light
**Lane:** A
**Depends on:** T42
**Role:** roles:tdd-implementer

**Files:**
- Create: `README.md`, `LICENSE`, `.env.example`
- Test: `test/docs-hygiene.test.ts`, `test/env-example.test.ts`

**Interfaces:**
- Consumes: `getConfig` env names (T1), `MODELS` env names (T5), `QA_AGENT_TOKEN`, `QA_AGENT_FIXTURES`, `FIXER_GIT_TOKEN`, `GITHUB_TOKEN`, the four GitHub App variables; the architecture diagram of the spec (`docs/specs/2026-12-11-eve-qa-agent-design.md`); the eval files in `evals/`.
- Produces: README (what it is; the architecture diagram from the spec, copied into a fenced block; a `60-second demo` section whose commands run offline against the fixture port: `QA_AGENT_FIXTURES=evals/fixtures/triage`, `npx eve dev --no-ui`, one request that asks why `run-500` failed, then `cat` of the recorded comment in `.writes.json`, with a note that the model call needs `AI_GATEWAY_API_KEY`; the four tools; the guard rails; an `Evals` table with one row per `evals/*.eval.ts` file listing its cases and what each pins; quickstart link; license), MIT `LICENSE`, `.env.example` listing every variable with a comment and no value for secrets, including `QA_AGENT_CATALOG_PATH` (default `examples/demo-app/tests/catalog.json`), `QA_AGENT_APP_ROOT` (default `examples/demo-app`), `TRIAGE_FIX_MIN_CONFIDENCE` and `FIXER_PROOF_SECRET`.

- [ ] **Step 1: Write the failing tests.** `test/docs-hygiene.test.ts`: `README.md and docs/0*.md contain no em dash`; `no tracked text file contains an email address or a token-looking string (ghp_, sk-, xoxb-)`; `LICENSE starts with MIT License`; `README.md contains a fenced architecture diagram, a 60-second demo heading and an Evals table with a row for every evals/*.eval.ts file`. `test/env-example.test.ts`: `every env name read in agent/lib/config.ts and agent/lib/models.ts appears in .env.example`; `QA_AGENT_CATALOG_PATH and QA_AGENT_APP_ROOT are present with their defaults`; `secret variables have empty values`.
- [ ] **Step 2: Run** `npx vitest run test/docs-hygiene.test.ts test/env-example.test.ts`. Expected: FAIL.
- [ ] **Step 3: Write** the three files; run the demo commands once (with a gateway key when one is available) and keep the real output lines in the README, or say plainly in the README which step needs the key.
- [ ] **Step 4: Run** the Step 2 command. Expected: PASS.
- [ ] **Step 5: Commit**

```bash
git add README.md LICENSE .env.example test/docs-hygiene.test.ts test/env-example.test.ts
git commit -m "docs: README, MIT license and env example pinned to the config"
```

### Task 44: Docs 01 to 03

**Tier:** light
**Lane:** A
**Depends on:** T43, T39
**Role:** roles:tdd-implementer

**Files:**
- Create: `docs/01-quickstart.md`, `docs/02-github-app.md`, `docs/03-deploy.md`

**Interfaces:**
- Consumes: the final tool, channel and schedule names of phases 1 to 7.
- Produces: quickstart (clone, `npm i`, `eve dev --no-ui`, run the demo app and suite, trigger a fault), GitHub App setup (permissions, the three subscribed events `issue_comment`, `pull_request_review_comment`, `workflow_run`, webhook route `/eve/v1/github`, env names), deploy (`eve link`, `eve deploy`, env vars, the sandbox-copy live check of the spec rollout, schedule note that `eve dev` never fires schedules).

- [ ] **Step 1: Write** the three docs from the code, not from memory; every command must exist in `package.json` or the eve CLI.
- [ ] **Step 2: Verify.** `npx vitest run test/docs-hygiene.test.ts`. Expected: PASS (no em dashes or token-looking strings).
- [ ] **Step 3: Commit**

```bash
git add docs/01-quickstart.md docs/02-github-app.md docs/03-deploy.md
git commit -m "docs: quickstart, GitHub App and deploy guides"
```

### Task 45: Docs 04 to 06 and AGENTS.md

**Tier:** light
**Lane:** A
**Depends on:** T44, T17, T30
**Role:** roles:tdd-implementer

**Files:**
- Create: `docs/04-adapt-to-your-app.md`, `docs/05-evals.md`, `docs/06-design.md`
- Modify: `AGENTS.md`

**Interfaces:**
- Consumes: the catalog header contract, `QA_AGENT_CATALOG_PATH`, `QA_AGENT_APP_ROOT`, `ERROR_SOURCE`, the `select-tests` action inputs, the eval commands.
- Produces: adaptation guide (replace the demo app, write specs with `@covers` headers, regenerate the catalog, use the action, plug an error source), evals guide (fixture port, stubs rules, `npx eve eval --list`, cost and `AI_GATEWAY_API_KEY`), design overview (root, subagents, tools, guard rails in code), and an `AGENTS.md` that points to these docs and to the layout rules (tools never share subagent names, lib files export).

- [ ] **Step 1: Write** the docs and the `AGENTS.md` update.
- [ ] **Step 2: Verify.** `npx vitest run test/docs-hygiene.test.ts`. Expected: PASS.
- [ ] **Step 3: Commit**

```bash
git add docs/04-adapt-to-your-app.md docs/05-evals.md docs/06-design.md AGENTS.md
git commit -m "docs: adaptation, evals and design guides"
```

### Task 46: Evals workflow

**Tier:** heavy
`.github/**` is a sensitive path and the workflow handles the AI Gateway key.
**Lane:** B
**Role:** roles:tdd-implementer

**Files:**
- Create: `.github/workflows/evals.yml`
- Test: `test/evals-workflow.test.ts`

**Interfaces:**
- Consumes: `npm run eval`.
- Produces: workflow `Evals` on `workflow_dispatch` and `pull_request`, `permissions: contents: read`; the eval step runs only when the `AI_GATEWAY_API_KEY` secret exists (job env flag, not a secrets-context `if`); in-process only (no `--url`); the key is passed through `env`, never as an argument; no `pull_request_target`.

- [ ] **Step 1: Write the failing test.** `test/evals-workflow.test.ts`: `triggers are workflow_dispatch and pull_request`; `no pull_request_target`; `read-only permissions`; `the key is referenced only as secrets.AI_GATEWAY_API_KEY under env`; `the eval step is skipped when the key is absent`; `no --url argument`.
- [ ] **Step 2: Run** `npx vitest run test/evals-workflow.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** the workflow.
- [ ] **Step 4: Run** the Step 2 command. Expected: PASS.
- [ ] **Step 5: Commit**

```bash
git add .github/workflows/evals.yml test/evals-workflow.test.ts
git commit -m "ci: in-process evals workflow that skips without a key"
```

### Task 47: Leak scan

**Tier:** heavy
Security: scans for secrets and client names; the denylist is a secret and must never reach logs; `.github/**` and `scripts/leak-scan.mjs` are sensitive paths.
**Lane:** C
**Role:** roles:tdd-implementer

**Files:**
- Create: `scripts/leak-scan.mjs`, `.github/workflows/leak-scan.yml`
- Test: `test/leak-scan.test.ts`

**Interfaces:**
- Consumes: `git ls-files`.
- Produces: `scripts/leak-scan.mjs` exports `scanText(path: string, text: string, denylist: string[]): Array<{ path: string; line: number }>` (case-insensitive, never returns the matched text) and a CLI that reads the denylist from env `LEAK_DENYLIST` (comma or newline separated), scans every tracked text file, prints `path:line` only, exits 1 on any finding and 0 with a warning line when the denylist is empty. Workflow `Leak scan` runs gitleaks and the script on `pull_request` and `push` to `main`, passes `LEAK_DENYLIST` from a secret through `env`, has `permissions: contents: read`, and never uses `pull_request_target`.

- [ ] **Step 1: Write the failing tests.** `finds a denylisted term case-insensitively and reports path and line`; `the result never contains the matched text`; `an empty denylist yields no findings`; `blank entries in the denylist are ignored (they would match everything)`; `binary files are skipped`; `CLI exits 1 on a finding and prints no term`; `workflow has no pull_request_target and passes the denylist only through env`.
- [ ] **Step 2: Run** `npx vitest run test/leak-scan.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** the script and the workflow.
- [ ] **Step 4: Run** the Step 2 command. Expected: PASS.
- [ ] **Step 5: Commit**

```bash
git add scripts/leak-scan.mjs .github/workflows/leak-scan.yml test/leak-scan.test.ts
git commit -m "ci: leak scan with a secret denylist and gitleaks"
```

### Task 48: Final milestone and live eval run

**Tier:** light
**Lane:** D
**Depends on:** T45, T46, T47
**Role:** coordinator

- [ ] **Step 1:** Run the phase check commands. Expected: all pass, tsc clean.
- [ ] **Step 2:** Run `npm run build`. Expected: succeeds with the root agent, four subagents, four workflow tools, the GitHub and eve channels and the `prod-sweep` schedule listed; record whether any deprecation notice prints.
- [ ] **Step 3:** With `AI_GATEWAY_API_KEY` exported (ask the human if it is missing), run `npm run eval` once, live and in process. Expected: `smoke`, `selection`, `triage`, `sweep`, `fixer` and `routing` cases pass. Treat any red case as a finding: capture the artifact path under `.eve/evals/`, do not retry blindly, and report it. No commit.

## After Merge

- [ ] Live check on a sandbox copy of a real target repo as written in `docs/03-deploy.md`: open a PR, break a spec, confirm one triage comment, comment `@qa-lead fix 1` as a writer and as a reader, and confirm the draft PR only for the writer.
- [ ] Run the leak scan workflow once on `main` with the real denylist secret set. Expected: green.
- [ ] Make the repository public and enable "Template repository" in its settings.
