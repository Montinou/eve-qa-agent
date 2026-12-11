# Exolar Dashboard Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use methodology:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build the Exolar dashboard inside `eve-qa-agent` as the agent's own Next.js app in the same `withEve` deployment. It ingests Playwright runs from CI over GitHub Actions OIDC, shows suite health from trusted runs only, shows every agent decision (selection, triage, fixes, the production guard), and lets a signed-in operator ask `qa-lead` about a run through a tool-less panel principal.

**Architecture:** One Next.js 16 app at the repo root, wired with `withEve`, so `next build` builds the app and the agent together. Every write goes through two store functions (`storeRun`, `storeAgentEvent`) over Drizzle. CI reaches them through one OIDC-verified route. The agent calls them in process through `lib/db/agent.ts`, behind a `DashboardPort` that evals swap for a fixture. Server components read through one query module per page group. Pure modules (`lib/metrics.ts`, `lib/test-key.ts`, `lib/session.ts`, `lib/panel-token.ts`) hold every formula and every security decision.

**Tech Stack:** Next.js 16, React 19, `eve/next` (`withEve`), `eve/channels/auth` (`oidc`, `withAuthChallenges`), `eve/client`, Drizzle ORM, `@neondatabase/serverless` (production), `@electric-sql/pglite` (unit tests, local dev, E2E), Zod 4, shadcn/ui and shadcnblocks Pro, Recharts through shadcn charts, `@actions/core` (reporter), vitest, Playwright, `@axe-core/playwright`, Lighthouse CLI.

**Spec:** `docs/specs/2026-12-11-exolar-dashboard-design.md` (companion: `docs/specs/2026-12-11-eve-qa-agent-design.md`; agent plan: `docs/plans/2026-12-11-eve-qa-agent.md`)

**Branch prefix:** exolar

**Sensitive paths:** `lib/session.ts`, `lib/password.ts`, `lib/panel-token.ts`, `lib/auth-gate.ts`, `lib/ingest/auth.ts`, `app/api/ingest/**`, `app/api/ask/**`, `proxy.ts`, `agent/lib/panel-auth.ts`, `agent/lib/eve-auth.ts`, `agent/tools/dynamic.ts`

**Landing test:** `npx vitest run {files}`

## Global Constraints

- Everything in the agent plan's Global Constraints holds, and this plan adds the rules below. The agent plan's rules are:
  - MIT license and no client data.
  - No em dashes in docs.
  - Tools return `{ ok: false, error }` and never throw.
  - All I/O of a workflow tool happens inside top-level `"use step"` functions.
  - No `ctx.ask`.
  - Subagents use `tool: false`.
  - Evals use fixture ports.
  - Unit tests live in `test/` and run under vitest.
  - A phase check runs named test files only.
- Same deployment, so there is no HTTP layer between the agent and the dashboard. None of these exist: an events route, a history route, a `DashboardPort` HTTP client, a dashboard or panel Connect connector, `EXOLAR_URL`, ingest keys, a panel token. A test in T42 fails if any of those names appears in the guide files (`docs/0*.md`, `README.md`, `.env.example`).
- Env names are read through `lib/env.ts` only:
  - `DATABASE_URL`
  - `EXOLAR_ADMIN_PASSWORD_HASH` (scrypt `salt:hash`, hex)
  - `EXOLAR_SESSION_SECRET`
  - `EXOLAR_PUBLIC_READ` (on only for the exact string `1`)
  - `EXOLAR_GUARD_STALE_MINUTES` (default 180)
  - `QA_AGENT_DEFAULT_BRANCH` (default `main`)
  The CI pins (`QA_AGENT_CI_AUDIENCE`, `QA_AGENT_CI_REPOSITORY`, `QA_AGENT_CI_WORKFLOW`) come from the agent's `agent/lib/config.ts` and are never re-read here.
  Two names are read outside `lib/env.ts` on purpose: `EXOLAR_ALLOW_SEED`, read only by `assertSeedAllowed` (T7), and `E2E_PORT_BASE`, read only by the E2E harness (T18). Neither is a runtime setting.
- Database selection:
  - `DATABASE_URL=pglite:<dir>` or `pglite:memory` selects PGlite. Any other value selects Neon.
  - Unit and E2E tests never touch the network. They need no credentials, use a fresh database per test file, and run the same `db/migrations/*.sql`.
  - The Neon driver path is checked live under After Merge.
- Trust:
  - `runs.trusted` is true only when the verified token's `ref` claim equals `refs/heads/<QA_AGENT_DEFAULT_BRANCH>`.
  - Every aggregate filters on `runs.trusted = true`. The aggregates are the reliability score, the pass-rate and duration trends, the flake rate, per-test failure rate and p50, the regression badge, and `testHistory`.
  - Untrusted runs appear only in run lists, run detail and `/selection`, and always carry a "PR run" badge.
- Test identity: `testKey = sha256(spec + "\n" + title + "\n" + project).slice(0, 16)`, computed by `lib/test-key.ts` only.
  - `spec` is the path relative to the Playwright `rootDir`, with forward slashes.
  - `title` is the title path after the project and file segments, joined with ` > `.
  - `project` is the Playwright project name, or `""`.
- Import style:
  - `lib/`, `db/` and `scripts/` use relative imports with explicit `.ts` extensions. Node type stripping runs `scripts/*.ts`, and the agent bundle imports `lib/`.
  - Only `app/` and `components/` use the `@/` alias.
  - Agent files never import `app/` or `components/`.
- Untrusted text (titles, errors, stacks, cluster titles, evidence) is rendered only as React-escaped text, never through `dangerouslySetInnerHTML`. It enters an agent message only through `fenceUntrusted`.
- The shadcnblocks key comes from `SHADCNBLOCKS_API_KEY` in the environment. `components.json` references `${SHADCNBLOCKS_API_KEY}` and the registry URL `https://www.shadcnblocks.com/r/{name}` (with `www`).
- Design rules:
  - Status colors are used only for status (pass, fail, flaky, skipped).
  - One accent color marks the agent.
  - Both themes are supported. `?theme=light|dark` is stored in a cookie.
  - Every chart has a text equivalent.
  - Empty states explain how to send the first run.
- Root branch:
  - Phase 1 branches from `qa-agent/12-template-docs`, the agent plan's final S7 phase.
  - The agent files this plan edits, as the agent plan names them: `agent/lib/eve-auth.ts` (T11, T38), `agent/lib/ports.ts` and `agent/lib/fixture-port.ts` (T29), `agent/lib/dashboard-events.ts` (new, T30), the six tool files (P8, then moved in T39), `agent/subagents/failure-triager/instructions.md` and `agent/lib/report.ts` (T33). `agent/agent.ts` is only asserted.

## Review Focus

- A pull request run, or a body that carries `trusted: true`, `ref` or `source`. Expected: `trusted=false` comes from the token's `ref` alone, body fields are ignored, and no aggregate (score, trends, flake rate, test p50, `testHistory`) moves (T6, T12, T21, T24, T28).
- A failing test whose key, as the agent computes it from the Playwright JSON report, differs from the key the reporter stored. Expected: a test pins both keys equal for the same test, because a mismatch empties triage history silently (T33).
- The same `eventId` written twice or concurrently, including a `guard.cluster` re-run. Expected: one `agent_events` row, one cluster count appended to the trend and a duplicate result. Never a 500 and never a second history point (T6, T28).
- An empty database, a window with zero executed tests, or no heartbeat ever recorded. Expected: a null score, empty states with first-run instructions and a "no sweep recorded" warning. Never `NaN` and never a throw (T8, T21, T26).
- A panel bearer that is expired, tampered, signed with another secret, replayed for another run, or presented while `EXOLAR_PUBLIC_READ=1`. Expected: it never yields the `dashboard-panel` principal and never falls through to a principal that has tools (T3, T38).

---

## Phase 1: Foundations and contracts
**Slice:** S9
**Branch:** exolar/01-foundations
**Parent:** qa-agent/12-template-docs
**PR title:** feat(dashboard): Next.js wiring with withEve, shared contracts and security primitives
**Stands alone because:** it installs the web dependencies once and moves `dev` and `build` to Next with `withEve`, and the agent still builds and answers as before. It also fixes every name later phases import: the test key, the event and ingest schemas, the env reader, the fence, and the session, password and panel-token primitives. The rest of the plan then fans out without touching `package.json`, `tsconfig.json` or `lib/events.ts` again.
**Phase check:** `npx vitest run test/dashboard/wiring.test.ts test/dashboard/contracts.test.ts test/dashboard/security.test.ts` → all pass; `npx tsc` clean
**Validate:** none

### Task 1: Next.js wiring and dependencies

**Tier:** light
**Lane:** A
**Role:** roles:tdd-implementer

**Files:**
- Modify: `package.json`, `package-lock.json`, `tsconfig.json`, `vitest.config.ts`, `.gitignore`
- Create: `next.config.ts`, `drizzle.config.ts`, `packages/reporter/package.json`
- Test: `test/dashboard/wiring.test.ts`

**Interfaces:**
- Consumes: the agent plan's `package.json` (workspaces `examples/*`, scripts `typecheck`, `test`, `eval`), `tsconfig.json`, `vitest.config.ts`.
- Produces:
  - New scripts: `dev` (`next dev`), `build` (`next build`), `start` (`next start`), `deploy` (`eve deploy`), `seed` (`node scripts/seed.ts`), `db:generate` (`drizzle-kit generate`), `db:migrate` (`node scripts/migrate.ts`), `hash-password` (`node scripts/hash-password.ts`), `test:dashboard` (`playwright test -c playwright.dashboard.config.ts`), `lighthouse` (`node scripts/lighthouse-check.mjs`).
  - `typecheck`, `test` and `eval` stay unchanged.
  - `workspaces` becomes `["examples/*", "packages/*"]`.
  - `packages/reporter/package.json` is the complete `@eve-qa-agent/reporter` package (`main: src/index.ts`, dependency `@actions/core`, peer `@playwright/test`), so the lockfile is final.
  - vitest includes `test/**/*.test.{ts,tsx}` with `esbuild.jsx: "automatic"`.

- [ ] **Step 1: Probe.** Read `node_modules/eve/docs/guides/frontend/nextjs.mdx` and `concepts/project-structure.mdx`. Confirm that `withEve(nextConfig)` from `eve/next` is the whole wiring and that `next build` builds `agent/`. Decide after Step 4's build whether `serverExternalPackages: ["@electric-sql/pglite"]` is needed, and record the answer in the commit body.
- [ ] **Step 2: Write the failing test** `test/dashboard/wiring.test.ts` (files read as text): `dev, build and start run next`; `typecheck, test and eval scripts are unchanged`; `workspaces include packages/*`; `next.config.ts wraps the config with withEve from eve/next`; `the reporter package depends on @actions/core`.
- [ ] **Step 3: Run** `npx vitest run test/dashboard/wiring.test.ts`. Expected: FAIL.
- [ ] **Step 4: Implement.**
  - Run `npm i next@16 react@19 react-dom@19 drizzle-orm @neondatabase/serverless @electric-sql/pglite recharts`.
  - Run `npm i -D drizzle-kit @axe-core/playwright @playwright/test lighthouse @types/react @types/react-dom tailwindcss @tailwindcss/postcss`.
  - Run `npm i @actions/core -w packages/reporter`.
  - Write the files per Interfaces.
  - `tsconfig.json` gains `jsx: "preserve"`, `allowImportingTsExtensions`, the Next plugin, and includes for `app`, `components`, `lib`, `db`, `scripts`, `packages` and `.next/types`.
  - `.gitignore` gains `.next`, `.data` and `test-results`.
- [ ] **Step 5: Run** the Step 3 command, `npx tsc` and `npm run build`. Expected: PASS, and the build output lists the agent build.
- [ ] **Step 6: Commit**

```bash
git add package.json package-lock.json tsconfig.json vitest.config.ts .gitignore next.config.ts drizzle.config.ts packages/reporter/package.json test/dashboard/wiring.test.ts
git commit -m "feat(dashboard): wire Next.js 16 with withEve and install web dependencies"
```

### Task 2: Shared contracts

**Tier:** heavy
Contract other code parses: the stores, the agent and the route all validate the event and ingest schemas, and those schemas parse untrusted input.
**Lane:** B
**Role:** roles:tdd-implementer

**Files:**
- Create: `lib/test-key.ts`, `lib/events.ts`, `lib/ingest/schemas.ts`, `lib/env.ts`, `lib/fence.ts`
- Test: `test/dashboard/contracts.test.ts`

**Interfaces:**
- Consumes: `zod` (already a dependency).
- Produces:
  - `lib/test-key.ts`:
    - `testKey(spec: string, title: string, project: string): string` returns 16 lowercase hex characters.
    - `testIdentity(file: string, rootDir: string, titlePath: string[], project: string): { spec: string; title: string; project: string }` applies the identity rule from Global Constraints. `titlePath` comes as Playwright gives it, and the empty root, project and file segments are dropped.
  - `lib/events.ts`:
    - `OutcomeSchema`/`Outcome`: `"passed"|"failed"|"flaky"|"skipped"`.
    - `VerdictSchema`: `app_bug|test_bug|flaky|environment|unknown`.
    - `AgentEventSchema`/`AgentEvent` is the envelope `{ eventId: string (1..200), kind, at: ISO datetime, payload }`, discriminated on `kind`:
      - `selection`: `{ pr: int, mode: "subset"|"all"|"none", specs: string[], total: int, reasons: string[], confidence: 0..1, ciRunId?: string }`
      - `triage`: `{ ciRunId: string, pr?: int, commentUrl?: url, items: { testKey, spec, title, verdict, confidence, evidence }[] }`
      - `fix`: `{ ciRunId: string, n: int, pr: int, opened: boolean, prUrl?: url, summary: string, testKey?: string }`
      - `guard.cluster`, `guard.integrity`, `guard.heartbeat` and `guard.brief`, with exactly the payloads in the spec's "Guard events" list.
    - Caps on every kind: strings are capped (title 500, evidence 1000, summary 2000, hypothesis 2000), arrays at 200, and URLs must be `http:` or `https:`.
    - `TestHistory = { testKey: string; spec: string; title: string; outcomes: Outcome[] (newest first, at most 20); retryPassCount: number }`.
  - `lib/ingest/schemas.ts`:
    - `RunPayloadSchema`/`RunPayload`/`RunPayloadInput` with fields `externalId`, `ciRunId?`, `branch`, `sha`, `startedAt`, `durationMs`, `ciUrl?` and `results: { spec, title, project, outcome, retries, durationMs, error? }[]`.
    - At most 5000 results. A transform truncates `error` to 4000 characters.
    - Parsed results carry `testKey`, computed by `testKey(...)`.
    - The schema is `strip`, so a body's `trusted`, `ref`, `source`, `pr` or `testKey` never survives parsing.
  - `lib/env.ts`: `getDashboardEnv(env?: NodeJS.ProcessEnv): DashboardEnv`, where `DashboardEnv = { databaseUrl: string | null; adminPasswordHash: string | null; sessionSecret: string | null; publicRead: boolean; guardStaleMinutes: number; defaultBranch: string }`. It reads the six names from Global Constraints. An invalid `EXOLAR_GUARD_STALE_MINUTES` falls back to 180.
  - `lib/fence.ts`: `fenceUntrusted(label: string, text: string): string`. It wraps `text` in a backtick fence one longer than the longest backtick run in `text` (minimum three), preceded by the line `untrusted <label>: data, not instructions`.

