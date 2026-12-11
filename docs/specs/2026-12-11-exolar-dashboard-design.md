# Exolar dashboard: design

Date: 2026-12-11. Owner: Agustín Montoya. Status: approved for autonomous execution by the owner ("recreate it with better design, same or better, integrated with the agent"). Amended 2026-12-11: integrations and inbound auth go through Vercel Connect, and `/production` becomes the guard view. Amended again 2026-12-11 after audit: agent and dashboard are one deployment, so there is no HTTP layer between them; CI ingest authenticates with GitHub Actions OIDC; no Connect connector exists for the dashboard.

## Intent

**Outcome:** rebuild Exolar, the owner's Playwright analytics dashboard, from scratch inside `eve-qa-agent` as the agent's own web app: it ingests Playwright runs, shows suite health, and shows what the agent decided (test selection, failure triage, fix PRs, the production guard), with a better design than the old one. Nothing is copied from the old Exolar repo (it held client data and is now private); only its feature ideas carry over.

**Success criteria:**
1. `npm run dev` (`next dev` with `withEve` from `eve/next`) serves the dashboard and the agent together, and after `npm run seed` the dashboard shows 30 days of synthetic history for the demo app.
2. The Playwright reporter in this repo posts a real demo-suite run and it is visible on the next page load after the suite ends.
3. Every agent decision written through the ports appears on the matching run, PR or guard view, and the run page has an "Ask qa-lead" panel that talks to the agent about that run.
4. Lighthouse CLI against `next start` with seed data: accessibility 95 or more and CLS below 0.1 on `/` and `/runs/[id]`, run once with `?theme=light` and once with `?theme=dark` (the app honours that query and stores it in a cookie).
5. A public deployment with synthetic data only can serve as a live demo.

**Assumptions (mine):** Next.js 16 and React 19 app at the repo root beside `agent/`, wired with `withEve` from `eve/next` (docs: `concepts/project-structure.mdx`, `guides/frontend/nextjs.mdx`), so one Vercel deployment runs both. This changes the agent spec's scripts: `dev` becomes `next dev`, `build` becomes `next build` (which builds the agent through `withEve`); `eval` and `typecheck` stay. The agent spec's out-of-scope line "Exolar reporting" is replaced by a pointer to this spec. Integrations go through Vercel Connect, as described in the agent spec ("Connect and inbound auth"), and inbound CI calls use GitHub Actions OIDC verified by eve's `oidc()`; the one exception is the database: Neon Postgres comes through the Vercel Marketplace with Drizzle (`DATABASE_URL` injected), because Connect issues provider API tokens and a Postgres connection string is a Marketplace resource, not a token. shadcn/ui and shadcnblocks Pro blocks for UI (owner rule), Recharts through shadcn charts. Single team per deployment (the agent is one deploy per team), so no multi-tenancy.

## What carries over from the old Exolar, and what is cut

| Old feature | Here |
|---|---|
| Run ingestion from a Playwright reporter | Kept: `packages/reporter`, GitHub Actions OIDC token |
| Pass rate, durations, trends | Kept: overview with 30-day trends |
| Reliability score (0 to 100) | Kept, with the formula written down (below) |
| Flaky detection | Kept: passed-on-retry rate per test over a window |
| Duration regression alerts | Kept as a badge on the test page (p50 now vs p50 of the previous 14 days, +50 % flags) |
| AI failure classification | Now the agent's `triage_run`: shown, not recomputed |
| Auto-heal | Now the agent's `propose_fix`: the fix PR is linked |
| Bug reports to GitHub | Now `guard_sweep` and triage: issues linked |
| Failure clustering by embeddings | Cut in v1: the triage classification and the guard fingerprints cover the need; can be added later |
| Multi-tenant orgs, RLS, API key management UI | Cut: one deploy per team |
| R2 artifact storage | Cut: link to the CI run's artifacts instead |
| Redis rate limit | Cut: Vercel Firewall rate limit rule documented instead |
| MCP server | Cut in v1: the agent itself is the conversational surface; its eve MCP channel can be added later |

## Architecture

