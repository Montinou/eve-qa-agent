# Exolar dashboard: design

Date: 2026-12-11. Owner: Agustín Montoya. Status: approved for autonomous execution by the owner ("recreate it with better design, same or better, integrated with the agent").

## Intent

**Outcome:** rebuild Exolar, the owner's Playwright analytics dashboard, from scratch inside `eve-qa-agent` as the agent's own web app: it ingests Playwright runs, shows suite health, and shows what the agent decided (test selection, failure triage, fix PRs, production clusters), with a better design than the old one. Nothing is copied from the old Exolar repo (it held client data and is now private); only its feature ideas carry over.

**Success criteria:**
1. `npm run dev` (`next dev` with `withEve` from `eve/next`) serves the dashboard and the agent together, and after `npm run seed` the dashboard shows 30 days of synthetic history for the demo app.
2. The Playwright reporter in this repo posts a real demo-suite run and it is visible on the next page load after the suite ends.
3. Every agent decision written through the ports appears on the matching run, PR or production view, and the run page has an "Ask qa-lead" panel that talks to the agent about that run.
4. Lighthouse CLI against `next start` with seed data: accessibility 95 or more and CLS below 0.1 on `/` and `/runs/[id]`, run once with `?theme=light` and once with `?theme=dark` (the app honours that query and stores it in a cookie).
5. A public deployment with synthetic data only can serve as a live demo.

**Assumptions (mine):** Next.js 16 and React 19 app at the repo root beside `agent/`, wired with `withEve` from `eve/next` (docs: `concepts/project-structure.mdx`, `guides/frontend/nextjs.mdx`), so one Vercel deployment runs both. This changes the agent spec's scripts: `dev` becomes `next dev`, `build` becomes `next build` (which builds the agent through `withEve`); `eval` and `typecheck` stay. The agent spec's out-of-scope line "Exolar reporting" is replaced by a pointer to this spec. Neon Postgres through the Vercel Marketplace with Drizzle. shadcn/ui and shadcnblocks Pro blocks for UI (owner rule), Recharts through shadcn charts. Single team per deployment (the agent is one deploy per team), so no multi-tenancy.

## What carries over from the old Exolar, and what is cut

| Old feature | Here |
|---|---|
| Run ingestion from a Playwright reporter | Kept: `packages/reporter`, bearer key |
| Pass rate, durations, trends | Kept: overview with 30-day trends |
| Reliability score (0 to 100) | Kept, with the formula written down (below) |
| Flaky detection | Kept: passed-on-retry rate per test over a window |
| Duration regression alerts | Kept as a badge on the test page (p50 now vs p50 of the previous 14 days, +50 % flags) |
| AI failure classification | Now the agent's `triage_run`: shown, not recomputed |
| Auto-heal | Now the agent's `propose_fix`: the fix PR is linked |
| Bug reports to GitHub | Now `prod_sweep` and triage: issues linked |
| Failure clustering by embeddings | Cut in v1: the triage classification and the prod fingerprints cover the need; can be added later |
| Multi-tenant orgs, RLS, API key management UI | Cut: one deploy per team |
| R2 artifact storage | Cut: link to the CI run's artifacts instead |
| Redis rate limit | Cut: Vercel Firewall rate limit rule documented instead |
| MCP server | Cut in v1: the agent itself is the conversational surface; its eve MCP channel can be added later |

## Architecture

```
Playwright (CI or local) ── packages/reporter ──► POST /api/ingest/runs ──┐
qa-lead workflow tools ─── ports.dashboard ─────► POST /api/ingest/events ─┤──► Neon Postgres (Drizzle)
                                                                            │
Browser ◄── Next.js app (app/) server components ◄── lib/db queries ◄───────┘
   └── "Ask qa-lead" panel ── eve client (same deployment) ──► agent/
```