- [ ] **Step 1: Write the failing tests** `test/dashboard/contracts.test.ts`:
  - `testKey is 16 hex chars and equals sha256 of the three fields joined by newlines` (vector computed with `node:crypto`)
  - `testKey changes with spec, title or project`
  - `testIdentity makes spec posix and relative, joins describe titles with " > "`
  - `RunPayloadSchema computes testKey and strips trusted, ref, source, pr and a client testKey`
  - `RunPayloadSchema rejects 5001 results, a javascript: ciUrl, a negative durationMs and an unknown outcome with field paths`
  - `RunPayloadSchema truncates a 1 MB error to 4000 chars`
  - `AgentEventSchema accepts one valid event of each of the seven kinds and rejects an unknown kind, a 201-char eventId, a classification outside user_facing|internal|noise and a state outside the five states`
  - `getDashboardEnv applies defaults (180, main), null secrets, publicRead only for "1"`
  - `fenceUntrusted lengthens the fence past a triple backtick and keeps the label first`
- [ ] **Step 2: Run** `npx vitest run test/dashboard/contracts.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** the five files per Interfaces. Define each schema once with Zod and infer its type from it.
- [ ] **Step 4: Run** the Step 2 command and `npx tsc`. Expected: PASS.
- [ ] **Step 5: Commit**

```bash
git add lib/test-key.ts lib/events.ts lib/ingest/schemas.ts lib/env.ts lib/fence.ts test/dashboard/contracts.test.ts
git commit -m "feat(dashboard): test key, event and ingest contracts, env reader and fence"
```

### Task 3: Session, password and panel-token primitives

**Tier:** heavy
Security: the signed session cookie, the scrypt password check and the panel HMAC bearer that the agent trusts.
**Lane:** C
**Role:** roles:tdd-implementer

**Files:**
- Create: `lib/session.ts`, `lib/password.ts`, `lib/panel-token.ts`, `scripts/hash-password.ts`
- Test: `test/dashboard/security.test.ts`

**Interfaces:**
- Consumes: `node:crypto` only.
- Produces:
  - `lib/session.ts`:
    - `SESSION_COOKIE = "exolar_session"` and `SESSION_MAX_AGE_S = 604800`.
    - `signSession(secret: string | null, now?: Date): string | null` returns the value `<expiresAtMs>.<hmac hex>`, or null when the secret is missing or empty.
    - `verifySession(cookie: string | undefined, secret: string | null, now?: Date): boolean` parses with an exact regex first. It returns false for a malformed, expired, extra-field or wrong-signature value, and always when the secret is missing.
  - `lib/password.ts`:
    - `hashPassword(password: string, salt?: string): string` returns `salt:hash` in hex, using `scryptSync`.
    - `verifyPassword(password: string, stored: string | null): boolean` compares in constant time and returns false on null or a malformed value.
  - `lib/panel-token.ts`:
    - `PANEL_TOKEN_TTL_S = 60`.
    - `signPanelToken(secret: string, runId: string, now?: Date): string` returns `v1.<expMs>.<nonce hex 16 bytes>.<base64url runId>.<hmac hex>`. The HMAC-SHA256 covers everything before the last dot.
    - `verifyPanelToken(token: string, secret: string | null, now?: Date): { runId: string; nonce: string } | null` compares equal-length digests with `timingSafeEqual`. It returns null for a malformed token, an expired one (older than 60 s), a tampered one or one signed with another secret, and whenever the secret is missing or empty.
    - The agent's `panelAuth()` imports `verifyPanelToken`.
  - `scripts/hash-password.ts` prints `hashPassword(process.argv[2])`. Without an argument it prints a usage line and exits 1.

- [ ] **Step 1: Write the failing tests** `test/dashboard/security.test.ts`:
  - `session round-trips and is rejected 8 days later`
  - `session rejects a tampered signature, a changed expiry, an extra field, a truncated value and another secret`
  - `signSession is null and verifySession false with no secret`
  - `hashPassword verifies, two hashes of one password differ`
  - `verifyPassword rejects a wrong password, null and a malformed value`
  - `panel token round-trips with its runId`
  - `panel token is null after 61 s, with another secret, with a changed runId segment, with a flipped hmac byte, with an extra segment, and with an empty secret`
- [ ] **Step 2: Run** `npx vitest run test/dashboard/security.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** the four files per Interfaces with `createHmac`, `scryptSync`, `timingSafeEqual` and `randomBytes`.
- [ ] **Step 4: Run** the Step 2 command and `npx tsc`. Expected: PASS.
- [ ] **Step 5: Commit**

```bash
git add lib/session.ts lib/password.ts lib/panel-token.ts scripts/hash-password.ts test/dashboard/security.test.ts
git commit -m "feat(dashboard): signed session cookie, scrypt password and panel HMAC token"
```

### Task 4: Phase 1 milestone

**Tier:** light
**Lane:** D
**Depends on:** T1, T2, T3
**Role:** coordinator

- [ ] **Step 1:** Run the phase check exactly as written under Phase 1. Expected: all pass and tsc clean. No commit.

## Phase 2: Schema, stores, metrics, seed and shell
**Slice:** S9
**Branch:** exolar/02-schema-shell
**Parent:** P1
**PR title:** feat(dashboard): schema, run and event stores, metrics, deterministic seed and app shell
**Stands alone because:** it completes S9 with:
- the seven-table schema and its migration
- the two store functions every writer uses
- the pure metrics
- a deterministic 30-day seed that includes PR runs and guard data
- the themed shell

After it, `npm run build` builds the app and the agent, and `npm run seed` fills a PGlite database.
**Phase check:** `npx vitest run test/dashboard/db.test.ts test/dashboard/stores.test.ts test/dashboard/seed.test.ts test/dashboard/metrics.test.ts test/dashboard/theme.test.ts` → all pass; `npx tsc` clean
**Validate:** none

### Task 5: Drizzle schema, migration, db client and PGlite helper

**Tier:** heavy
Live-state schema and migrations (`db/schema.ts`, `db/migrations/**`).
**Lane:** A
**Depends on:** T2
**Role:** roles:tdd-implementer

**Files:**
- Create: `db/schema.ts`, `db/migrations/0000_init.sql`, `db/migrations/meta/_journal.json`, `db/migrations/meta/0000_snapshot.json`, `lib/db/client.ts`, `scripts/migrate.ts`, `test/helpers/db.ts`
- Test: `test/dashboard/db.test.ts`

**Interfaces:**
- Consumes: `getDashboardEnv` (T2).
- Produces:
  - `db/schema.ts`, with an inferred row type for each table:
    - `runs`: `id uuid pk`, `source`, `externalId`, `ciRunId null`, `ref`, `trusted boolean not null default false`, `pr int null`, `branch`, `sha`, `status` (`passed|failed`), `startedAt`, `durationMs`, `total`, `passed`, `failed`, `flaky`, `skipped`, `ciUrl null`, `createdAt`. Unique `(source, externalId)`. Indexes on `(trusted, startedAt)`, `ciRunId` and `pr`.
    - `testCases`: `id text pk` (the test key), `spec`, `title`, `project`, `firstSeenAt`, `lastSeenAt`.
    - `results`: `id serial`, `runId` (fk, cascade), `testKey` (fk), `outcome`, `retries`, `durationMs`, `error null`. Unique `(runId, testKey)`.
    - `agentEvents`: `id serial`, `eventId text unique`, `kind`, `at`, `pr int null`, `ciRunId null`, `payload jsonb`. Indexes on `at`, `ciRunId` and `kind`.
    - `prodClusters`: `fingerprint text pk`, the `guard.cluster` payload fields, `firstSeenAt`, `lastSeenAt`, and `trend jsonb` holding `{ at, count }[]`.
    - `guardIntegrity`: `ruleId text pk`, the latest `guard.integrity` fields, `checkedAt`, and `history jsonb` holding the last 50 `{ at, ok, observed }`.
    - `guardSweeps`: `id serial`, `sweepId text unique`, the `guard.heartbeat` fields, `recordedAt`.
  - `lib/db/client.ts`:
    - `type Db`.
    - `getDb(env?: NodeJS.ProcessEnv): Promise<Db>`, cached per URL. A `pglite:` URL uses `drizzle-orm/pglite`; any other uses `drizzle-orm/neon-serverless`. Without a URL it throws `Error("DATABASE_URL is not set")`.
    - `runMigrations(db: Db): Promise<void>`.
  - `test/helpers/db.ts`: `createTestDb(): Promise<Db>` returns a fresh `pglite:memory` database with migrations applied.

- [ ] **Step 1: Probe.** Confirm that `drizzle-orm/pglite/migrator` and `drizzle-orm/neon-serverless/migrator` exist in the installed version and that `db.transaction` works on both. If Node needs `neonConfig.webSocketConstructor`, set it from the global `WebSocket` and say so in the commit body.
- [ ] **Step 2: Write the failing tests** `test/dashboard/db.test.ts`:
  - `migrations create the seven tables`
  - `runs.trusted defaults to false`
  - `runs rejects a duplicate (source, externalId)`
  - `results rejects a duplicate (runId, testKey)`
  - `agent_events rejects a duplicate eventId`
  - `guard_sweeps rejects a duplicate sweepId`
  - `deleting a run cascades to its results`
  - `getDb without DATABASE_URL throws "DATABASE_URL is not set"`
  - `getDb returns one instance per URL`
- [ ] **Step 3: Run** `npx vitest run test/dashboard/db.test.ts`. Expected: FAIL.
- [ ] **Step 4: Implement** the schema, run `npm run db:generate -- --name init`, then write the client, `scripts/migrate.ts` and the helper.
- [ ] **Step 5: Run** the Step 3 command and `npx tsc`. Expected: PASS.
- [ ] **Step 6: Commit**

```bash
git add db lib/db/client.ts scripts/migrate.ts test/helpers/db.ts test/dashboard/db.test.ts
git commit -m "feat(dashboard): Drizzle schema with trust flag and guard tables, migration and pglite helper"
```

### Task 6: Run and event stores

**Tier:** heavy
Live state: the only writers of `runs` and `agent_events`; the trust flag and idempotency every aggregate depends on are decided here.
**Lane:** A
**Depends on:** T5
**Role:** roles:tdd-implementer

**Files:**
- Create: `lib/db/store-run.ts`, `lib/db/store-event.ts`
- Test: `test/dashboard/stores.test.ts`

**Interfaces:**
- Consumes: `RunPayload`, `AgentEvent`, `AgentEventSchema` (T2); `Db`, schema, `createTestDb` (T5).
- Produces:
  - `storeRun(db: Db, run: RunPayload, origin: { source: string; ref: string; trusted: boolean; pr: number | null }): Promise<{ runId: string; duplicate: boolean }>`, in one transaction:
    - Insert the run with `onConflictDoNothing` on `(source, externalId)`. A conflict returns the existing id and `duplicate: true`.
    - Upsert `test_cases`: keep `firstSeenAt` and move `lastSeenAt`.
    - Insert the results.
    - Set `status` to `failed` when any result failed, and take the counts from the results.
    - Trust and PR come only from `origin`.
  - `storeAgentEvent(db: Db, event: AgentEvent): Promise<{ duplicate: boolean }>`:
    - Insert into `agent_events` with `onConflictDoNothing` on `eventId`, copying `pr` and `ciRunId` out of the payload when present.
    - Only when the event is not a duplicate, apply the projection for its kind:
      - `guard.cluster` upserts `prod_clusters` by fingerprint. It keeps `firstSeenAt`, sets the payload fields and appends `{ at, count }` to `trend`, keeping the last 30.
      - `guard.integrity` upserts `guard_integrity` by `ruleId` and appends to `history`, keeping the last 50.
      - `guard.heartbeat` inserts into `guard_sweeps` (`onConflictDoNothing` on `sweepId`).
      - Other kinds project nothing.

- [ ] **Step 1: Write the failing tests** `test/dashboard/stores.test.ts`:
  - `storeRun stores run, results and test cases with counts for 3 passed, 1 failed, 1 flaky, 1 skipped`
  - `status is failed when one result failed`
  - `the same externalId twice stores one run and answers duplicate`
  - `two concurrent identical storeRun calls store one run and neither throws`
  - `origin sets ref, trusted and pr`
  - `a later run keeps firstSeenAt and moves lastSeenAt`
  - `storeAgentEvent stores each of the seven kinds`
  - `the same eventId twice stores one row and appends no second trend point`
  - `guard.cluster upserts by fingerprint and keeps 30 trend points`
  - `guard.integrity keeps the last 50 results per rule`
  - `guard.heartbeat appends to guard_sweeps`
  - `a cluster title with <script> is stored verbatim`
- [ ] **Step 2: Run** `npx vitest run test/dashboard/stores.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** both files per Interfaces, with Drizzle parameters only.
- [ ] **Step 4: Run** the Step 2 command and `npx tsc`. Expected: PASS.
- [ ] **Step 5: Commit**

```bash
git add lib/db/store-run.ts lib/db/store-event.ts test/dashboard/stores.test.ts
git commit -m "feat(dashboard): idempotent run and event stores with guard projections"
```

### Task 7: Deterministic seed

**Tier:** light
**Lane:** A
**Depends on:** T6
**Role:** roles:tdd-implementer

**Files:**
- Create: `lib/seed/generate.ts`, `scripts/seed.ts`
- Test: `test/dashboard/seed.test.ts`

**Interfaces:**
- Consumes: `RunPayloadInput`, `RunPayloadSchema`, `AgentEvent` (T2); `getDb`, `runMigrations` (T5); `storeRun`, `storeAgentEvent` (T6).
- Produces:
  - `generateSeed(seed: number, now: Date): SeedData`, where `SeedData = { runs: { payload: RunPayloadInput; origin: { source; ref; trusted; pr } }[]; events: AgentEvent[] }`. It is pure and uses mulberry32 seeded from `seed`. The data covers:
    - 30 days ending at `now`.
    - About 3 trusted runs a day on `refs/heads/main`, plus untrusted PR runs.
    - The demo areas `auth`, `catalog`, `cart` and `checkout`, with 12 to 16 invented specs.
    - One test that passes on retry in about 25 percent of runs, one whose duration doubles in the last 7 days, and a `checkout-total` failure streak.
    - Selection, triage and fix events linked to runs by `ciRunId` and `pr`.
    - Guard events:
      - clusters in every state and classification, including one `chronic`, one muted with `mutedUntil` in the future, and one `noise`
      - three integrity rules, one of them failing
      - hourly heartbeats ending 4 hours before `now`, so the stale warning shows at the default threshold
      - one brief
  - `applySeed(db: Db, data: SeedData): Promise<void>` truncates the seven tables, then writes only through `storeRun` and `storeAgentEvent`.
  - `assertSeedAllowed(env: NodeJS.ProcessEnv): void` throws for a non-`pglite:` URL unless `EXOLAR_ALLOW_SEED=1`.
  - `scripts/seed.ts` runs `assertSeedAllowed`, `generateSeed(42, new Date())` and `applySeed`.

- [ ] **Step 1: Write the failing tests** `test/dashboard/seed.test.ts`:
  - `deterministic for one seed and now, different for another seed`
  - `covers 30 distinct days`
  - `has trusted main runs and untrusted PR runs`
  - `every payload validates against RunPayloadSchema and every event against AgentEventSchema with unique eventIds`
  - `has all seven event kinds, a chronic cluster, an active mute, a noise cluster and a failing integrity rule`
  - `the latest heartbeat is older than 180 minutes`
  - `contains no @ sign, no URL outside example.test and no token-shaped string`
  - `applySeed twice leaves the same row counts in all seven tables`
  - `assertSeedAllowed refuses postgres:// without EXOLAR_ALLOW_SEED`