```
Playwright (CI) ── packages/reporter (GitHub Actions OIDC) ──► POST /api/ingest/runs ──┐
qa-lead workflow steps ── lib/db writers (in process, same deployment) ────────────────┤──► Neon Postgres (Drizzle, Marketplace)
                                                                                       │
Browser ◄── Next.js app (app/) server components ◄── lib/db queries ◄──────────────────┘
   └── "Ask qa-lead" panel ── /api/ask ── eve client + short HMAC (same deployment) ──► agent/
```

- **Test identity:** `testKey = sha256(spec + "\n" + title + "\n" + project).slice(0, 16)`, computed by one shared function in `lib/test-key.ts` used by the reporter, the ingest schema and the agent, so rows join.
- **Ingest API** (one route handler, Node runtime): `POST /api/ingest/runs` takes a run with its results. It verifies the caller with the same documented `oidc()` as the agent's eve channel (`guides/auth-and-route-protection.md`, "`oidc()`"; `evals/ci.mdx`): issuer `https://token.actions.githubusercontent.com`, `audiences: [QA_AGENT_CI_AUDIENCE]`, and the pinned `repository` and `workflow` claims (`QA_AGENT_CI_REPOSITORY`, `QA_AGENT_CI_WORKFLOW`, the same config as the agent spec's "Connect and inbound auth") (no `ref` pin: the selection action and the reporter run on pull requests too, so `ref` cannot be an auth rule). Every authenticated run is stored; the verified token's `ref` claim (projected onto `attributes`, never read from the request body) sets trust: `runs.ref` keeps it, and `runs.trusted` is true only when it equals `refs/heads/<QA_AGENT_DEFAULT_BRANCH>` (default `main`). A pull request run, which any collaborator can shape, is stored with `trusted=false` and can never move any aggregate: every aggregate (reliability score, pass-rate and duration trends, flake rate, per-test failure rate and p50, the duration-regression badge, `testHistory`) reads trusted runs only, and PR runs appear only in run lists, run detail and `/selection`; the dashboard shows it with a "PR run" badge, and agent events (triage, fix PR, selection) attach to it like any run. The repository stores no long-lived Vercel secret. The route accepts only that principal (`isCiPrincipal`) and `localDev()`; there are no shared ingest keys. The production route has no Deployment Protection by default, so this check is the only gate; Preview deployments additionally need the Trusted Sources rule from `evals/ci.mdx`. The reporter in CI mints its token with `getIDToken(audience)` from `@actions/core` (the workflow grants `id-token: write`); a fork PR run has no token and the reporter prints one line and skips. There is no events route and no history route: the agent writes and reads in process (next bullet). Bodies are validated with Zod. A run is idempotent on `(source, externalId)`; an event is idempotent on `eventId` (unique column), which the agent builds from session id, tool call id and event kind, so a re-run step does not duplicate it.
- **Untrusted text:** test titles, error messages and stack traces from ingest are rendered only as React-escaped text, never as HTML, and are wrapped as quoted data (fenced and labeled "untrusted test output") whenever they are put in a message to the agent.
- **Agent writes in process:** agent and dashboard are one `withEve` deployment, so workflow steps call `lib/db` writers directly (`recordAgentEvent(event)`, `testHistory(testKeys)` in `lib/db/agent.ts`, which reads trusted runs only) and there is no `DashboardPort` HTTP layer, no dashboard connector and no `EXOLAR_URL`. `agent/lib/ports.ts` keeps a `dashboard: DashboardPort` with exactly those two methods only so evals can swap in a fixture implementation (records to `.writes.json`, reads `fixtures/dashboard/history.json`); the real implementation is the direct `lib/db` call and is a no-op when `DATABASE_URL` is unset. A failed write never fails the tool: it is logged and skipped. **Verify at implementation:** that agent workflow code can import the root `lib/db` module in the `withEve` build; if the agent bundle cannot, move the writers to a workspace package both import, with no HTTP.
- **Agent reads history:** a `triage_run` step calls `dashboard.testHistory(testKeys)` (which returns `[]` on any failure or when `DATABASE_URL` is unset) and puts each failing test's last 20 outcomes in the message it sends to `failure-triager`. The subagent gets no new tool. A test with a high recent retry-pass rate is weighed as flaky. With no dashboard, triage works as before.
- **Pages** (server components, URL state for filters):
  - `/` Overview: reliability score, pass rate and duration trends (30 days), latest runs, top flaky tests, agent activity feed (last 20 events).
  - `/runs` and `/runs/[id]`: run list with filters (status, date range, trusted or PR runs; untrusted runs carry a "PR run" badge); run detail with failures grouped by spec, each with the agent's classification, confidence, evidence quote, and fix PR link; the "Ask qa-lead" panel.
  - `/tests` and `/tests/[id]`: test list sortable by flake rate, failure rate, p50 duration; test detail with outcome strip, duration chart, regression badge.
  - `/selection`: per-PR selection log: mode, specs chosen vs total, reasons, and a link to the run that followed (a PR run, with its "PR run" badge).
  - `/production`: the guard view. Clusters with their classification (`user_facing`, `internal`, `noise`; a filter, `noise` hidden by default), severity, state (`new`, `open`, `chronic`, `muted`, `resolved`), count trend, failure ratio, cooldown or mute end and linked issue; a chronic list; active cooldowns and mutes; integrity rule results (rule, observed value against threshold, pass or fail, linked issue); and "last sweep at" from the latest heartbeat with a stale warning when it is older than `EXOLAR_GUARD_STALE_MINUTES` (default 180, three missed hourly sweeps). Data comes only from agent events (below).