- **Test identity:** `testKey = sha256(spec + "\n" + title + "\n" + project).slice(0, 16)`, computed by one shared function in `lib/test-key.ts` used by the reporter, the ingest schema and the agent, so rows join.
- **Ingest API** (route handlers, Node runtime): `POST /api/ingest/runs` takes a run with its results and requires `Authorization: Bearer $EXOLAR_INGEST_KEY` (the CI key). `POST /api/ingest/events` and `GET /api/tests/history` require `Bearer $EXOLAR_AGENT_KEY` (the agent's key), so a CI key cannot forge agent events. Both compares are constant-time. Bodies are validated with Zod. A run is idempotent on `(source, externalId)`; an event is idempotent on `eventId` (unique column), which the agent builds from session id, tool call id and event kind, so a re-run step does not duplicate it.
- **Untrusted text:** test titles, error messages and stack traces from ingest are rendered only as React-escaped text, never as HTML, and are wrapped as quoted data (fenced and labeled "untrusted test output") whenever they are put in a message to the agent.
- **Agent port:** `agent/lib/ports.ts` gains `dashboard: DashboardPort` with exactly two methods, `recordEvent(event)` and `testHistory(testKeys)` (see U3). The real implementation calls the dashboard at `EXOLAR_URL` with `EXOLAR_AGENT_KEY`; it is a no-op when `EXOLAR_URL` is unset, and the fixture implementation records to `.writes.json` like the other ports. A failed call never fails the tool: it is logged and skipped.
- **Agent reads history:** a `triage_run` step calls `dashboard.testHistory(testKeys)` (which returns `[]` on any failure or when no dashboard is configured) and puts each failing test's last 20 outcomes in the message it sends to `failure-triager`. The subagent gets no new tool. A test with a high recent retry-pass rate is weighed as flaky. With no dashboard, triage works as before.
- **Pages** (server components, URL state for filters):
  - `/` Overview: reliability score, pass rate and duration trends (30 days), latest runs, top flaky tests, agent activity feed (last 20 events).
  - `/runs` and `/runs/[id]`: run list with filters (branch, status, PR); run detail with failures grouped by spec, each with the agent's classification, confidence, evidence quote, and fix PR link; the "Ask qa-lead" panel.
  - `/tests` and `/tests/[id]`: test list sortable by flake rate, failure rate, p50 duration; test detail with outcome strip, duration chart, regression badge.
  - `/selection`: per-PR selection log: mode, specs chosen vs total, reasons, and a link to the run that followed.
  - `/production`: clusters from `prod_sweep` with severity, count trend and linked issue.
- **Ask qa-lead panel:** a client component that posts to a server route, `POST /api/ask`, which checks the login cookie and then talks to the agent with `Client` from `eve/client` using a dedicated bearer, `EXOLAR_PANEL_TOKEN`. The browser never holds an agent credential. The eve channel's `AuthFn` maps that bearer to the principal type `dashboard-panel`; it sits before `localDev()` in the channel's `auth` array so local runs see the panel principal. **A panel session has no tools at all:** the root agent sets `defaultTools: false` and adds none back; the four workflow tools move from static files to top-level consts (named exactly `select_tests`, `triage_run`, `propose_fix`, `prod_sweep`, since the const name is the workflow ID) in `agent/tools/dynamic.ts`, returned by one `defineDynamic` resolver that returns `null` for `dashboard-panel`, and the old `agent/tools/<name>.ts` files are deleted (dynamic tools cannot share a name with static ones); while the panel exists the agent declares no connections, skills, deferred tools or subscribable channel events, because any of those makes eve add its catalog tools (`eve__search` and the rest) to every session; every declared subagent, `test-fixer` included, has `tool: false`. Each writing tool's first step also refuses a `dashboard-panel` principal, so hiding is not the only guard. The panel answers only from its context message, which holds the run id, its failures and the agent's classifications as quoted untrusted data.
- **Auth for reading:** `EXOLAR_PUBLIC_READ=1` makes pages public (demo deployments) and **turns the Ask panel off**: it is not rendered, `/api/ask` returns 404, and the AuthFn rejects `EXOLAR_PANEL_TOKEN` when the flag is set, so anonymous visitors can neither spend model credit nor reach the agent. Otherwise pages and `/api/ask` require a session cookie set by `/login`: the password is checked against `EXOLAR_ADMIN_PASSWORD_HASH` (scrypt, `salt:hash` hex) and the cookie is an HMAC-signed, httpOnly, SameSite=Lax value with `EXOLAR_SESSION_SECRET`, expiring after 7 days. `proxy.ts` matches every path except `/eve/v1/:path*` (agent channels: GitHub webhooks, CI selection, `/api/ask`'s server call), `/api/ingest/:path*`, `/api/tests/history`, `/login` and static assets; those use their own bearer keys or are public. No user table.

### Reliability score

`score = round(100 × (0.5 × passRate + 0.3 × (1 − flakeRate) + 0.2 × durationStability))` over the last 14 days of runs on the default branch, where `passRate` = passed tests / executed tests, `flakeRate` = tests passed on retry / executed tests, `durationStability` = 1 − min(1, |p50 last 7 days − p50 previous 7 days| / p50 previous 7 days). Shown with its three parts on hover. Unit tested.

## Design direction

Calm operator console: dense but quiet. Neutral surfaces, one accent for the agent (its decisions are the thing to notice), status colors only for status (pass, fail, flaky, skipped), validated for color-blind contrast. Tabular numerals, monospace only for spec paths and errors. Every chart has a text equivalent (summary line or table). Empty states explain how to send the first run. Built from shadcn/ui and shadcnblocks Pro (dashboard shell, stat cards, data tables), then refined with the `frontend-design` and `dataviz` skills; no default-template look.

## Units

### U1 — App shell and data layer
**Purpose:** the Next.js app beside the agent, the schema, and the query layer.
**Interface:** `next.config.ts` with `eve/next`; `app/layout.tsx` (shell, nav, theme); `db/schema.ts` (Drizzle: `runs`, `test_cases`, `results`, `agent_events`, `prod_clusters`); `db/migrations/`; `lib/db/queries.ts` (typed read functions per page); `lib/metrics.ts` (`reliabilityScore`, `flakeRate`, `durationRegression`, pure); `scripts/seed.ts` (30 days of synthetic runs for the demo suite, deterministic with a seed).
**Depends on:** eve-qa-agent S1.
**Acceptance:** `npm run build` builds app and agent; migrations apply to a Neon branch; `lib/metrics.ts` unit tests cover each formula and the empty-window case; seed is deterministic.

### U2 — Ingest API and reporter
**Purpose:** get runs and agent events in.
**Interface:** `app/api/ingest/runs/route.ts`, `app/api/ingest/events/route.ts`, `app/api/tests/history/route.ts`, `lib/ingest/schemas.ts` (Zod), `packages/reporter/` (a Playwright reporter: `['@eve-qa-agent/reporter', { url, key }]`, posts once on `onEnd`, never fails the run, prints one line on failure).
**Depends on:** U1.
**Acceptance:** route tests: missing or wrong key 401, a CI key on the events route 401, invalid body 400 with field errors, duplicate run and duplicate `eventId` stored once; reporter test against a local server; demo suite run appears in the DB.

### U3 — Agent integration
**Purpose:** the agent writes its decisions and reads history.
**Interface:** `DashboardPort` in `agent/lib/ports.ts` with `recordEvent(event: AgentEvent): Promise<void>` and `testHistory(testKeys: string[]): Promise<TestHistory[]>` (real: posts or gets with `EXOLAR_AGENT_KEY`; no-op when `EXOLAR_URL` is unset; fixture: records to `.writes.json` and reads `fixtures/dashboard/history.json`). Calls added in steps of `select_tests`, `triage_run`, `propose_fix`, `prod_sweep`. Neither method throws.
**Depends on:** U2, agent S3 (selection), S4 (triage), S5 (sweep), S6 (fixer).
**Acceptance:** unit tests for the no-op and network-failure paths; existing evals still pass with the fixture port recording one event per decision; one eval where history shows 8 of 20 recent runs passing on retry and the failure is classified `flaky`.

### U4 — Pages
**Purpose:** the views.
**Interface:** the five page groups above, shared components in `components/` (StatCard, TrendChart, OutcomeStrip, ClassificationBadge, RunTable, EmptyState).
**Depends on:** U1 (seed data is enough to build; U2 for live data).
**Acceptance:** Playwright tests in `tests/dashboard/` against seeded data: each page renders its key numbers, filters change the URL and the table, empty states show with an empty DB; axe checks pass; the Lighthouse CLI run of success criterion 4 passes.

### U5 — Ask qa-lead panel and read auth
**Purpose:** talk to the agent from a run, and protect pages when not a demo.
**Interface:** `components/ask-agent.tsx`, `app/api/ask/route.ts`, the `dashboard-panel` principal in `agent/channels/eve.ts`, `agent/tools/dynamic.ts` (the resolver), `defaultTools` in `agent/agent.ts`, `proxy.ts` checks for `EXOLAR_PUBLIC_READ` and the cookie, `app/login/`, `lib/session.ts`.
**Depends on:** U4, agent S1.
**Acceptance:** Playwright test with a stubbed `/api/ask` reply shows the answer; unit tests: the resolver returns `null` for a `dashboard-panel` auth context and the four tools for others, and each writing tool's guard refuses the panel principal; chained unit tests: the channel `AuthFn` given a `Request` with `Bearer EXOLAR_PANEL_TOKEN` returns `principalType: "dashboard-panel"` (and rejects it when `EXOLAR_PUBLIC_READ=1`), and that exact auth result fed to the resolver yields `null`; a static test that `agent/tools/` holds only `dynamic.ts` and that no connections, skills, deferred subagents or subscribable events are declared; `/eve/v1/*` and the ingest routes are not redirected by `proxy.ts`; with public read on, the panel is absent and `/api/ask` returns 404; pages redirect to `/login` when not public and no cookie; a tampered cookie is rejected.

## Delivery Slices

### S8 — Shell, schema, metrics, seed
**Delivers:** U1.
**Units:** U1.
**Depends on:** agent S1.
**Stands alone because:** a built app with schema and a seeded DB, no pages yet beyond the shell.
**Acceptance:** U1 acceptance.

### S9 — Ingest and reporter
**Delivers:** U2; the demo Playwright config uses the reporter when `EXOLAR_URL` is set.
**Units:** U2.
**Depends on:** S8, agent S2.
**Stands alone because:** data flows in; pages can come later.
**Acceptance:** U2 acceptance.

### S10 — Overview and runs pages
**Delivers:** `/`, `/runs`, `/runs/[id]` and the shared components.
**Units:** U4 (part).
**Depends on:** S8.
**Stands alone because:** works on seed data.
**Acceptance:** U4 acceptance for these pages.

### S11 — Tests, selection and production pages
**Delivers:** `/tests`, `/tests/[id]`, `/selection`, `/production`.
**Units:** U4 (rest).
**Depends on:** S10.
**Stands alone because:** adds pages over the same components.
**Acceptance:** U4 acceptance for these pages.

### S12 — Agent integration
**Delivers:** U3.
**Units:** U3.
**Depends on:** S9, agent S3, S4, S5, S6.
**Stands alone because:** with `EXOLAR_URL` unset the agent behaves exactly as before.
**Acceptance:** U3 acceptance.

### S13 — Ask panel and read auth
**Delivers:** U5.
**Units:** U5.
**Depends on:** S10.
**Stands alone because:** the panel is off by default in public mode and the pages work without it.
**Acceptance:** U5 acceptance.

S9 and S10 have no dependency between them and are built at the same time; so are S11, S12 and S13 once their own dependencies have landed.

## Rollout

1. Neon database through the Vercel Marketplace on the personal team. Secret env vars: `DATABASE_URL`, `EXOLAR_INGEST_KEY`, `EXOLAR_AGENT_KEY`, `EXOLAR_PANEL_TOKEN`, `EXOLAR_URL`, `EXOLAR_ADMIN_PASSWORD_HASH`, `EXOLAR_SESSION_SECRET`.
2. Vercel project build command `next build` (agent built through `withEve`); deploy with `eve deploy` from the root.
3. Demo deployment with `EXOLAR_PUBLIC_READ=1` and seed data only (Ask panel off); linked from the README.

## Out of scope

Embedding clustering, multi-tenancy, artifact storage, MCP server, email, Linear integration, the "missed spec" analysis on the selection page.