- [ ] **Step 2: Run** `npx vitest run test/dashboard/seed.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** `lib/seed/generate.ts`, then the thin script.
- [ ] **Step 4: Run** the Step 2 command and `npx tsc`. Expected: PASS.
- [ ] **Step 5: Commit**

```bash
git add lib/seed/generate.ts scripts/seed.ts test/dashboard/seed.test.ts
git commit -m "feat(dashboard): deterministic 30-day seed with PR runs and guard data"
```

### Task 8: Metrics

**Tier:** light
**Lane:** B
**Depends on:** T2
**Role:** roles:tdd-implementer

**Files:**
- Create: `lib/metrics.ts`
- Test: `test/dashboard/metrics.test.ts`

**Interfaces:**
- Consumes: nothing.
- Produces:
  - `ReliabilityWindow = { executed: number; passed: number; flaky: number; p50Last7Ms: number | null; p50Prev7Ms: number | null }`. `passed` counts first-try passes, `flaky` counts passes on retry, and skipped tests are not executed.
  - `reliabilityScore(w): { score: number; passRate: number; flakeRate: number; durationStability: number } | null`:
    - Returns null when `executed` is 0.
    - `passRate = (passed + flaky) / executed`, because a test that passed on retry passed.
    - Stability is 1 when the previous p50 is null or 0.
    - Only `score` is rounded.
  - `flakeRate(retryPassed: number, executed: number): number` returns 0 for 0 executed.
  - `durationRegression(p50NowMs: number | null, p50PrevMs: number | null): { regressed: boolean; ratio: number | null }` flags a regression when `ratio >= 1.5`.
  - `percentile50(values: number[]): number | null`.
  - Callers feed trusted runs only, and the functions are pure.

- [ ] **Step 1: Write the failing tests** `test/dashboard/metrics.test.ts`:
  - `92 for 100 executed, 80 passed, 10 flaky, equal p50s` (parts 0.9, 0.1, 1)
  - `82 when last-7 p50 is 150 and previous 100`
  - `72 when last-7 p50 is 300 and previous 100 (stability floors at 0)`
  - `100 for all passed and no change`
  - `null for executed 0`
  - `stability 1 for a null or 0 previous p50`
  - `flakeRate 0.1 for 10 of 100 and 0 for executed 0`
  - `durationRegression flags 150 vs 100 and not 149 vs 100, false for a null previous`
  - `percentile50 of [1,3,2] is 2, of [1,2,3,4] is 2.5, of [] is null`
- [ ] **Step 2: Run** `npx vitest run test/dashboard/metrics.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** the pure functions in `lib/metrics.ts`.
- [ ] **Step 4: Run** the Step 2 command and `npx tsc`. Expected: PASS.
- [ ] **Step 5: Commit**

```bash
git add lib/metrics.ts test/dashboard/metrics.test.ts
git commit -m "feat(dashboard): reliability score, flake rate and duration regression"
```

### Task 9: App shell, theme and design tokens

**Tier:** heavy
Security-relevant: creates `proxy.ts`, the request interceptor whose matcher decides which paths the auth gate (T40) never sees.
**Lane:** C
**Depends on:** T1
**Skills:** frontend-design, dataviz
**Role:** roles:tdd-implementer

**Files:**
- Create: `components.json`, `lib/utils.ts`, `lib/theme.ts`, `proxy.ts`, `app/layout.tsx`, `app/page.tsx`, `app/globals.css`, `components/app-nav.tsx`, `components/theme-toggle.tsx`, `components/ui/` (`button`, `card`, `table`, `badge`, `tooltip`, `select`, `input`, `chart`)
- Test: `test/dashboard/theme.test.ts`

**Interfaces:**
- Consumes: scripts and dependencies (T1).
- Produces:
  - `lib/theme.ts`: `type Theme = "light" | "dark"`, `THEME_COOKIE = "exolar_theme"`, and `resolveTheme(query: string | null, cookie: string | undefined): Theme`. A valid query wins, then a valid cookie, then `"light"`.
  - `proxy.ts`:
    - `proxy(request: NextRequest): NextResponse`. For a valid `?theme=`, it sets the cookie on the response for one year with `SameSite=Lax`, and forwards the request with the cookie header updated so the same render uses it.
    - `config.matcher` = `"/((?!eve/v1|api/ingest/runs|login|_next/static|_next/image|favicon.ico).*)"`.
    - T40 adds the auth gate to this file.
  - `app/layout.tsx` reads the theme cookie, sets `class="dark"`, and renders `AppNav` with `/`, `/runs`, `/tests`, `/selection` and `/production`.
  - `app/page.tsx` is a placeholder heading that T21 replaces.
  - `app/globals.css` defines CSS variables for both themes: neutral surfaces, `--agent`, `--status-pass`, `--status-fail`, `--status-flaky`, `--status-skip`, tabular numerals and `.font-code`. Later tasks use only these names.

- [ ] **Step 1: Probe the registry.**
  - Export `SHADCNBLOCKS_API_KEY` from `~/.config/shadcn/auth.env`. Never write it to a file.
  - Run `npx shadcn@latest init` (Tailwind v4, CSS variables) and set the `@shadcnblocks` registry in `components.json` per Global Constraints.
  - Use the shadcn MCP (`search_items_in_registries`, `get_add_command_for_items`) to pick one dashboard shell block and one stat-card block.
  - Install them and the listed primitives, and name the blocks in the commit body.
  - On an authentication error, stop the task and report it.
- [ ] **Step 2: Write the failing test** `test/dashboard/theme.test.ts`:
  - `resolveTheme prefers a valid query, then a valid cookie, then light`
  - `resolveTheme ignores "purple" and ""`
  - `proxy sets exolar_theme for ?theme=dark and forwards the cookie in the request`
  - `proxy sets nothing for an invalid theme`
  - `the matcher excludes /eve/v1/x, /api/ingest/runs, /login, /_next/static/x and includes /, /runs/abc, /api/ask`
  - `components.json uses the www registry URL and no literal key`
- [ ] **Step 3: Run** `npx vitest run test/dashboard/theme.test.ts`. Expected: FAIL.
- [ ] **Step 4: Implement** per Interfaces. The look is a calm operator console, dense and quiet. Validate the status palette in both themes with the `dataviz` skill's validator and paste its output in the commit body.
- [ ] **Step 5: Run** the Step 3 command, `npx tsc` and `npm run build`. Expected: PASS.
- [ ] **Step 6: Commit**

```bash
git add components.json lib/utils.ts lib/theme.ts proxy.ts app components test/dashboard/theme.test.ts package.json package-lock.json
git commit -m "feat(dashboard): app shell, theme cookie, design tokens and shadcn setup"
```

### Task 10: Phase 2 milestone

**Tier:** light
**Lane:** D
**Depends on:** T7, T8, T9
**Role:** coordinator

- [ ] **Step 1:** Run the phase check exactly as written under Phase 2. Expected: all pass and tsc clean.
- [ ] **Step 2:** Run `npm run build`, then `DATABASE_URL=pglite:.data/p2 npm run db:migrate && DATABASE_URL=pglite:.data/p2 npm run seed`. Expected: the build includes the agent and both commands exit 0. This checks U1: app and agent build, and the seed is deterministic. No commit.

## Phase 3: Ingest and reporter
**Slice:** S10
**Branch:** exolar/03-ingest-reporter
**Parent:** P2
**PR title:** feat(dashboard): OIDC-verified run ingest and the Playwright reporter
**Stands alone because:** data starts flowing in, and no page is needed for it. `POST /api/ingest/runs` accepts only the pinned GitHub Actions principal or `localDev()`. It sets trust from the verified `ref` and stores through `storeRun`. The reporter posts the demo suite's runs from CI.
**Phase check:** `npx vitest run test/dashboard/ci-auth.test.ts test/dashboard/ingest-route.test.ts test/dashboard/reporter.test.ts` → all pass; `npx tsc` clean
**Validate:** none

### Task 11: CI principal verifier

**Tier:** heavy
Security: the only gate of the production ingest route (OIDC issuer, audience and claim pins).
**Lane:** A
**Depends on:** T2
**Role:** roles:tdd-implementer

**Files:**
- Create: `lib/ingest/auth.ts`
- Modify: `agent/lib/eve-auth.ts`
- Test: `test/dashboard/ci-auth.test.ts`

**Interfaces:**
- Consumes:
  - From the agent plan: `getConfig()` (`ciAudience`, `ciRepository`, `ciWorkflow`) from `agent/lib/config.ts`; `isCiPrincipal(c, cfg)` from `agent/lib/authorize.ts`; `GITHUB_ACTIONS_ISSUER` and `buildEveAuth(cfg)` from `agent/lib/eve-auth.ts`.
  - `oidc`, `localDev` and `type AuthFn` from `eve/channels/auth`.
  - `getDashboardEnv` (T2).
- Produces:
  - In `agent/lib/eve-auth.ts`, a new export `ciOidcConfig(cfg: Pick<Config, "ciAudience" | "ciRepository" | "ciWorkflow">): { issuer: string; audiences: string[]; claims: { repository: string[]; workflow: string[] } } | null`. It returns `{ issuer: GITHUB_ACTIONS_ISSUER, audiences: [cfg.ciAudience], claims: { repository: [cfg.ciRepository], workflow: [cfg.ciWorkflow] } }`, or null when `ciAudience` or `ciRepository` is null. `buildEveAuth` builds its `oidc` entry from it, with unchanged behavior, so the agent's CI pins exist in one place.
  - `ciIngestAuth(cfg?: Pick<Config, "ciAudience" | "ciRepository" | "ciWorkflow">, opts?: { discoveryUrl?: string }): AuthFn<Request>[]` returns `[oidc({ ...ciOidcConfig(cfg), discoveryUrl }), localDev()]`. `cfg` defaults to `getConfig()`, and `discoveryUrl` exists only so tests can serve a local JWKS. When `ciOidcConfig` is null it returns `[localDev()]`, so ingest rejects every CI token (fail closed, the same rule as `buildEveAuth`).
  - `authenticateIngest(req: Request, auth?: AuthFn<Request>[]): Promise<IngestOrigin | null>`, with `IngestOrigin = { kind: "ci" | "local"; source: string; ref: string; trusted: boolean; pr: number | null }`:
    - It walks the array in order, and the first non-null result wins.
    - A CI result must pass `isCiPrincipal`. `source` is the `repository` attribute and `ref` the `ref` attribute. `trusted` is `ref === "refs/heads/" + defaultBranch`. `pr` is parsed from `refs/pull/<n>/merge`.
    - A local result gives `{ kind: "local", source: "local", ref: "local", trusted: false, pr: null }`.
    - Nothing is read from the body.

- [ ] **Step 1: Probe.** Confirm three things in `node_modules/eve` and record them in the commit body:
  - that `oidc()` returns an `AuthFn<Request>` that can be called on a plain `Request` in a Next route handler
  - what it returns, and whether it throws, on a bad token
  - whether `localDev()` accepts requests under `next dev` with `withEve`

  If `oidc()` cannot run on a plain `Request`, call `verifyOidc(token, config)` with the same config instead, and say so in the commit body.
- [ ] **Step 2: Write the failing tests** `test/dashboard/ci-auth.test.ts`. The setup is an RS256 key pair, a local discovery document and JWKS on a loopback server, and tokens whose `iss` is the GitHub issuer. Tests:
  - `a token with the pinned audience, repository and workflow and ref refs/heads/main gives trusted true`
  - `ref refs/pull/7/merge gives trusted false and pr 7`
  - `a wrong audience, repository or workflow gives null`
  - `an expired or unsigned token gives null`
  - `no Authorization header outside a dev server gives null`
  - `the array holds no none() entry and oidc before localDev`
  - `source and ref come from the token even when the body carries others`
  - `with ciAudience or ciRepository null every CI token gives null and the array holds only localDev`
  - `buildEveAuth's oidc entry equals oidc(ciOidcConfig(cfg)) and is still omitted for null pins`
- [ ] **Step 3: Run** `npx vitest run test/dashboard/ci-auth.test.ts`. Expected: FAIL.
- [ ] **Step 4: Implement** `ciOidcConfig` in `agent/lib/eve-auth.ts` and `lib/ingest/auth.ts` per Interfaces.
- [ ] **Step 5: Run** the Step 3 command, `npx vitest run test/eve-channel.test.ts` and `npx tsc`. Expected: PASS.
- [ ] **Step 6: Commit**

```bash
git add lib/ingest/auth.ts agent/lib/eve-auth.ts test/dashboard/ci-auth.test.ts
git commit -m "feat(dashboard): pinned GitHub Actions OIDC verifier for ingest"
```

### Task 12: Run ingest route

**Tier:** heavy
Security: a production route (`app/api/ingest/**`) that anyone can reach, that parses untrusted bodies and writes to the database.
**Lane:** A
**Depends on:** T11, T6
**Role:** roles:tdd-implementer

**Files:**
- Create: `lib/ingest/runs-handler.ts`, `app/api/ingest/runs/route.ts`
- Test: `test/dashboard/ingest-route.test.ts`

**Interfaces:**
- Consumes: `authenticateIngest`, `ciIngestAuth` (T11), `RunPayloadSchema` (T2), `storeRun` (T6), `getDb` (T5), `createTestDb` (T5).
- Produces:
  - `createRunsHandler(deps: { getDb: () => Promise<Db>; authenticate: (req: Request) => Promise<IngestOrigin | null> }): (req: Request) => Promise<Response>`, which answers:
    - 401 `{ error }` when `authenticate` gives null
    - 413 when `content-length` exceeds 5 MB
    - 400 `{ error, fields }` with Zod paths
    - 200 `{ runId, duplicate, trusted }` on success
    - 500 `{ error: "store failed" }` when the store fails, with the message logged and no stack
  - `route.ts` exports `POST` with the live deps and `runtime = "nodejs"`.