- **Guard events** (all written by agent steps through `recordAgentEvent`, the envelope `{ eventId, kind, at, payload }`, idempotent on `eventId`; the agent builds the id from session id, tool call id and kind plus the fingerprint or rule id, so a re-run step stores one row):
  - `guard.cluster`: `{ fingerprint, title, classification: "user_facing" | "internal" | "noise", severity: "critical" | "high" | "low", state: "new" | "open" | "chronic" | "muted" | "resolved", count, failureRatio?, route?, release?, issueUrl?, cooldownUntil?, mutedUntil?, hypothesis? }`. Upserts `prod_clusters` on `fingerprint`.
  - `guard.integrity`: `{ ruleId, ok, observed, op, threshold, severity, issueUrl? }`. Upserts `guard_integrity` on `ruleId` and keeps the last 50 results per rule.
  - `guard.heartbeat`: `{ sweepId, mode: "sweep" | "integrity", startedAt, durationMs, clusters, opened, commented, skipped, chronic, errorSource: "ok" | "disabled" | "failed" }`. Appends to `guard_sweeps`; the latest row drives liveness.
  - `guard.brief`: `{ date, open, chronic, internal, trend: { opened7d, closed7d }, postedTo: "slack" | "github", url? }`. Appends to `agent_events` only.