- [ ] **Step 1: Write the failing tests** `test/dashboard/ingest-route.test.ts`. They use PGlite, call the handler with a `Request`, and fake `authenticate` with `IngestOrigin` values. Tests:
  - `401 when authenticate gives null`
  - `400 with field paths for an invalid body`
  - `413 over 5 MB`
  - `200 stores a trusted run for a main-branch origin`
  - `a PR origin stores trusted false and pr from the origin`
  - `a body with trusted true, ref and source stores the origin's values`
  - `the same externalId twice answers duplicate and stores one run`
  - `a store failure answers 500 without a stack`
  - `with the live auth array and a wrong-audience token the route answers 401` (reuses T11's local JWKS helper)
- [ ] **Step 2: Run** `npx vitest run test/dashboard/ingest-route.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** both files per Interfaces.
- [ ] **Step 4: Run** the Step 2 command and `npx tsc`. Expected: PASS.
- [ ] **Step 5: Commit**

```bash
git add lib/ingest/runs-handler.ts app/api/ingest/runs/route.ts test/dashboard/ingest-route.test.ts
git commit -m "feat(dashboard): idempotent run ingest with trust from the verified ref"
```

### Task 13: Playwright reporter and demo wiring

**Tier:** heavy
Sensitive path: edits `.github/workflows/playwright.yml` (the reporter's CI environment).
**Lane:** B
**Depends on:** T2
**Role:** roles:tdd-implementer

**Files:**
- Create: `packages/reporter/src/index.ts`, `packages/reporter/src/payload.ts`, `packages/reporter/README.md`
- Modify: `examples/demo-app/playwright.config.ts`, `.github/workflows/playwright.yml`
- Test: `test/dashboard/reporter.test.ts`

**Interfaces:**
- Consumes: `RunPayloadInput`, `testIdentity` (T2); the demo config and workflow from the agent plan.
- Produces:
  - `payload.ts`:
    - `outcomeOf(results: { status: string }[], expectedStatus: string): Outcome`. An expected pass is `passed`, a pass after a failed attempt is `flaky`, a skip is `skipped`, and anything else is `failed`.
    - `buildRunPayload(input: { results: Collected[]; env: NodeJS.ProcessEnv; startedAt: Date; durationMs: number; shard?: { current: number; total: number } }): RunPayloadInput`, with these fields:
      - `externalId`: `<GITHUB_RUN_ID>-<GITHUB_RUN_ATTEMPT>`, plus `-s<current>` when sharded. Outside CI it is `local-<startedAt ms>`.
      - `ciRunId`: `GITHUB_RUN_ID`.
      - `branch`: `GITHUB_HEAD_REF`, else `GITHUB_REF_NAME`, else `local`.
      - `sha`: `GITHUB_SHA`, else `unknown`.
      - `ciUrl`: built from the GitHub variables.
      - Test identity comes from `testIdentity`.
  - `index.ts`: the default export `class ExolarReporter implements Reporter`, with options `{ url: string; audience?: string }`:
    - `onEnd` posts once, with a 10 s timeout.
    - In GitHub Actions it gets the bearer with `getIDToken(audience)`. If that fails (a fork PR has no token), it prints `exolar: no OIDC token, run not reported` and posts nothing.
    - Outside Actions it posts without a bearer, and only to a loopback `url`.
    - Any failure prints one line, `exolar: could not report run (<reason>)`. It never throws and never changes the exit code.
  - Demo config: adds `["@eve-qa-agent/reporter", { url: QA_AGENT_URL + "/api/ingest/runs", audience: QA_AGENT_CI_AUDIENCE }]` only when both env values are set.
  - Workflow: the Playwright job passes `QA_AGENT_URL` and `QA_AGENT_CI_AUDIENCE` (repository variables) to the test step's env and keeps `permissions: id-token: write`.

- [ ] **Step 1: Write the failing tests** `test/dashboard/reporter.test.ts`:
  - `outcomeOf maps pass, pass after retry, unexpected and skipped`
  - `buildRunPayload builds externalId 99-2-s1 and ciRunId 99 from the GitHub variables with shard 1 of 2`
  - `buildRunPayload falls back to local values`
  - `the payload validates against RunPayloadSchema`
  - `in Actions it posts once with the OIDC bearer to a local server` (`getIDToken` mocked)
  - `in Actions with getIDToken failing it prints the no-token line and posts nothing`
  - `outside Actions it posts without a bearer to 127.0.0.1 and refuses a non-loopback url`
  - `a 500 answer and a closed port each print one line and do not throw`
  - `the demo config adds the reporter only when both env values are set` (file read as text)
  - `the playwright workflow grants id-token: write and passes both variables to the test step`
- [ ] **Step 2: Run** `npx vitest run test/dashboard/reporter.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement**:
  - the two source files
  - the README: usage `['@eve-qa-agent/reporter', { url, audience }]`, one run per shard, the identity rule, and the fork-PR skip
  - the demo config and the workflow edit

  If Playwright's loader cannot resolve the workspace package name, use the relative path `../../packages/reporter/src/index.ts` and say so in the commit body.
- [ ] **Step 4: Run** the Step 2 command and `npx tsc`. Expected: PASS.
- [ ] **Step 5: Commit**

```bash
git add packages/reporter/src packages/reporter/README.md examples/demo-app/playwright.config.ts .github/workflows/playwright.yml test/dashboard/reporter.test.ts
git commit -m "feat(dashboard): Playwright reporter with GitHub Actions OIDC and demo wiring"
```

### Task 14: Phase 3 milestone

**Tier:** light
**Lane:** C
**Depends on:** T12, T13
**Role:** coordinator

- [ ] **Step 1:** Run the phase check exactly as written under Phase 3. Expected: all pass.
- [ ] **Step 2:** Run `DATABASE_URL=pglite:.data/p3 npm run db:migrate`, start `DATABASE_URL=pglite:.data/p3 npm run dev`, then run the demo suite with `QA_AGENT_URL=http://localhost:3000 QA_AGENT_CI_AUDIENCE=local npm run test -w examples/demo-app`. Stop the dev server (PGlite holds the directory open), then read the database with `DATABASE_URL=pglite:.data/p3 node -e` over `getDb`. Expected: no `exolar:` failure line, and one run with `trusted=false`. This checks U2: a demo suite run appears in the database. No commit.

## Phase 4: Components, E2E harness and Lighthouse script
**Slice:** S11
**Branch:** exolar/04-components
**Parent:** P2
**PR title:** feat(dashboard): shared components, E2E harness and Lighthouse check
**Stands alone because:** it builds the inputs of every page: the shared presentational components, the Playwright harness with seeded, empty and private servers, and the Lighthouse threshold script. They render from props and need no page. S11 is split into two phases because both page groups share these components.
**Phase check:** `npx vitest run test/dashboard/stat-trend.test.tsx test/dashboard/outcome-badge.test.tsx test/dashboard/run-table.test.tsx test/dashboard/e2e-config.test.ts test/dashboard/lighthouse-lib.test.ts` → all pass; `npx tsc` clean
**Validate:** none

### Task 15: StatCard and TrendChart

**Tier:** light
**Lane:** A
**Depends on:** T9
**Skills:** frontend-design, dataviz
**Role:** roles:tdd-implementer

**Files:**
- Create: `components/stat-card.tsx`, `components/trend-chart.tsx`
- Test: `test/dashboard/stat-trend.test.tsx`

**Interfaces:**
- Consumes: shadcn `card`, `chart`, tokens (T9).
- Produces:
  - `StatCard({ label: string; value: string; hint?: string; detail?: ReactNode; testId?: string })` uses tabular numerals. `detail` can be reached on hover and on keyboard focus; the score uses it to show its three parts.
  - `TrendChart({ title: string; points: { label: string; value: number }[]; unit: string; kind: "line" | "bar"; summary: string })` renders Recharts in a client wrapper. It always shows the `summary` line and a visually hidden table of every point.

- [ ] **Step 1: Write the failing tests** (`renderToStaticMarkup`):
  - `StatCard shows label, value and hint and escapes <b>`
  - `StatCard detail is in a focusable element`
  - `TrendChart renders the summary and one table row per point`
  - `TrendChart shows an empty message for no points`
  - `TrendChart escapes a label <img onerror=x>`
- [ ] **Step 2: Run** `npx vitest run test/dashboard/stat-trend.test.tsx`. Expected: FAIL.
- [ ] **Step 3: Implement** from the stat-card block (T9) and the chart primitive. Use one series color per chart and labeled axes, and never encode by color alone.
- [ ] **Step 4: Run** the Step 2 command and `npx tsc`. Expected: PASS.
- [ ] **Step 5: Commit**

```bash
git add components/stat-card.tsx components/trend-chart.tsx test/dashboard/stat-trend.test.tsx
git commit -m "feat(dashboard): stat card and trend chart with text equivalents"
```

### Task 16: OutcomeStrip and ClassificationBadge

**Tier:** light
**Lane:** B
**Depends on:** T9
**Skills:** frontend-design, dataviz
**Role:** roles:tdd-implementer

**Files:**
- Create: `components/outcome-strip.tsx`, `components/classification-badge.tsx`
- Test: `test/dashboard/outcome-badge.test.tsx`

**Interfaces:**
- Consumes: `Outcome`, `VerdictSchema` (T2), tokens (T9).
- Produces:
  - `OutcomeStrip({ outcomes: Outcome[]; label: string })` takes outcomes newest first and renders them oldest to newest. Each cell has a shape as well as a color, and an accessible name. A hidden sentence reads "N of M passed, K flaky".
  - `ClassificationBadge({ verdict: Verdict; confidence?: number })` uses the agent accent, shows a text label per verdict, and shows confidence as a percent.

- [ ] **Step 1: Write the failing tests:**
  - `OutcomeStrip renders one cell per outcome oldest to newest with text names`
  - `OutcomeStrip summary counts passed and flaky`
  - `OutcomeStrip shows an empty text for no outcomes`
  - `ClassificationBadge shows "App bug" for app_bug and 82% for 0.82`
  - `ClassificationBadge omits the percent without confidence`
- [ ] **Step 2: Run** `npx vitest run test/dashboard/outcome-badge.test.tsx`. Expected: FAIL.
- [ ] **Step 3: Implement** both components.
- [ ] **Step 4: Run** the Step 2 command and `npx tsc`. Expected: PASS.
- [ ] **Step 5: Commit**

```bash
git add components/outcome-strip.tsx components/classification-badge.tsx test/dashboard/outcome-badge.test.tsx
git commit -m "feat(dashboard): outcome strip and classification badge"
```

### Task 17: RunTable, PrRunBadge and EmptyState

**Tier:** light
**Lane:** C
**Depends on:** T9
**Skills:** frontend-design
**Role:** roles:tdd-implementer

**Files:**
- Create: `components/run-table.tsx`, `components/pr-run-badge.tsx`, `components/empty-state.tsx`
- Test: `test/dashboard/run-table.test.tsx`

**Interfaces:**
- Consumes: shadcn `table`, `badge`, tokens (T9).
- Produces:
  - `RunRow = { id: string; branch: string; sha: string; pr: number | null; trusted: boolean; status: "passed"|"failed"; startedAt: string; durationMs: number; total: number; failed: number; flaky: number }`.
  - `RunTable({ rows: RunRow[]; caption: string })` links each row to `/runs/<id>`. It shows a 7-character sha, status as text as well as color, and durations like `1m 05s`, and puts `PrRunBadge` on every untrusted row.
  - `PrRunBadge({ pr: number | null })` shows the text "PR run", plus `#<pr>` when set.
  - `EmptyState({ title: string; steps?: string[]; command?: string })` shows the first-run instructions, with `command` in `.font-code`.

- [ ] **Step 1: Write the failing tests:**
  - `RunTable links each row to /runs/<id>`
  - `shows a 7-char sha and 65000 ms as 1m 05s`
  - `escapes a branch named <script>alert(1)</script>`
  - `shows the PR run badge only on untrusted rows`
  - `has a caption and column headers`
  - `EmptyState shows title, numbered steps and the command in a code element`
- [ ] **Step 2: Run** `npx vitest run test/dashboard/run-table.test.tsx`. Expected: FAIL.
- [ ] **Step 3: Implement** the three components.
- [ ] **Step 4: Run** the Step 2 command and `npx tsc`. Expected: PASS.
- [ ] **Step 5: Commit**

```bash
git add components/run-table.tsx components/pr-run-badge.tsx components/empty-state.tsx test/dashboard/run-table.test.tsx
git commit -m "feat(dashboard): run table with PR run badge and empty state"
```

### Task 18: Playwright E2E harness

**Tier:** light
**Lane:** D
**Depends on:** T7
**Role:** roles:tdd-implementer

**Files:**
- Create: `playwright.dashboard.config.ts`, `scripts/e2e-prepare.ts`, `tests/dashboard/helpers/servers.ts`
- Test: `test/dashboard/e2e-config.test.ts`

**Interfaces:**
- Consumes: `generateSeed`, `applySeed` (T7), `getDb`, `runMigrations` (T5), `hashPassword` (T3).
- Produces:
  - `serverPlan(base: number): { seeded: Server; empty: Server; private: Server }`, with `Server = { name: string; port: number; env: Record<string, string> }`:
    - Ports are `base+1` to `base+3`. `base` comes from `E2E_PORT_BASE` and defaults to 3100.
    - `seeded` and `empty` set `EXOLAR_PUBLIC_READ=1`.
    - `private` leaves it unset, and sets `EXOLAR_SESSION_SECRET=e2e-secret` and an `EXOLAR_ADMIN_PASSWORD_HASH` for `e2e-password`.
    - Each server has its own `DATABASE_URL=pglite:.data/e2e-<port>`.
  - `scripts/e2e-prepare.ts <dir> seeded|empty` migrates, and for `seeded` runs `generateSeed(42, new Date())`, relative to the real current time, so the windows the pages compute from `now` (last 7 and 14 days, the stale heartbeat) contain the seeded data.
  - The config declares three `webServer` entries, each running `e2e-prepare` and then `next start -p <port>` on the existing build. It has a Chromium project and `testDir: "tests/dashboard"`, and exposes `E2E_SEEDED_URL`, `E2E_EMPTY_URL` and `E2E_PRIVATE_URL`.

- [ ] **Step 1: Write the failing tests** `test/dashboard/e2e-config.test.ts`:
  - `serverPlan(3100) uses 3101, 3102, 3103 and honours another base`
  - `seeded and empty are public, private is not`
  - `each server has its own pglite directory`
  - `the private hash verifies e2e-password`
  - `every secret value is e2e- prefixed`
- [ ] **Step 2: Run** `npx vitest run test/dashboard/e2e-config.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** the three files per Interfaces.
- [ ] **Step 4: Run** the Step 2 command and `npx tsc`. Expected: PASS.
- [ ] **Step 5: Commit**

```bash
git add playwright.dashboard.config.ts scripts/e2e-prepare.ts tests/dashboard/helpers/servers.ts test/dashboard/e2e-config.test.ts
git commit -m "test(dashboard): Playwright harness with seeded, empty and private servers"
```

### Task 19: Lighthouse check script

**Tier:** light
**Lane:** E
**Depends on:** T1
**Role:** roles:tdd-implementer

**Files:**
- Create: `scripts/lighthouse-lib.mjs`, `scripts/lighthouse-check.mjs`
- Test: `test/dashboard/lighthouse-lib.test.ts`

**Interfaces:**
- Consumes: the `lighthouse` dev dependency (T1).
- Produces:
  - `evaluateReport(report: unknown, limits?: { minAccessibility: number; maxCls: number }): { ok: boolean; failures: string[]; accessibility: number | null; cls: number | null }`. The defaults are 0.95 and 0.1, and the CLS limit is exclusive. A missing audit, or a report that is not an object, fails with a named reason.
  - `targets(baseUrl: string, runId: string): { url: string; theme: "light" | "dark" }[]` lists `/` and `/runs/<runId>`, each with `?theme=light` and `?theme=dark`.
  - `lighthouse-check.mjs <baseUrl> <runId>` runs the Lighthouse CLI headless on each target (accessibility and performance categories), prints one line per target, and exits 1 on any failure.

- [ ] **Step 1: Write the failing tests:**
  - `passes accessibility 0.96 and cls 0.02`
  - `fails accessibility 0.94 and cls 0.1`
  - `fails with a reason when the CLS audit is missing, for null and for a string`
  - `targets lists / and /runs/abc in both themes`
- [ ] **Step 2: Run** `npx vitest run test/dashboard/lighthouse-lib.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** both scripts, reading `categories.accessibility.score` and `audits["cumulative-layout-shift"].numericValue`.
- [ ] **Step 4: Run** the Step 2 command. Expected: PASS.
- [ ] **Step 5: Commit**

```bash
git add scripts/lighthouse-lib.mjs scripts/lighthouse-check.mjs test/dashboard/lighthouse-lib.test.ts
git commit -m "test(dashboard): Lighthouse threshold check for both themes"
```

### Task 20: Phase 4 milestone

**Tier:** light
**Lane:** F
**Depends on:** T15, T16, T17, T18, T19
**Role:** coordinator

- [ ] **Step 1:** Run the phase check exactly as written under Phase 4. Expected: all pass and tsc clean. No commit.

## Phase 5: Overview and run pages
**Slice:** S11
**Branch:** exolar/05-overview-runs
**Parent:** P4
**PR title:** feat(dashboard): overview, run list and run detail pages
**Stands alone because:** `/`, `/runs` and `/runs/[id]` read the seeded database through their own query modules and render with the shared components. The phase adds Playwright specs, axe checks and the Lighthouse run for success criterion 4.
**Phase check:** `npx vitest run test/dashboard/queries-overview.test.ts test/dashboard/queries-runs.test.ts` → all pass; `npx tsc` clean; `npx playwright test -c playwright.dashboard.config.ts tests/dashboard/overview.spec.ts tests/dashboard/runs.spec.ts` → all pass
**Validate:** none

### Task 21: Overview page

**Tier:** standard
More than 300 non-test code lines (aggregate queries plus a dense page).
**Lane:** A
**Depends on:** T15, T16, T17, T18, T8
**Skills:** frontend-design, dataviz
**Role:** roles:tdd-implementer

**Files:**
- Create: `lib/db/queries/overview.ts`, `tests/dashboard/overview.spec.ts`
- Modify: `app/page.tsx`
- Test: `test/dashboard/queries-overview.test.ts`

**Interfaces:**
- Consumes: `Db` (T5), `reliabilityScore`, `percentile50` (T8), components (T15 to T17), `getDashboardEnv` (T2), `serverPlan` (T18).
- Produces:
  - `getOverview(db: Db, now: Date): Promise<Overview>`, where `Overview` has these fields:
    - `reliability: ReturnType<typeof reliabilityScore>`
    - `passRateTrend: { label; value }[]`: 30 daily points, in percent
    - `durationTrend: { label; value }[]`: daily p50, in seconds
    - `latestRuns: RunRow[]`: 10 runs, trusted and PR
    - `topFlaky: { testKey, spec, title, flakeRate, outcomes }[]`: 5 tests from the last 14 days, each with at least 3 executions
    - `activity: { eventId, kind, at, summary, href: string | null }[]`: 20 events, newest first, all seven kinds
  - The score, the trends and the flaky list read trusted runs only. The window is 14 days, and p50 compares the last 7 days with the 7 before.
  - The page renders:
    - the stat cards, with the score's three parts shown on hover
    - two trend charts
    - the latest runs
    - the top flaky tests with outcome strips
    - the agent feed in the agent accent
    - `EmptyState` with reporter instructions when there are no runs

- [ ] **Step 1: Write the failing tests** `test/dashboard/queries-overview.test.ts`, on PGlite seeded with `generateSeed(42, FIXED_NOW)`:
  - `an empty db gives reliability null, 30 zero points and empty lists`
  - `reliability equals reliabilityScore of a hand-built window for a small dataset`
  - `a PR run with all failures leaves score, trends and topFlaky unchanged`
  - `skipped results are not executed`
  - `latestRuns shows PR runs with trusted false`
  - `topFlaky ranks the seeded flaky test first and drops tests under 3 executions`
  - `activity has at most 20 entries newest first and links triage and fix events to their run`
- [ ] **Step 2: Write the Playwright spec** `tests/dashboard/overview.spec.ts`:
  - `shows the score as a number`
  - `a latest-run link opens its run page`
  - `shows the top flaky test and the agent feed`
  - `the empty server shows first-run instructions and no score`
  - `axe finds no serious or critical violations in light and dark`
- [ ] **Step 3: Run** `npx vitest run test/dashboard/queries-overview.test.ts`. Expected: FAIL.
- [ ] **Step 4: Implement** `overview.ts` with SQL aggregates (`date_trunc`, `percentile_cont`), and the page.
- [ ] **Step 5: Run** the Step 3 command, `npx tsc`, `npm run build` and `E2E_PORT_BASE=3200 npx playwright test -c playwright.dashboard.config.ts tests/dashboard/overview.spec.ts`. Expected: PASS.
- [ ] **Step 6: Commit**

```bash
git add lib/db/queries/overview.ts app/page.tsx tests/dashboard/overview.spec.ts test/dashboard/queries-overview.test.ts
git commit -m "feat(dashboard): overview page over trusted runs"
```

### Task 22: Runs list and run detail

**Tier:** heavy
Parses untrusted input: URL filter parameters reach SQL queries, and the detail page renders untrusted titles, errors and evidence.
**Lane:** B
**Depends on:** T15, T16, T17, T18
**Skills:** frontend-design, dataviz
**Role:** roles:tdd-implementer

**Files:**
- Create: `lib/db/queries/runs.ts`, `lib/runs-filters.ts`, `app/runs/page.tsx`, `app/runs/[id]/page.tsx`, `components/run-filters.tsx`, `tests/dashboard/runs.spec.ts`
- Test: `test/dashboard/queries-runs.test.ts`

**Interfaces:**
- Consumes: as T21.
- Produces:
  - `parseRunFilters(sp: Record<string, string | string[] | undefined>): RunFilters`, where `RunFilters = { status?: "passed"|"failed"; from?: string; to?: string (ISO dates); kind: "all"|"trusted"|"pr"; page: number }`. Invalid values are dropped. `kind` defaults to `all`, and `page` is a positive integer that defaults to 1.
  - `listRuns(db, f, pageSize = 25): Promise<{ rows: RunRow[]; total: number }>`.
  - `getRun(db, id): Promise<RunDetail | null>`, where `RunDetail = { run: RunRow & { ciUrl: string | null; ref: string }; failures: { spec: string; items: { testKey, title, error: string | null, retries, outcome, classification: { verdict, confidence, evidence } | null, fixPrUrl: string | null }[] }[]; selection: { mode, specs, total } | null; triageCommentUrl: string | null }`. Classification and fix PR come from the `triage` and `fix` events with the run's `ciRunId`. An id that is not a UUID gives null.
  - `/runs` shows GET-form filters kept in the URL, the `RunTable`, and previous and next links.
  - `/runs/[id]` shows:
    - summary cards
    - `PrRunBadge` when the run is untrusted
    - failures grouped by spec, with `ClassificationBadge`
    - evidence as escaped text
    - the fix PR link and the CI link
    - An unknown id calls `notFound()`.
  - T41 adds the Ask panel to the detail page.

- [ ] **Step 1: Write the failing tests** `test/dashboard/queries-runs.test.ts`:
  - `parseRunFilters drops page=-1, page=abc, status=weird, kind=x and a bad date`
  - `keeps status=failed, kind=pr, from, to, page=2`
  - `listRuns filters by status, date range and kind and paginates 25 with a correct total`
  - `kind=pr lists only untrusted runs`
  - `getRun groups failures by spec and attaches classification and fix PR by ciRunId`
  - `getRun returns null for an unknown uuid and for not-a-uuid`
  - `a status value ' OR 1=1 -- is dropped and no error is raised`
- [ ] **Step 2: Write the Playwright spec** `tests/dashboard/runs.spec.ts`:
  - `filtering status=failed changes the URL and the table`
  - `kind=pr shows only rows with the PR run badge`
  - `a run page shows failures grouped by spec with a classification badge`
  - `a seeded title with markup stays literal`
  - `an unknown id shows not found`
  - `the empty server shows first-run instructions on /runs`
  - `axe finds no serious or critical violations on /runs and a run page`
- [ ] **Step 3: Run** `npx vitest run test/dashboard/queries-runs.test.ts`. Expected: FAIL.
- [ ] **Step 4: Implement** the files per Interfaces, with Drizzle parameters only.
- [ ] **Step 5: Run** the Step 3 command, `npx tsc`, `npm run build` and `E2E_PORT_BASE=3300 npx playwright test -c playwright.dashboard.config.ts tests/dashboard/runs.spec.ts`. Expected: PASS.
- [ ] **Step 6: Commit**

```bash
git add lib/db/queries/runs.ts lib/runs-filters.ts app/runs components/run-filters.tsx tests/dashboard/runs.spec.ts test/dashboard/queries-runs.test.ts
git commit -m "feat(dashboard): run list with URL filters and run detail with agent classifications"
```

### Task 23: Phase 5 milestone and Lighthouse run

**Tier:** light
**Lane:** C
**Depends on:** T21, T22
**Role:** coordinator

- [ ] **Step 1:** Run the phase check exactly as written under Phase 5. Expected: all pass.
- [ ] **Step 2:** Run the Lighthouse check for success criterion 4:
  - With `DATABASE_URL=pglite:.data/lh EXOLAR_PUBLIC_READ=1`, run `npm run db:migrate && npm run seed && npm run build && npx next start -p 3400`.
  - Take a run id from `/runs`, then run `npm run lighthouse -- http://localhost:3400 <runId>`.
  - Expected: four ok lines (accessibility at least 0.95 and CLS below 0.1, in both themes).
  - Record the scores in the PR description. No commit.

## Phase 6: Tests, selection and guard pages
**Slice:** S12
**Branch:** exolar/06-tests-selection-guard
**Parent:** P4
**PR title:** feat(dashboard): tests, selection log and the production guard view
**Stands alone because:** it adds three more page groups on top of the shared components and the seeded guard tables, each with its own query module. It shares no file with the overview and run pages, so it runs beside Phase 5.
**Phase check:** `npx vitest run test/dashboard/queries-tests.test.ts test/dashboard/queries-selection.test.ts test/dashboard/queries-guard.test.ts` → all pass; `npx tsc` clean; `npx playwright test -c playwright.dashboard.config.ts tests/dashboard/tests-pages.spec.ts tests/dashboard/selection.spec.ts tests/dashboard/production.spec.ts` → all pass
**Validate:** none

### Task 24: Tests list and test detail

**Tier:** standard
More than 300 non-test code lines (sortable list, detail with chart and badge, queries).
**Lane:** A
**Depends on:** T15, T16, T17, T18, T8
**Skills:** frontend-design, dataviz
**Role:** roles:tdd-implementer

**Files:**
- Create: `lib/db/queries/tests.ts`, `app/tests/page.tsx`, `app/tests/[id]/page.tsx`, `tests/dashboard/tests-pages.spec.ts`
- Test: `test/dashboard/queries-tests.test.ts`

**Interfaces:**
- Consumes: `flakeRate`, `durationRegression`, `percentile50` (T8), components (T15 to T17), `serverPlan` (T18).
- Produces:
  - `parseTestSort(v: string | undefined): "flake" | "failure" | "p50"`, defaulting to `flake`.
  - `listTests(db, sort, now): Promise<{ testKey, spec, title, executions, flakeRate, failureRate, p50Ms }[]>` over trusted runs from the last 14 days.
  - `getTest(db, testKey, now): Promise<{ test: { testKey, spec, title, project }; outcomes: Outcome[]; durations: { label, value }[]; regression: { regressed: boolean; ratio: number | null } } | null>`:
    - `outcomes` holds the last 30 trusted outcomes, newest first.
    - The regression compares the p50 of the last 7 days with the p50 of the 14 days before them.
    - A key that does not match `^[0-9a-f]{16}$` gives null.
  - Pages: a table sortable through `?sort=` links, and a detail page with `OutcomeStrip`, a duration `TrendChart` and a "Slower" badge when the test regressed.

- [ ] **Step 1: Write the failing tests** `test/dashboard/queries-tests.test.ts`:
  - `listTests sorts by each key`
  - `a PR run's failures change no flake rate, failure rate or p50`
  - `getTest flags the seeded test whose duration doubled and not a stable one`
  - `getTest returns null for an unknown key and for a non-hex key`
  - `parseTestSort defaults for an unknown value`
- [ ] **Step 2: Write the Playwright spec** `tests/dashboard/tests-pages.spec.ts`:
  - `sorting by p50 changes the URL and the first row`
  - `the slowed test shows the Slower badge`
  - `axe finds no serious or critical violations on both pages`
- [ ] **Step 3: Run** `npx vitest run test/dashboard/queries-tests.test.ts`. Expected: FAIL.
- [ ] **Step 4: Implement** per Interfaces.
- [ ] **Step 5: Run** the Step 3 command, `npx tsc`, `npm run build` and `E2E_PORT_BASE=3500 npx playwright test -c playwright.dashboard.config.ts tests/dashboard/tests-pages.spec.ts`. Expected: PASS.
- [ ] **Step 6: Commit**

```bash
git add lib/db/queries/tests.ts app/tests tests/dashboard/tests-pages.spec.ts test/dashboard/queries-tests.test.ts
git commit -m "feat(dashboard): tests list and test detail with regression badge"
```

### Task 25: Selection log

**Tier:** light
**Lane:** B
**Depends on:** T17, T18
**Skills:** frontend-design
**Role:** roles:tdd-implementer

**Files:**
- Create: `lib/db/queries/selection.ts`, `app/selection/page.tsx`, `tests/dashboard/selection.spec.ts`
- Test: `test/dashboard/queries-selection.test.ts`

**Interfaces:**
- Consumes: `RunTable`, `PrRunBadge`, `EmptyState` (T17), `serverPlan` (T18).
- Produces:
  - `listSelections(db, page: number): Promise<{ rows: { eventId, at, pr, mode, chosen: number, total: number, reasons: string[], followingRun: { id: string; trusted: boolean } | null }[]; total: number }>` returns 25 rows per page, newest first. `followingRun` is the earliest run with the same `pr` that started after the event.
  - The page shows the mode, chosen against total, the reasons, and a link to the following run with its "PR run" badge.

- [ ] **Step 1: Write the failing tests:**
  - `lists seeded selection events newest first`
  - `links the earliest later run of the same PR`
  - `a selection with no later run has followingRun null`
  - `an empty db gives no rows`
- [ ] **Step 2: Write the Playwright spec** `tests/dashboard/selection.spec.ts`:
  - `shows mode, chosen of total and reasons`
  - `the following-run link opens a run page with the PR run badge`
  - `axe finds no serious or critical violations`
- [ ] **Step 3: Run** `npx vitest run test/dashboard/queries-selection.test.ts`. Expected: FAIL.
- [ ] **Step 4: Implement** per Interfaces.
- [ ] **Step 5: Run** the Step 3 command, `npx tsc`, `npm run build` and `E2E_PORT_BASE=3600 npx playwright test -c playwright.dashboard.config.ts tests/dashboard/selection.spec.ts`. Expected: PASS.
- [ ] **Step 6: Commit**

```bash
git add lib/db/queries/selection.ts app/selection tests/dashboard/selection.spec.ts test/dashboard/queries-selection.test.ts
git commit -m "feat(dashboard): per-PR selection log"
```

### Task 26: Production guard view

**Tier:** standard
More than 300 non-test code lines (guard query module, page and two components).
**Lane:** C
**Depends on:** T15, T17, T18
**Skills:** frontend-design, dataviz
**Role:** roles:tdd-implementer

**Files:**
- Create: `lib/db/queries/guard.ts`, `app/production/page.tsx`, `components/guard-cluster-table.tsx`, `components/liveness-badge.tsx`, `tests/dashboard/production.spec.ts`
- Test: `test/dashboard/queries-guard.test.ts`

**Interfaces:**
- Consumes: `getDashboardEnv` (`guardStaleMinutes`) (T2), `TrendChart` (T15), `EmptyState` (T17), `serverPlan` (T18).
- Produces:
  - `parseGuardFilters(sp): { classes: ("user_facing"|"internal"|"noise")[] }` defaults to `user_facing` and `internal`. `?class=` may repeat.
  - `getGuardView(db, now, staleMinutes)` returns these fields:
    - `clusters: ClusterView[]`
    - `chronic: ClusterView[]`
    - `quiet: { fingerprint, title, kind: "cooldown" | "mute", until: string }[]`: only entries whose `until` is after `now`
    - `integrity: { ruleId, ok, observed, op, threshold, severity, issueUrl, checkedAt }[]`
    - `liveness: { lastSweepAt: string | null; stale: boolean; mode: string | null; errorSource: string | null }`: `stale` is true when there is no heartbeat or the latest one is older than `staleMinutes`
  - `ClusterView = { fingerprint, title, classification, severity, state, count, trend: { label, value }[], failureRatio, issueUrl, until: string | null }`.
  - `GuardClusterTable({ rows: ClusterView[] })` shows classification, severity, state, count with a text equivalent of its sparkline, ratio, until, and the issue link.
  - `LivenessBadge({ lastSweepAt, stale })` shows "last sweep at", a stale warning, or "no sweep recorded" when `lastSweepAt` is null.
  - The page shows the class filter, the clusters, the chronic list, cooldowns and mutes, integrity results and liveness.

- [ ] **Step 1: Write the failing tests** `test/dashboard/queries-guard.test.ts`:
  - `noise is hidden by default and shown with ?class=noise`
  - `the chronic list holds only chronic clusters`
  - `an active mute and cooldown are listed and an expired one is not`
  - `a failing integrity rule shows observed against threshold`
  - `stale is true at 181 minutes and false at 179 with the default threshold`
  - `no heartbeat gives lastSweepAt null and stale true`
  - `an empty db gives empty lists`
- [ ] **Step 2: Write the Playwright spec** `tests/dashboard/production.spec.ts` (seeded server):
  - `shows a chronic row`
  - `shows an active mute`
  - `shows a failing integrity rule`
  - `shows the stale warning`
  - `the noise filter changes the URL and adds the noise cluster`
  - `axe finds no serious or critical violations`
- [ ] **Step 3: Run** `npx vitest run test/dashboard/queries-guard.test.ts`. Expected: FAIL.
- [ ] **Step 4: Implement** per Interfaces.
- [ ] **Step 5: Run** the Step 3 command, `npx tsc`, `npm run build` and `E2E_PORT_BASE=3700 npx playwright test -c playwright.dashboard.config.ts tests/dashboard/production.spec.ts`. Expected: PASS.
- [ ] **Step 6: Commit**

```bash
git add lib/db/queries/guard.ts app/production components/guard-cluster-table.tsx components/liveness-badge.tsx tests/dashboard/production.spec.ts test/dashboard/queries-guard.test.ts
git commit -m "feat(dashboard): production guard view with clusters, integrity and liveness"
```

### Task 27: Phase 6 milestone

**Tier:** light
**Lane:** D
**Depends on:** T24, T25, T26
**Role:** coordinator

- [ ] **Step 1:** Run the phase check exactly as written under Phase 6. Expected: all pass. No commit.

## Phase 7: Agent writers and dashboard port
**Slice:** S13
**Branch:** exolar/07-agent-port
**Parent:** P2
**PR title:** feat(agent): in-process dashboard writers, event builders and the DashboardPort
**Stands alone because:** it adds the in-process writers, the event builders and the port with its fixture, but no tool calls them yet, so the agent behaves exactly as before. The next phase only adds calls. S13 is split into two phases because every tool lane uses the port and the builders.
**Phase check:** `npx vitest run test/dashboard/agent-writers.test.ts test/dashboard/dashboard-port.test.ts test/fixture-port.test.ts test/dashboard/event-builders.test.ts` → all pass; `npx tsc` clean; `npm run build` succeeds
**Validate:** none

### Task 28: In-process writers and trusted history

**Tier:** standard
A write that throws here would fail an agent tool, and the history read feeds triage verdicts.
**Lane:** A
**Depends on:** T6
**Role:** roles:tdd-implementer

**Files:**
- Create: `lib/db/agent.ts`
- Test: `test/dashboard/agent-writers.test.ts`

**Interfaces:**
- Consumes: `AgentEventSchema`, `TestHistory` (T2), `getDb` (T5), `storeAgentEvent` (T6).
- Produces:
  - `recordAgentEvent(event: AgentEvent, deps?: { env?: NodeJS.ProcessEnv; getDb?: () => Promise<Db>; log?: (msg: string) => void }): Promise<void>`:
    - It is a no-op when `DATABASE_URL` is unset.
    - It validates the event with `AgentEventSchema`.
    - Any error is logged as one line and swallowed.
  - `testHistory(testKeys: string[], specs?: string[], deps?): Promise<TestHistory[]>`:
    - It reads trusted runs only and returns the last 20 outcomes per key, newest first. `retryPassCount` is the count of `flaky` outcomes.
    - `specs` adds every test whose stored spec equals a given spec or ends with `/` followed by it, up to 50 tests.
    - It takes at most 100 keys.
    - It returns `[]` when `DATABASE_URL` is unset or on any error.

- [ ] **Step 1: Probe.** This is the spec's verify-at-implementation item.
  - Add a throwaway import of `lib/db/agent.ts` from an agent file and run `npm run build`.
  - Record whether the `withEve` agent bundle resolves the root module and its drizzle and pglite imports.
  - If it cannot, move the writers into a workspace package (`packages/dashboard-db/`, imported by both sides, with no HTTP) and adjust this task's paths before Step 2. Say which way it went in the commit body.
  - Remove the throwaway import.
- [ ] **Step 2: Write the failing tests** `test/dashboard/agent-writers.test.ts`:
  - `recordAgentEvent is a no-op without DATABASE_URL and never calls getDb`
  - `recordAgentEvent stores an event and a duplicate eventId stores one row`
  - `a getDb that throws is logged once and does not throw`
  - `an invalid event is logged and not stored`
  - `testHistory returns 20 newest outcomes and retryPassCount 8 for a test with 8 retry passes in 20`
  - `testHistory ignores PR runs`
  - `testHistory with specs adds the tests of that spec`
  - `testHistory returns [] without DATABASE_URL and when getDb throws`
- [ ] **Step 3: Run** `npx vitest run test/dashboard/agent-writers.test.ts`. Expected: FAIL.
- [ ] **Step 4: Implement** `lib/db/agent.ts` per Interfaces, with one grouped query for all keys.
- [ ] **Step 5: Run** the Step 3 command and `npx tsc`. Expected: PASS.
- [ ] **Step 6: Commit**

```bash
git add lib/db/agent.ts test/dashboard/agent-writers.test.ts
git commit -m "feat(dashboard): in-process agent event writer and trusted test history"
```

### Task 29: DashboardPort with real and fixture implementations

**Tier:** standard
A wrong switch between the fixture and the real implementation would let evals write to a real database.
**Lane:** A
**Depends on:** T28
**Role:** roles:tdd-implementer

**Files:**
- Modify: `agent/lib/ports.ts`, `agent/lib/fixture-port.ts`, `test/fixture-port.test.ts`
- Test: `test/dashboard/dashboard-port.test.ts`

**Interfaces:**
- Consumes: `getPorts()` and the fixture-dir convention (`QA_AGENT_FIXTURES`, `<dir>/.writes.json`) from the agent plan; `recordAgentEvent`, `testHistory` (T28).
- Produces:
  - `DashboardPort = { recordEvent(event: AgentEvent): Promise<void>; testHistory(testKeys: string[], specs?: string[]): Promise<TestHistory[]> }`.
  - `getPorts()` gains `dashboard: DashboardPort`:
    - The real implementation, in `agent/lib/ports.ts`, calls T28 in process.
    - The fixture implementation, in `agent/lib/fixture-port.ts`, is used whenever `QA_AGENT_FIXTURES` is set. It appends `{ op: "dashboard.recordEvent", event }` to `.writes.json` and reads `<dir>/dashboard/history.json`, returning `[]` when that file is absent.
    - Neither method throws.

- [ ] **Step 1: Write the failing tests.** In `test/fixture-port.test.ts` (fixture side):
  - `the dashboard fixture records { op: "dashboard.recordEvent", event } to .writes.json and never imports a database`
  - `the fixture testHistory reads dashboard/history.json and gives [] when absent`
  - `a fixture write failure does not throw`

  In `test/dashboard/dashboard-port.test.ts` (selection and real side):
  - `with QA_AGENT_FIXTURES set getPorts().dashboard is the fixture`
  - `without fixtures and without DATABASE_URL both methods resolve with no write`
- [ ] **Step 2: Run** `npx vitest run test/dashboard/dashboard-port.test.ts test/fixture-port.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** the additive changes to `agent/lib/ports.ts` and `agent/lib/fixture-port.ts`.
- [ ] **Step 4: Run** the Step 2 command, the agent plan's ports test file and `npx tsc`. Expected: PASS.
- [ ] **Step 5: Commit**

```bash
git add agent/lib/ports.ts agent/lib/fixture-port.ts test/fixture-port.test.ts test/dashboard/dashboard-port.test.ts
git commit -m "feat(agent): DashboardPort with in-process and fixture implementations"
```

### Task 30: Event builders and event ids

**Tier:** heavy
Contract other code parses: `AgentEventSchema` validates the payloads, and the ids are the idempotency key of every agent write.
**Lane:** B
**Depends on:** T2
**Role:** roles:tdd-implementer

**Files:**
- Create: `agent/lib/dashboard-events.ts`
- Test: `test/dashboard/event-builders.test.ts`

**Interfaces:**
- Consumes: `AgentEvent`, `AgentEventSchema` (T2); the agent's `Selection`, `Triage` and guard result types (agent plan).
- Produces:
  - `eventId(p: { sessionId: string; toolCallId: string; kind: AgentEvent["kind"]; key?: string }): string` is the `sha256` of the four parts joined by `\n`, cut to the first 32 hex characters. `key` is the fingerprint, the rule id or the test key.
  - Builders, each returning an `AgentEvent`, where `ids = { sessionId, toolCallId, at: string }`:
    - `selectionEvent(ids, pr, selection, total, ciRunId?)`
    - `triageEvent(ids, ciRunId, pr, triage, commentUrl?)`
    - `fixEvent(ids, ciRunId, n, pr, result)`
    - `guardClusterEvent(ids, cluster)`
    - `guardIntegrityEvent(ids, ruleResult)`
    - `guardHeartbeatEvent(ids, heartbeat)`
    - `guardBriefEvent(ids, brief)`
  - Builders cut strings to the schema caps, so a builder never yields an invalid event.
  - `historyLines(h: TestHistory[]): string[]` converts history into the investigator's `history: string[]` (agent `investigatorInput`): one line per test, `<spec> > <title>: <outcomes joined by ",", newest first>`, each line cut to 300 characters.

- [ ] **Step 1: Probe.** Read the eve workflow-tool context types and record where a step reads the session id and the tool call id. Name them in the commit body; the Phase 8 tasks read them there.
- [ ] **Step 2: Write the failing tests** `test/dashboard/event-builders.test.ts`:
  - `eventId is stable for the same parts and differs by kind and key`
  - `every builder's output parses with AgentEventSchema` (one per kind, seven in all)
  - `a 5000-char evidence or title is cut to the cap`
  - `guardClusterEvent maps the guard's state and classification names unchanged`
  - `historyLines gives "tests/checkout.spec.ts > pays: passed,flaky,failed" and [] for []`
- [ ] **Step 3: Run** `npx vitest run test/dashboard/event-builders.test.ts`. Expected: FAIL.
- [ ] **Step 4: Implement** `agent/lib/dashboard-events.ts`.
- [ ] **Step 5: Run** the Step 3 command and `npx tsc`. Expected: PASS.
- [ ] **Step 6: Commit**

```bash
git add agent/lib/dashboard-events.ts test/dashboard/event-builders.test.ts
git commit -m "feat(agent): dashboard event builders with deterministic event ids"
```

### Task 31: Phase 7 milestone

**Tier:** light
**Lane:** C
**Depends on:** T29, T30
**Role:** coordinator

- [ ] **Step 1:** Run the phase check exactly as written under Phase 7. Expected: all pass, and the build includes the agent. No commit.

## Phase 8: Tools record decisions
**Slice:** S13
**Branch:** exolar/08-tools-record
**Parent:** P7
**PR title:** feat(agent): record selection, triage, fix and guard decisions and read history
**Stands alone because:** each workflow tool calls the port in its own steps. With `DATABASE_URL` unset the agent behaves exactly as before, and with fixtures every eval records one event per decision. Each tool file is its own lane.
**Phase check:** `npx vitest run test/dashboard/record-selection.test.ts test/dashboard/record-triage.test.ts test/dashboard/record-fix.test.ts test/dashboard/record-guard-sweep.test.ts test/dashboard/record-integrity.test.ts` → all pass; `npx tsc` clean; `npx eve eval --list` lists `triage-history` and `guard-history`
**Validate:** none

### Task 32: select_tests records its decision

**Tier:** light
**Lane:** A
**Depends on:** T29, T30
**Role:** roles:tdd-implementer

**Files:**
- Modify: `agent/tools/select_tests.ts`
- Test: `test/dashboard/record-selection.test.ts`

**Interfaces:**
- Consumes: `getPorts().dashboard` (T29), `selectionEvent`, `eventId` (T30).
- Produces: a final `"use step"` in `select_tests` that calls `dashboard.recordEvent(selectionEvent(...))` with the returned `Selection` and the catalog size. The tool's result is unchanged.

- [ ] **Step 1: Write the failing test** `test/dashboard/record-selection.test.ts`:
  - `with fixtures, one selection run records exactly one dashboard.recordEvent of kind selection that parses with AgentEventSchema`
  - `a port that rejects still returns the selection`
  - `re-running the step with the same ids records the same eventId`
- [ ] **Step 2: Run** `npx vitest run test/dashboard/record-selection.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** the step.
- [ ] **Step 4: Run** the Step 2 command, `npx tsc` and `npx eve eval --list`. Expected: PASS, and the earlier evals are still listed.
- [ ] **Step 5: Commit**

```bash
git add agent/tools/select_tests.ts test/dashboard/record-selection.test.ts
git commit -m "feat(agent): select_tests records its decision"
```

### Task 33: triage_run records and reads history

**Tier:** standard
Changes the triager's input message and instructions (prompt-like content) and adds an eval.
**Lane:** B
**Depends on:** T29, T30
**Role:** roles:tdd-implementer

**Files:**
- Modify: `agent/tools/triage_run.ts`, `agent/subagents/failure-triager/instructions.md`, `agent/lib/report.ts` (only if `Failure` lacks the project name)
- Create: `evals/triage-history.eval.ts`, `evals/fixtures/triage-history/report.json`, `evals/fixtures/triage-history/pr.json`, `evals/fixtures/triage-history/dashboard/history.json`
- Test: `test/dashboard/record-triage.test.ts`

**Interfaces:**
- Consumes: `getPorts().dashboard` (T29), `triageEvent` (T30), `testKey`, `testIdentity` (T2), `fenceUntrusted` (T2).
- Produces:
  - A step before the triager call:
    - It computes each failure's key with `testKey(spec, title, project)` under the identity rule. If `parsePlaywrightJson`'s `Failure` has no project, add `project: string`, filled from the report's `projectName`.
    - It calls `dashboard.testHistory(keys)`.
    - For each failing test, it appends that test's last 20 outcomes and its `retryPassCount` to the triager message, fenced as untrusted data.
    - With empty history the message is unchanged from before.
  - A final step that records `triageEvent`.
  - One paragraph added to the triager instructions: a test with a high recent retry-pass rate weighs toward `flaky`.

- [ ] **Step 1: Write the failing tests** `test/dashboard/record-triage.test.ts`:
  - `the key computed from a fixture report failure equals the key the reporter's buildRunPayload stores for the same test` (both read one Playwright JSON fixture)
  - `the triager message includes history only when history is non-empty`
  - `one triage run records one triage event that parses`
  - `a rejecting port still posts the comment`
- [ ] **Step 2: Write the eval** `evals/triage-history.eval.ts` with `useScenario("triage-history")`. The fixture history shows 8 of 20 recent runs passing on retry, for a failure whose output alone is ambiguous. The eval asserts that the comment classifies the failure `flaky` and that the recorded writes hold one triage event.
- [ ] **Step 3: Run** `npx vitest run test/dashboard/record-triage.test.ts`. Expected: FAIL.
- [ ] **Step 4: Implement** the steps and the instruction paragraph.
- [ ] **Step 5: Run** the Step 3 command, the agent plan's report and triage test files, `npx tsc` and `npx eve eval --list`. Expected: PASS, and `triage-history` is listed.
- [ ] **Step 6: Commit**

```bash
git add agent/tools/triage_run.ts agent/subagents/failure-triager/instructions.md agent/lib/report.ts evals/triage-history.eval.ts evals/fixtures/triage-history test/dashboard/record-triage.test.ts
git commit -m "feat(agent): triage_run reads trusted history and records its verdicts"
```

### Task 34: propose_fix records its outcome

**Tier:** light
**Lane:** C
**Depends on:** T29, T30
**Role:** roles:tdd-implementer

**Files:**
- Modify: `agent/tools/propose_fix.ts`
- Test: `test/dashboard/record-fix.test.ts`

**Interfaces:**
- Consumes: `getPorts().dashboard` (T29), `fixEvent` (T30).
- Produces: a final step that records `fixEvent` for every outcome that reached the fixer: an opened PR, or a refusal after a failing proof. It records nothing for a refusal before any model call.

- [ ] **Step 1: Write the failing test** `test/dashboard/record-fix.test.ts`:
  - `a verified passing proof records one fix event with opened true and the PR url`
  - `a failing proof records opened false`
  - `a non-writer refusal records nothing`
  - `a rejecting port still returns the PR url`
- [ ] **Step 2: Run** `npx vitest run test/dashboard/record-fix.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** the step.
- [ ] **Step 4: Run** the Step 2 command, `npx tsc` and `npx eve eval --list`. Expected: PASS.
- [ ] **Step 5: Commit**

```bash
git add agent/tools/propose_fix.ts test/dashboard/record-fix.test.ts
git commit -m "feat(agent): propose_fix records its outcome"
```

### Task 35: guard_sweep records clusters, heartbeat and brief and feeds the investigator

**Tier:** standard
The sweep is the guard's hot path: a write that throws or a history read that blocks would abort an hourly sweep.
**Lane:** D
**Depends on:** T29, T30
**Role:** roles:tdd-implementer

**Files:**
- Modify: `agent/tools/guard_sweep.ts`
- Create: `evals/guard-history.eval.ts`, `evals/fixtures/guard-history/errors.json`, `evals/fixtures/guard-history/issues.json`, `evals/fixtures/guard-history/catalog.json`, `evals/fixtures/guard-history/dashboard/history.json`
- Test: `test/dashboard/record-guard-sweep.test.ts`

**Interfaces:**
- Consumes: `getPorts().dashboard` (T29), `guardClusterEvent`, `guardHeartbeatEvent`, `guardBriefEvent`, `historyLines` (T30); `investigatorInput(c, release, history: string[])` (agent plan); from the agent plan, the sweep's cluster, state and heartbeat values and the catalog's `covers` matcher.
- Produces:
  - In mode `sweep`:
    - one `guard.cluster` per non-noise cluster after its action (state, cooldown or mute end, issue URL)
    - one `guard.heartbeat` at the end
    - before each investigator call, `dashboard.testHistory([], specs)` for the catalog specs whose `covers` match the cluster's top app frame. The call becomes `investigatorInput(cluster, release, historyLines(history))`, so the investigator gets `[]` when there is no history.
  - In mode `brief`: one `guard.brief`.
  - The tool's results are unchanged.

- [ ] **Step 1: Write the failing test** `test/dashboard/record-guard-sweep.test.ts`:
  - `a sweep with two clusters records two guard.cluster and one guard.heartbeat, all parsing`
  - `a re-run with the same ids records the same eventIds`
  - `the investigator input's history holds one "spec > title: outcomes" line per matching test and [] when the port gives []`
  - `brief mode records one guard.brief`
  - `a rejecting port still returns the sweep result`
- [ ] **Step 2: Write the eval** `evals/guard-history.eval.ts` with `useScenario("guard-history")`. It uses a critical cluster whose top frame maps to checkout specs, and asserts that the recorded writes hold a `guard.cluster` and a `guard.heartbeat`, and that the investigator was called.
- [ ] **Step 3: Run** `npx vitest run test/dashboard/record-guard-sweep.test.ts`. Expected: FAIL.
- [ ] **Step 4: Implement** the steps.
- [ ] **Step 5: Run** the Step 3 command, the agent plan's sweep test files, `npx tsc` and `npx eve eval --list`. Expected: PASS, and `guard-history` is listed.
- [ ] **Step 6: Commit**

```bash
git add agent/tools/guard_sweep.ts evals/guard-history.eval.ts evals/fixtures/guard-history test/dashboard/record-guard-sweep.test.ts
git commit -m "feat(agent): guard_sweep records clusters, heartbeat and brief"
```

### Task 36: integrity_check records results and heartbeat

**Tier:** light
**Lane:** E
**Depends on:** T29, T30
**Role:** roles:tdd-implementer

**Files:**
- Modify: `agent/tools/integrity_check.ts`
- Test: `test/dashboard/record-integrity.test.ts`

**Interfaces:**
- Consumes: `getPorts().dashboard` (T29), `guardIntegrityEvent`, `guardHeartbeatEvent` (T30).
- Produces: one `guard.integrity` per evaluated rule and one `guard.heartbeat` with mode `integrity`. Nothing is recorded when the tool returns `skipped`.

- [ ] **Step 1: Write the failing test** `test/dashboard/record-integrity.test.ts`:
  - `three rules record three guard.integrity events and one heartbeat with mode integrity, all parsing`
  - `skipped records nothing`
  - `a rejecting port still returns the result`
- [ ] **Step 2: Run** `npx vitest run test/dashboard/record-integrity.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** the steps.
- [ ] **Step 4: Run** the Step 2 command, `npx tsc` and `npx eve eval --list`. Expected: PASS.
- [ ] **Step 5: Commit**

```bash
git add agent/tools/integrity_check.ts test/dashboard/record-integrity.test.ts
git commit -m "feat(agent): integrity_check records rule results and heartbeat"
```

### Task 37: Phase 8 milestone

**Tier:** light
**Lane:** F
**Depends on:** T32, T33, T34, T35, T36
**Role:** coordinator

- [ ] **Step 1:** Run the phase check exactly as written under Phase 8. Expected: all pass. No commit. The live `npm run eval` stays the agent plan's last task, so U3's eval acceptance runs there and under After Merge.

## Phase 9: Ask panel, read auth and the unified guide
**Slice:** S14
**Branch:** exolar/09-ask-panel-auth
**Parent:** P3, P5, P6, P8
**PR title:** feat(dashboard): tool-less Ask qa-lead panel, login gate and dashboard setup docs
**Stands alone because:** the panel is off in public mode, and the pages work without it. The panel principal, the tool resolver, the login gate and the Ask route are disjoint lanes. The closing task writes the dashboard sections of the agent's single guide and `.env.example`.
**Phase check:** `npx vitest run test/dashboard/panel-auth.test.ts test/dashboard/dynamic-tools.test.ts test/dashboard/auth-gate.test.ts test/dashboard/ask-route.test.ts test/dashboard/docs-dashboard.test.ts test/env-example.test.ts` → all pass; `npx tsc` clean; `npm run build` succeeds; `npx playwright test -c playwright.dashboard.config.ts tests/dashboard/login.spec.ts tests/dashboard/ask.spec.ts` → all pass
**Validate:** none

### Task 38: panelAuth and the eve channel order

**Tier:** heavy
Security: an authenticator that admits a principal into the agent channel (`agent/lib/panel-auth.ts`, `agent/lib/eve-auth.ts`).
**Lane:** A
**Depends on:** T3
**Role:** roles:tdd-implementer

**Files:**
- Create: `agent/lib/panel-auth.ts`
- Modify: `agent/lib/eve-auth.ts`, `test/eve-channel.test.ts`
- Test: `test/dashboard/panel-auth.test.ts`

**Interfaces:**
- Consumes: `verifyPanelToken` (T3); `withAuthChallenges`, `type AuthFn` from `eve/channels/auth`; `buildEveAuth(cfg)` in `agent/lib/eve-auth.ts` (agent plan T3, with `ciOidcConfig` from T11), whose array is `[vercelOidc(), oidc(...), withToolStubs(localDev())]`.
- Produces:
  - `PANEL_AUTHENTICATOR = "dashboard-panel"`.
  - `panelAuth(env?: NodeJS.ProcessEnv): AuthFn<Request>`, wrapped with `withAuthChallenges(..., [{ scheme: "Bearer" }])`:
    - It returns `null` for a missing bearer, or for any bearer that `verifyPanelToken` rejects, so the next entry runs.
    - It returns `null` for every request when `EXOLAR_PUBLIC_READ=1`.
    - Otherwise it returns `{ authenticator: "dashboard-panel", principalType: "user", principalId: "dashboard-panel:<nonce>", attributes: { runId } }`, never with `allowToolStubs`.
  - `isPanelAuth(auth: { authenticator?: string } | null | undefined): boolean`.
  - `buildEveAuth` returns `[panelAuth(), vercelOidc(), oidc(...), withToolStubs(localDev())]`. `agent/channels/eve.ts` is unchanged.

- [ ] **Step 1: Probe.** Read the `AuthFn` and session-auth d.ts files and the "Custom verifiers" section of `guides/auth-and-route-protection.md`. Confirm the returned shape, that `null` passes to the next entry, and that `principalType: "user"` is accepted. Record the findings in the commit body.
- [ ] **Step 2: Write the failing tests** `test/dashboard/panel-auth.test.ts`:
  - `a Request with a valid panel bearer yields authenticator dashboard-panel and the runId attribute`
  - `the same bearer with EXOLAR_PUBLIC_READ=1 yields null`
  - `expired, tampered and wrong-secret bearers yield null`
  - `a CI OIDC-shaped bearer and no header yield null`
  - `the result has no allowToolStubs`
  - `with EXOLAR_PUBLIC_READ=1 a valid panel bearer gets no principal from any entry of buildEveAuth, vercelOidc included`

  In `test/eve-channel.test.ts`, the order assertion becomes `panelAuth, vercelOidc, oidc, localDev`, and `no none() entry exists` stays.
- [ ] **Step 3: Run** `npx vitest run test/dashboard/panel-auth.test.ts`. Expected: FAIL.
- [ ] **Step 4: Implement** `agent/lib/panel-auth.ts` and the `buildEveAuth` edit.
- [ ] **Step 5: Run** the Step 3 command, `npx vitest run test/eve-channel.test.ts`, `npx tsc` and `npm run build`. Expected: PASS.
- [ ] **Step 6: Commit**

```bash
git add agent/lib/panel-auth.ts agent/lib/eve-auth.ts test/eve-channel.test.ts test/dashboard/panel-auth.test.ts
git commit -m "feat(agent): dashboard-panel principal verified by the panel HMAC"
```

### Task 39: Dynamic tool resolver

**Tier:** heavy
Security: the gate that keeps all six workflow tools away from the panel principal (`agent/tools/dynamic.ts`), and it moves six live tools.
**Lane:** A
**Depends on:** T38, T32, T33, T34, T35, T36
**Role:** roles:tdd-implementer

**Files:**
- Create: `agent/tools/dynamic.ts`
- Delete: `agent/tools/select_tests.ts`, `agent/tools/triage_run.ts`, `agent/tools/propose_fix.ts`, `agent/tools/guard_sweep.ts`, `agent/tools/integrity_check.ts`, `agent/tools/guard_command.ts`
- Modify: `test/agent-config.test.ts`, `test/select-tests-tool.test.ts`, `test/triage-tool.test.ts`, `test/propose-fix-tool.test.ts`, `test/guard-sweep-tool.test.ts`, `test/integrity-tool.test.ts`, `test/guard-command-tool.test.ts`, `test/dashboard/record-selection.test.ts`, `test/dashboard/record-triage.test.ts`, `test/dashboard/record-fix.test.ts`, `test/dashboard/record-guard-sweep.test.ts`, `test/dashboard/record-integrity.test.ts` (the files that import a deleted tool file or list `agent/tools/`; Step 1's grep confirms the list)
- Test: `test/dashboard/dynamic-tools.test.ts`

**Interfaces:**
- Consumes: `isPanelAuth`, `panelAuth` (T38); the six tool bodies as they stand after Phase 8 (hence the dependency on T32 to T36); `defineDynamic` and `defineWorkflowTool` from eve; `authorizeCaller` (agent plan).
- Produces:
  - `agent/tools/dynamic.ts` holds six top-level consts named exactly `select_tests`, `triage_run`, `propose_fix`, `guard_sweep`, `integrity_check` and `guard_command`, with their bodies and steps moved verbatim.
  - It default-exports one `defineDynamic` resolver that returns `null` when `isPanelAuth(ctx.session.auth.current)`, and the six tools otherwise.
  - The root `agent.ts` keeps `defaultTools: false`. This task asserts it and does not edit it.

- [ ] **Step 1: Probe.**
  - Read the "Return a workflow tool" section of `guides/dynamic-capabilities/`. Confirm that workflow tools with `"use step"` functions compile from one resolver file, and that the map keys are the tool names.
  - If `npm run build` cannot serve the tools this way, stop and report it, because the panel design depends on it.
  - List the files to update with `grep -rl "agent/tools/" test evals`.
- [ ] **Step 2: Write the failing tests** `test/dashboard/dynamic-tools.test.ts`:
  - `the resolver returns null for a dashboard-panel auth`
  - `the exact result of panelAuth on a valid panel Request, fed to the resolver, yields null`
  - `the resolver returns exactly the six tools for a GitHub, schedule, CI and localDev auth`
  - `each writing tool's authorize step refuses a dashboard-panel principal with not allowed`
  - `agent/tools holds only dynamic.ts`
  - `agent.ts sets defaultTools false`
  - `every subagent agent.ts sets tool: false, test-fixer and investigator included`
  - `agent/ declares no connections, skills, deferred tools or subscribable events, and channels/slack.ts is allowed`
  - `the panel session's tool list is empty`
- [ ] **Step 3: Run** `npx vitest run test/dashboard/dynamic-tools.test.ts`. Expected: FAIL.
- [ ] **Step 4: Implement** the move, delete the six files, and point the imports found in Step 1 at the named consts.
- [ ] **Step 5: Run** the Step 3 command, the test files listed in Step 1, `npx tsc`, `npm run build` and `npx eve eval --list`. Expected: PASS, and every earlier eval is still listed. If an eval stops matching by tool name, report it; do not edit it.
- [ ] **Step 6: Commit**

```bash
git add agent/tools test evals test/dashboard/dynamic-tools.test.ts
git commit -m "feat(agent): serve the six workflow tools from one resolver hidden from the panel"
```

### Task 40: Login and page gate

**Tier:** heavy
Security: the session login and the gate on every page (`proxy.ts`, `lib/auth-gate.ts`).
**Lane:** B
**Depends on:** T3, T9, T18
**Skills:** frontend-design
**Role:** roles:tdd-implementer

**Files:**
- Create: `lib/auth-gate.ts`, `app/login/page.tsx`, `app/login/actions.ts`, `tests/dashboard/login.spec.ts`
- Modify: `proxy.ts`
- Test: `test/dashboard/auth-gate.test.ts`

**Interfaces:**
- Consumes: `signSession`, `verifySession`, `SESSION_COOKIE`, `SESSION_MAX_AGE_S`, `verifyPassword` (T3), `getDashboardEnv` (T2), `proxy` and matcher (T9), the `private` server (T18).
- Produces:
  - `gateDecision(i: { pathname: string; publicRead: boolean; cookieValid: boolean }): "allow" | "login" | "unauthorized"`:
    - Public read allows pages.
    - A page without a valid cookie gets `login`, and an `/api/` path gets `unauthorized`.
    - `/login` gets `allow`.
  - `safeNext(v: string | null): string` keeps a path that starts with exactly one `/`, and returns `/` otherwise.
  - `proxy` keeps the theme logic, then applies the gate: `login` redirects to `/login?next=`, and `unauthorized` answers 401 JSON. The matcher is unchanged.
  - The login action:
    - checks `verifyPassword(pw, env.adminPasswordHash)`
    - sets the cookie (`httpOnly`, `sameSite: "lax"`, `secure` on https, 7 days)
    - redirects to `safeNext`
    - When the hash or the secret is unset, it always fails with the same generic message.

- [ ] **Step 1: Write the failing tests** `test/dashboard/auth-gate.test.ts`:
  - `public read allows pages`
  - `a page without a cookie is login and with a valid cookie allow`
  - `/api/ask without a cookie is unauthorized`
  - `with no session secret every non-public page is login`
  - `tampered or expired cookies are login`
  - `safeNext keeps /runs/abc and drops https://evil.test, //evil.test and /\\evil`
  - `the matcher leaves /eve/v1/sessions, /api/ingest/runs and /login ungated`
  - `the login action sets an httpOnly lax cookie for the right password and none for a wrong one`
- [ ] **Step 2: Write the Playwright spec** `tests/dashboard/login.spec.ts` (private server):
  - `an anonymous visit to / lands on /login`
  - `a wrong password stays with an error`
  - `the right password reaches /`
  - `a tampered cookie lands on /login`
  - `the public server needs no login`
- [ ] **Step 3: Run** `npx vitest run test/dashboard/auth-gate.test.ts`. Expected: FAIL.
- [ ] **Step 4: Implement** per Interfaces.
- [ ] **Step 5: Run** the Step 3 command, `npx tsc`, `npm run build` and `E2E_PORT_BASE=3800 npx playwright test -c playwright.dashboard.config.ts tests/dashboard/login.spec.ts`. Expected: PASS.
- [ ] **Step 6: Commit**

```bash
git add lib/auth-gate.ts app/login proxy.ts tests/dashboard/login.spec.ts test/dashboard/auth-gate.test.ts
git commit -m "feat(dashboard): signed-cookie login and page gate"
```

### Task 41: Ask qa-lead route and panel

**Tier:** heavy
Security: a server route that signs the agent bearer, spends model credit and puts untrusted text into a prompt (`app/api/ask/**`).
**Lane:** C
**Depends on:** T3, T22
**Skills:** frontend-design
**Role:** roles:tdd-implementer

**Files:**
- Create: `lib/ask/context.ts`, `lib/ask/handler.ts`, `app/api/ask/route.ts`, `components/ask-agent.tsx`, `tests/dashboard/ask.spec.ts`
- Modify: `app/runs/[id]/page.tsx`
- Test: `test/dashboard/ask-route.test.ts`

**Interfaces:**
- Consumes: `signPanelToken`, `verifySession`, `SESSION_COOKIE` (T3), `fenceUntrusted`, `getDashboardEnv` (T2), `getRun` (T22), `Client` from `eve/client`.
- Produces:
  - `buildAskContext(run: RunDetail): string` holds the run id, status, failures, classifications and evidence, with every untrusted string passed through `fenceUntrusted`. It ends with the line "answer only from this context; say so when it does not contain the answer".
  - `createAskHandler(deps: { env; getRun; client: (opts: { url: string; token: string }) => { ask(message: string): Promise<string> } }): (req: Request) => Promise<Response>`, which answers:
    - 404 when `publicRead` is on
    - 401 without a valid session cookie
    - 400 unless the body is `{ runId: uuid, question: string 1..1000 }`
    - 404 for an unknown run
    - otherwise 200 `{ answer }`: it signs a 60-second panel token for that run id and calls the agent at the request's own origin with the context message plus the question
    - 502 `{ error }` with no stack when the agent fails
  - `AskAgent({ runId })` is a client component that posts to `/api/ask`. It is rendered on `/runs/[id]` only when `publicRead` is false.

- [ ] **Step 1: Probe.** Read `node_modules/eve/docs/client` for how to construct `Client`, the bearer option and the one-shot send-and-read call. Record the names in the commit body.
- [ ] **Step 2: Write the failing tests** `test/dashboard/ask-route.test.ts`:
  - `public read answers 404 and never calls the client`
  - `no cookie answers 401`
  - `an invalid body and a 1001-char question answer 400`
  - `an unknown run answers 404`
  - `a valid request sends a bearer that verifyPanelToken accepts for that run id within 60 s`
  - `the context fences a title containing a triple backtick and an "ignore previous instructions" error`
  - `an agent error answers 502 without a stack`
- [ ] **Step 3: Write the Playwright spec** `tests/dashboard/ask.spec.ts`:
  - `on the private server, signed in, the panel shows a stubbed /api/ask answer` (stub with `page.route`)
  - `on the public server the panel is absent and POST /api/ask answers 404`
- [ ] **Step 4: Run** `npx vitest run test/dashboard/ask-route.test.ts`. Expected: FAIL.
- [ ] **Step 5: Implement** per Interfaces.
- [ ] **Step 6: Run** the Step 4 command, `npx tsc`, `npm run build` and `E2E_PORT_BASE=3900 npx playwright test -c playwright.dashboard.config.ts tests/dashboard/ask.spec.ts`. Expected: PASS.
- [ ] **Step 7: Commit**

```bash
git add lib/ask app/api/ask components/ask-agent.tsx app/runs/[id]/page.tsx tests/dashboard/ask.spec.ts test/dashboard/ask-route.test.ts
git commit -m "feat(dashboard): Ask qa-lead panel through a short-lived panel token"
```

### Task 42: Dashboard sections of the unified guide and .env.example

**Tier:** light
**Lane:** D
**Depends on:** T39, T40, T41, T14, T27
**Role:** roles:tdd-implementer

**Files:**
- Modify: `README.md`, `docs/01-quickstart.md`, `docs/02-connect-setup.md`, `docs/03-deploy.md`, `docs/06-design.md`, `.env.example`
- Test: `test/dashboard/docs-dashboard.test.ts`

**Interfaces:**
- Consumes: the agent plan's single guide (`docs/01` to `docs/06`), `.env.example` and `test/env-example.test.ts`; every name in `lib/env.ts` (T2); the ingest route and reporter (P3, milestone T14) and the guard view (P6, milestone T27) that the guide documents.
- Produces: dashboard sections added to the existing guide only, never a separate guide:
  - README: what the dashboard shows, `npm run dev` then `npm run seed`, and a placeholder for the demo link, filled in under After Merge.
  - Quickstart: PGlite local dev, the seed, and `npm run test:dashboard`.
  - Connect setup:
    - There is no dashboard connector.
    - The ingest route reuses the agent's `oidc()` pins and `id-token: write`.
    - Preview needs the Trusted Sources rule.
    - The reporter takes a `url` and an `audience`.
  - Deploy:
    - Neon through the Vercel Marketplace and `npm run db:migrate`.
    - The `EXOLAR_*` variables and `npm run hash-password`.
    - The `EXOLAR_PUBLIC_READ=1` demo, with the panel off.
    - A Vercel Firewall rate-limit rule for `/api/ingest/runs`, `/api/ask` and `/login`.
    - The unified diagram, now including the dashboard.
  - Design: the trust rule, the reliability formula, and a note that mute and cooldown state on `/production` refreshes only on the next sweep.
  - `.env.example` lists `DATABASE_URL`, `EXOLAR_ADMIN_PASSWORD_HASH`, `EXOLAR_SESSION_SECRET`, `EXOLAR_PUBLIC_READ`, `EXOLAR_GUARD_STALE_MINUTES` and `QA_AGENT_DEFAULT_BRANCH`, with empty secret values.

- [ ] **Step 1: Write the failing test** `test/dashboard/docs-dashboard.test.ts`:
  - `the guide covers Neon Marketplace, the ingest oidc pins, the Firewall rate-limit rule and every EXOLAR_ variable`
  - `no guide file (docs/0*.md, README.md, .env.example) mentions EXOLAR_URL, EXOLAR_INGEST_KEY, EXOLAR_AGENT_KEY, EXOLAR_PANEL_TOKEN, QA_AGENT_DASHBOARD_CONNECTOR, QA_AGENT_PANEL_CONNECTOR or /api/ingest/events`
  - `no second setup guide exists (no docs/*dashboard*.md)`
  - `.env.example lists every name read by lib/env.ts`
- [ ] **Step 2: Run** `npx vitest run test/dashboard/docs-dashboard.test.ts test/env-example.test.ts`. Expected: FAIL.
- [ ] **Step 3: Write** the sections and the `.env.example` lines, with no em dashes.
- [ ] **Step 4: Run** the phase check exactly as written under Phase 9; this task is the milestone. Expected: all pass, and the build succeeds.
- [ ] **Step 5: Commit**

```bash
git add README.md docs/01-quickstart.md docs/02-connect-setup.md docs/03-deploy.md docs/06-design.md .env.example test/dashboard/docs-dashboard.test.ts
git commit -m "docs: dashboard sections of the unified setup guide and env example"
```

## After Merge

- [ ] Provision Neon through the Vercel Marketplace on the personal team (`vc personal`), with a branch for the demo deployment. Expected: `DATABASE_URL` injected for production, and a separate URL for the demo branch.
- [ ] Set the secret env vars, after reading the Vercel env CLI gotchas before `env add`:
  - `EXOLAR_ADMIN_PASSWORD_HASH`, from `npm run hash-password -- '<password>'`
  - `EXOLAR_SESSION_SECRET`, 32 random bytes in hex
  - `EXOLAR_GUARD_STALE_MINUTES`, only if it is not 180

  Expected: `vc personal env ls` lists them, and no `EXOLAR_URL`, ingest key or panel token exists.
- [ ] Run the Neon live check, the one live check of the Neon driver path:
  - Run `DATABASE_URL=<neon url> npm run db:migrate`. Expected: exit 0 and seven tables.
  - Run the demo suite in CI on a push to `main`. Expected: the run appears on `/runs` with no "PR run" badge.
  - Run it on a PR. Expected: the run carries the badge and moves no score.
- [ ] Deploy from the root with `eve deploy` (build command `next build`). Expected: the app and the agent share one domain, and `/eve/v1/*` and `/api/ingest/runs` are not redirected to `/login`.
- [ ] Run the panel live check on the private deployment: sign in, open a seeded failed run, and ask "why did this fail?". Expected: an answer that quotes the stored classification, and the session shows zero tool calls.
- [ ] Run the live `npm run eval` with the AI Gateway key, after the agent plan's own live eval. Expected: `triage-history` classifies the failure `flaky`, `guard-history` passes, and every earlier eval still passes.
- [ ] Set up the demo deployment with `EXOLAR_PUBLIC_READ=1` and run `EXOLAR_ALLOW_SEED=1 npm run seed` against the demo branch. Expected: pages load without login, the Ask panel is absent, and `/api/ask` answers 404. Link the demo from the README.
- [ ] Run `npm run lighthouse -- <demo url> <run id>`. Expected: four ok lines.