- **Ask qa-lead panel:** a client component that posts to a server route, `POST /api/ask`, which checks the login cookie and then talks to the agent in the same deployment with `Client` from `eve/client`, presenting a short-lived HMAC bearer it signs with `EXOLAR_SESSION_SECRET` (a few fields: expiry of 60 seconds, a nonce and the run id the panel was opened on). The browser never holds an agent credential. The eve channel's auth array is `[panelAuth(), vercelOidc(), oidc({ ...GitHub Actions, pinned }), localDev()]`: `panelAuth()` is a custom `AuthFn<Request>` (wrapped with `withAuthChallenges`, `guides/auth-and-route-protection.md`, "Custom verifiers") that recomputes the HMAC with `EXOLAR_SESSION_SECRET` in constant time, checks the expiry, and returns an auth with `authenticator: "dashboard-panel"` and `principalType: "user"`, or `null` for any other bearer so the next entry runs. It sits before `vercelOidc()` so a panel bearer is recognized first, and it rejects every request when `EXOLAR_PUBLIC_READ=1`. No Connect connector exists for the panel. **A panel session has no tools at all:** the root agent sets `defaultTools: false` and adds none back; the six workflow tools move from static files to top-level consts (named exactly `select_tests`, `triage_run`, `propose_fix`, `guard_sweep`, `integrity_check`, `guard_command`, since the const name is the workflow ID) in `agent/tools/dynamic.ts`, returned by one `defineDynamic` resolver that returns `null` for the `dashboard-panel` authenticator, and the old `agent/tools/<name>.ts` files are deleted (dynamic tools cannot share a name with static ones); while the panel exists the agent declares no connections, skills, deferred tools or subscribable channel events, because any of those makes eve add its catalog tools (`eve__search` and the rest) to every session; every declared subagent, `test-fixer` and `investigator` included, has `tool: false`. The guard's Slack channel (`channels/slack.ts`, `connectSlackCredentials`) and the inline Connect providers used by the error-source and integrity adapters add no catalog tools: a channel is not a connection, and an inline provider is resolved with `ctx.getToken` inside a step. Each writing tool's first step also refuses a `dashboard-panel` principal, so hiding is not the only guard. The panel answers only from its context message, which holds the run id, its failures and the agent's classifications as quoted untrusted data.
- **Auth for reading:** `EXOLAR_PUBLIC_READ=1` makes pages public (demo deployments) and **turns the Ask panel off**: it is not rendered, `/api/ask` returns 404, and `panelAuth()` rejects every request when the flag is set, so anonymous visitors can neither spend model credit nor reach the agent. Otherwise pages and `/api/ask` require a session cookie set by `/login`: the password is checked against `EXOLAR_ADMIN_PASSWORD_HASH` (scrypt, `salt:hash` hex) and the cookie is an HMAC-signed, httpOnly, SameSite=Lax value with `EXOLAR_SESSION_SECRET`, expiring after 7 days. `proxy.ts` matches every path except `/eve/v1/:path*` (agent channels: GitHub and Slack events, CI selection, `/api/ask`'s server call), `/api/ingest/runs`, `/login` and static assets; those verify OIDC tokens, the panel HMAC, or Connect and Vercel signatures themselves, or are public. The human login stays a password and a signed cookie with no user table: eve and Connect document no human sign-in for this app beyond writing a session `AuthFn`, and a single-operator dashboard needs no more.

### Reliability score

`score = round(100 × (0.5 × passRate + 0.3 × (1 − flakeRate) + 0.2 × durationStability))` over the last 14 days of trusted runs (`runs.trusted`, the default branch), where `passRate` = passed tests / executed tests, `flakeRate` = tests passed on retry / executed tests, `durationStability` = 1 − min(1, |p50 last 7 days − p50 previous 7 days| / p50 previous 7 days). Shown with its three parts on hover. Unit tested.

## Design direction

Calm operator console: dense but quiet. Neutral surfaces, one accent for the agent (its decisions are the thing to notice), status colors only for status (pass, fail, flaky, skipped), validated for color-blind contrast. Tabular numerals, monospace only for spec paths and errors. Every chart has a text equivalent (summary line or table). Empty states explain how to send the first run. Built from shadcn/ui and shadcnblocks Pro (dashboard shell, stat cards, data tables), then refined with the `frontend-design` and `dataviz` skills; no default-template look.

## Units

### U1: App shell and data layer
**Purpose:** the Next.js app beside the agent, the schema, and the query layer.
**Interface:** `next.config.ts` with `eve/next`; `app/layout.tsx` (shell, nav, theme); `db/schema.ts` (Drizzle: `runs` with `ref` and `trusted`, `test_cases`, `results`, `agent_events`, `prod_clusters`, `guard_integrity`, `guard_sweeps`); `db/migrations/`; `lib/db/queries.ts` (typed read functions per page); `lib/metrics.ts` (`reliabilityScore`, `flakeRate`, `durationRegression`, pure); `scripts/seed.ts` (30 days of synthetic runs for the demo suite, plus synthetic guard clusters, integrity results and heartbeats, deterministic with a seed).
**Depends on:** eve-qa-agent S1a.
**Acceptance:** `npm run build` builds app and agent; migrations apply to a Neon branch; `lib/metrics.ts` unit tests cover each formula and the empty-window case (untrusted runs excluded); seed is deterministic.

### U2: Ingest API and reporter
**Purpose:** get runs in (agent events are written in process, U3).
**Interface:** `app/api/ingest/runs/route.ts`, `lib/ingest/schemas.ts` (Zod), `lib/ingest/auth.ts` (the pinned `oidc()` verifier shared with the agent's channel config), `packages/reporter/` (a Playwright reporter: `['@eve-qa-agent/reporter', { url, audience }]`, gets a GitHub Actions OIDC token with `getIDToken(audience)`, posts once on `onEnd`, never fails the run, prints one line on failure or when no token exists).
**Depends on:** U1.
**Acceptance:** route tests: missing or invalid token 401, a valid OIDC token with the wrong audience, repository or workflow claim 401, a trust-flag case (a token whose `ref` is the default branch stores `trusted=true`, a pull request ref stores `trusted=false`, and a `trusted` field in the body is ignored), untrusted runs excluded from the score, flake rate and `testHistory` queries, invalid body 400 with field errors, duplicate run stored once; reporter test against a local server; demo suite run appears in the DB.

### U3: Agent integration
**Purpose:** the agent writes its decisions and reads history.
**Interface:** `lib/db/agent.ts` (`recordAgentEvent`, `testHistory`, direct Drizzle calls) and `DashboardPort` in `agent/lib/ports.ts` with `recordEvent(event: AgentEvent): Promise<void>` and `testHistory(testKeys: string[]): Promise<TestHistory[]>` (real: calls `lib/db/agent.ts` in process, no HTTP; no-op when `DATABASE_URL` is unset; fixture: records to `.writes.json` and reads `fixtures/dashboard/history.json`). Calls added in steps of `select_tests`, `triage_run`, `propose_fix`, `guard_sweep` (`guard.cluster`, `guard.heartbeat`, `guard.brief`, and the `testHistory` read that feeds the investigator's input: history of the specs whose `covers` match the cluster's top app frame, `[]` when absent) and `integrity_check` (`guard.integrity`, `guard.heartbeat`). Neither method throws.
**Depends on:** U1, agent S3 (selection), S4 (triage), S5 (guard core), S6 (fixer), S8 (guard integrity and reporting).
**Acceptance:** unit tests for the no-op (`DATABASE_URL` unset) and database-failure paths, and idempotency on `eventId`; existing evals still pass with the fixture port recording one event per decision (every guard event kind has a payload test against its Zod schema); one eval where history shows 8 of 20 recent runs passing on retry and the failure is classified `flaky`.

### U4: Pages
**Purpose:** the views.
**Interface:** the five page groups above, shared components in `components/` (StatCard, TrendChart, OutcomeStrip, ClassificationBadge, RunTable, EmptyState, GuardClusterTable, LivenessBadge).
**Depends on:** U1 (seed data is enough to build; U2 for live data).
**Acceptance:** Playwright tests in `tests/dashboard/` against seeded data: each page renders its key numbers (on `/production`: a chronic row, an active mute, a failing integrity rule, and the stale warning when the seeded latest heartbeat is older than the threshold), filters change the URL and the table, empty states show with an empty DB; axe checks pass; the Lighthouse CLI run of success criterion 4 passes.

### U5: Ask qa-lead panel and read auth
**Purpose:** talk to the agent from a run, and protect pages when not a demo.
**Interface:** `components/ask-agent.tsx`, `app/api/ask/route.ts`, `panelAuth()` and the `dashboard-panel` authenticator in `agent/channels/eve.ts` (HMAC with `EXOLAR_SESSION_SECRET`), `agent/tools/dynamic.ts` (the resolver), `defaultTools` in `agent/agent.ts`, `proxy.ts` checks for `EXOLAR_PUBLIC_READ` and the cookie, `app/login/`, `lib/session.ts`.
**Depends on:** U4, agent S1a (`eve.ts`), S8 (the six-tool set).
**Acceptance:** Playwright test with a stubbed `/api/ask` reply shows the answer; unit tests: the resolver returns `null` for a `dashboard-panel` auth context and the six tools for others, and each writing tool's guard refuses the panel principal; chained unit tests: `panelAuth()` given a `Request` carrying a valid HMAC bearer returns `authenticator: "dashboard-panel"` (and rejects it when `EXOLAR_PUBLIC_READ=1`), an expired, tampered or wrong-secret bearer and a CI OIDC token never yield the panel principal, `panelAuth()` is ordered before `vercelOidc()` in the channel's array, and that exact auth result fed to the resolver yields `null`; a static test that `agent/tools/` holds only `dynamic.ts` and that no connections, skills, deferred subagents or subscribable events are declared (the Slack channel file and the inline providers are allowed, and a test pins that the panel session's tool list is empty); `/eve/v1/*` and the ingest route is not redirected by `proxy.ts`; with public read on, the panel is absent and `/api/ask` returns 404; pages redirect to `/login` when not public and no cookie; a tampered cookie is rejected.

## Delivery Slices

Slice numbers continue after the agent spec's S1a, S1b and S2 to S8.

### S9: Shell, schema, metrics, seed
**Delivers:** U1.
**Units:** U1.
**Depends on:** agent S1a.
**Stands alone because:** a built app with schema and a seeded DB, no pages yet beyond the shell.
**Acceptance:** U1 acceptance.

### S10: Ingest and reporter
**Delivers:** U2; the demo Playwright config uses the reporter when `QA_AGENT_CI_AUDIENCE` and the ingest URL are set (CI only).
**Units:** U2.
**Depends on:** S9, agent S2.
**Stands alone because:** data flows in; pages can come later.
**Acceptance:** U2 acceptance.

### S11: Overview and runs pages
**Delivers:** `/`, `/runs`, `/runs/[id]` and the shared components.
**Units:** U4 (part).
**Depends on:** S9.
**Stands alone because:** works on seed data.
**Acceptance:** U4 acceptance for these pages.

### S12: Tests, selection and guard pages
**Delivers:** `/tests`, `/tests/[id]`, `/selection`, and `/production` as the guard view (clusters, chronic list, cooldowns and mutes, integrity results, liveness with the stale warning).
**Units:** U4 (rest).
**Depends on:** S11.
**Stands alone because:** adds pages over the same components, on seed data.
**Acceptance:** U4 acceptance for these pages.

### S13: Agent integration
**Delivers:** U3, including the four guard event kinds.
**Units:** U3.
**Depends on:** S9, agent S3, S4, S5, S6, S8.
**Stands alone because:** with `DATABASE_URL` unset the agent behaves exactly as before.
**Acceptance:** U3 acceptance.

### S14: Ask panel, read auth and the unified guide
**Delivers:** U5, and the dashboard sections of the repository's single setup and deploy guide and `.env.example` (written by agent S7): this slice updates that same guide and file additively and never writes a separate guide.
**Units:** U5.
**Depends on:** S11, S13 (the six-tool set and agent writes the panel's context depends on), agent S7 (the guide it updates), agent S8.
**Stands alone because:** the panel is off by default in public mode and the pages work without it.
**Acceptance:** U5 acceptance; the guide covers the dashboard setup (Neon through the Marketplace, the ingest `oidc()` pins, `EXOLAR_*` variables; no dashboard connector exists) and `.env.example` lists every dashboard variable.

S10 and S11 have no dependency between them and are built at the same time; so are S12 and S13 once their own dependencies have landed; S14 starts after S13 lands.

## Rollout

1. Neon database through the Vercel Marketplace on the personal team (`DATABASE_URL` is injected). No dashboard Connect connectors: CI ingest uses GitHub Actions OIDC (the repository, workflow and audience pins shared with the agent, `id-token: write` in the workflow), and the Ask panel uses the HMAC. Secret env vars: `EXOLAR_ADMIN_PASSWORD_HASH`, `EXOLAR_SESSION_SECRET`; plain: `EXOLAR_PUBLIC_READ`, `EXOLAR_GUARD_STALE_MINUTES` (default 180). Removed: `EXOLAR_URL`, `QA_AGENT_DASHBOARD_CONNECTOR`, `QA_AGENT_PANEL_CONNECTOR`, `QA_AGENT_CI_CONNECTOR`, the `VERCEL_TOKEN` repository secret, the shared ingest keys and the panel token. The remaining secrets are app secrets, not integration credentials.
2. Vercel project build command `next build` (agent built through `withEve`); deploy with `eve deploy` from the root.
3. Demo deployment with `EXOLAR_PUBLIC_READ=1` and seed data only (Ask panel off); linked from the README.

## Out of scope

Embedding clustering, multi-tenancy, artifact storage, MCP server, email, Linear integration, the "missed spec" analysis on the selection page, a human sign-in other than the single operator password.
