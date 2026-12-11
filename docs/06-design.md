# 06 Design

This is the design of the agent, trimmed to what a reader needs to change it safely. The full design, with its units and delivery slices, is [docs/specs/2026-12-11-eve-qa-agent-design.md](specs/2026-12-11-eve-qa-agent-design.md). Where this page and the code differ, the code wins, and the test named next to each rule pins it.

## Intent

One eve agent that does two jobs for a web app. It does the QA work: it picks the Playwright specs a pull request needs, triages a failed run into a pull request comment and proposes a test fix behind a human approval. And it does the production-guard work: it sweeps errors into deduplicated GitHub issues, flags chronic failures, runs data-integrity probes and posts a daily brief.

It is a template. The demo target is a small shop inside the repository, so the whole story runs from one clone and every fixture is synthetic. The project holds no integration credential: GitHub and Slack go through Vercel Connect, the model goes through AI Gateway, and CI authenticates with GitHub Actions OIDC.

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

The rules that follow from the diagram:

- **One root.** `qa-lead` is the only agent with channels and schedules. It runs with `defaultTools: false`, so it has no built-in shell, file or fetch tool. Tool output is untrusted text and must never reach a shell.
- **Tools are the only way in.** The root calls six workflow tools. Each tool is a `defineWorkflowTool` whose body only orchestrates: every network call, environment read, clock read, file read and token resolution is a top-level `"use step"` function.
- **Subagents are called by name, never by the root.** The five subagents declare `tool: false`, so the root model cannot call them. A workflow tool calls them with `ctx.agent(name, { outputSchema })`, which makes every subagent result typed.
- **Tool and subagent names never collide.** A tool file never shares a subagent's name, so a name in a log or a trace identifies one thing.

## Subagents

| Subagent | Model (env override) | Called by | Job |
|---|---|---|---|
| `test-selector` | Haiku 5.5 (`MODEL_SELECTOR`) | `select_tests`, for uncovered files only | Maps an uncovered file to catalog specs, with a confidence |
| `failure-triager` | Sonnet 5.5 (`MODEL_TRIAGER`) | `triage_run` | Classifies each failure and quotes the evidence |
| `test-fixer` | Sonnet 5.5 (`MODEL_FIXER`) | `propose_fix` | Edits test code in a sandbox and reruns the spec |
| `prod-watcher` | Sonnet 5.5 (`MODEL_WATCHER`) | `guard_sweep`, for undecided clusters only | Gives a verdict and an evidence quote for a cluster the rules cannot classify |
| `investigator` | Sonnet 5.5 (`MODEL_INVESTIGATOR`) | `guard_sweep` (new critical clusters) and `guard_command investigate` | Writes a hypothesis with evidence for a critical cluster |

The root model is `MODEL_LEAD` (Sonnet 5.5). Every model is an AI Gateway id, set in `agent/lib/models.ts`.

## Tools and who may start them

Every tool calls `authorizeCaller` from `agent/lib/authorize.ts` in its first step. That table is the control. Hiding a tool from the model is never the control, and a refused call returns `{ ok: false, error: "not allowed" }` before any read or write.

| Tool | Purpose | Allowed caller |
|---|---|---|
| `select_tests` | Maps changed files to catalog specs. Returns `subset`, `all` or `none`, with a `fallback:` reason whenever it runs everything | A commenter with write permission, the CI principal (read only), local dev |
| `triage_run` | Downloads a run's report, classifies each failure, posts one idempotent PR comment | A commenter with write permission, the CI turn started by the workflow hook, local dev |
| `propose_fix` | Opens a draft PR with a test fix that the fixer proved by rerunning the spec | A commenter with write permission, after `@qa-lead fix <n>` |
| `guard_sweep` | Sweeps errors into issues (`sweep`), or builds the daily brief (`brief`) | The schedule only |
| `integrity_check` | Runs the rules in `guard/rules/*.json` and opens an issue per violation | The schedule only |
| `guard_command` | `status`, `chronic`, `mute`, `investigate` | Per verb, below |

For `guard_command`, the verb decides the gate. From GitHub, a commenter with write permission may use every verb. From Slack, any member of `GUARD_SLACK_TEAM_ID` may run the read verbs (`status`, `chronic`), and only a user id in `GUARD_SLACK_ADMINS` may run `mute` and `investigate`. A bot caller and a caller from another workspace are refused. While `GUARD_SLACK_TEAM_ID` is unset, every Slack caller is refused.

Two details are pinned in code:

- A caller counts as a GitHub commenter only when its authenticator is `github-webhook` and its subject is the login. A principal id never counts as a login.
- The CI principal is trusted to read only. The token's workflow claim is a name, and a branch that edits the workflow can reuse it. So the CI principal may call `select_tests`, and nothing that writes.

The tests that pin this are `test/authorize.test.ts`, `test/guard-command-tool.test.ts` and `test/propose-fix-tool.test.ts`.

## Channels, schedules and inbound auth

- **GitHub channel** (`agent/channels/github.ts`). Credentials come from `connectGitHubCredentials`, so the project holds no App key and no webhook secret. A mention of the App's slug starts a turn. A failed run of the `Playwright` workflow on a pull request starts a CI turn that calls `triage_run`, and the channel posts nothing for that turn, because the triage tool writes the comment itself. The channel adds no subscriptions, so the session has no extra tools.
- **Slack channel** (`agent/channels/slack.ts`, optional). Serves the alerts, the brief and the guard commands. With no Slack connector attached, the channel stays dormant and the guard uses GitHub issues only.
- **Eve channel** (`agent/channels/eve.ts`). The auth walk is `[vercelOidc(), oidc(GitHub Actions), localDev()]`. The `oidc()` entry is pinned to the issuer, one audience, one repository and one workflow. When the audience or the repository is unset, that entry is left out and CI fails closed. `none()` never appears in the array. `allowToolStubs` is granted only to `localDev()`.
- **Schedules** are markdown. `schedules/guard-sweep.md` (hourly) asks the root to call `guard_sweep` in `sweep` mode and then `integrity_check`, and nothing else. `schedules/guard-brief.md` (daily) asks for `guard_sweep` in `brief` mode. The schedule gate is `isScheduleAuth`, so a comment, a Slack message or a CI call cannot start either.

| Integration | How it is reached | Variable (default) |
|---|---|---|
| GitHub | `connectGitHubCredentials`, from steps | `QA_AGENT_GITHUB_CONNECTOR` (`github/qa-agent`) |
| Slack (optional) | `connectSlackCredentials`, from steps | `QA_AGENT_SLACK_CONNECTOR` (`slack/qa-agent`) |
| Error source | An inline provider, resolved with `ctx.getToken` in a step just before the request | `ERROR_SOURCE_CONNECTOR` (`errors/qa-agent`) |
| Integrity probes | The same inline provider, only for rules with `auth: "connect"` | `GUARD_INTEGRITY_CONNECTOR` (`integrity/qa-agent`) |
| Model | AI Gateway with the project's OIDC credential | none |
| CI | GitHub Actions OIDC, verified by `oidc()` | `QA_AGENT_CI_AUDIENCE`, `QA_AGENT_CI_REPOSITORY`, `QA_AGENT_CI_WORKFLOW` |

The error source is not an eve connection. An eve connection adds catalog tools to every session, so the provider stays inline at the call site. The one app secret this template defines is `FIXER_PROOF_SECRET`, and it is optional: without it the fix flow is off. Setup is in [02 Connect setup](02-connect-setup.md).

## The guard

The guard is a sweep, an integrity check and a brief, all written to GitHub. GitHub is the source of truth, so the guard works without a dashboard.

**Sweep (`guard_sweep`, `sweep` mode), in order:**

1. Read the events since the last sweep from the error source. With no source, the sweep returns `skipped`.
2. Fingerprint each event: the normalized message plus the top application frame. A cluster is one fingerprint.
3. Classify each cluster with rules first. A 5xx on a user route, or a client-reported error, is `user_facing`. A message that matches `guard/noise.json` is `noise`. A cluster with no route, no client report and no application frame is `internal`. Only the clusters the rules leave undecided go to `prod-watcher`. Its evidence quote must be a substring of the cluster, or the verdict becomes `internal`.
4. Set severity deterministically. A `user_facing` cluster is `critical` when its count reaches `GUARD_CRITICAL_COUNT`, or grows by `GUARD_GROWTH_FACTOR` against the previous sample. Otherwise it is `high`. `internal` is `low`. `noise` is dropped. The model never sets severity.
5. Skip muted fingerprints and fingerprints inside the cooldown. Open an issue for each new `user_facing` cluster at or above `GUARD_MIN_SEVERITY`. Comment on an existing issue when its count grew and the cooldown has passed.
6. For each new `critical` cluster, call `investigator` within `GUARD_MAX_INVESTIGATIONS` per trailing hour, shared with `guard_command investigate`.
7. Compute chronic fingerprints, record the sweep in the state issue and return the counts.

Every string from an event, a probe, a model or a test report passes through `neutralise()` before it reaches an issue, a comment or Slack. It removes `<!--` and `-->` so no text can forge a marker, it defuses `@mentions`, and it escapes `&`, `<` and `>` for Slack.

**State and cooldown.** Every guard issue carries the label `qa-guard` and a marker: `<!-- qa-agent:fp=<hash> -->` for a finding, `<!-- qa-agent:integrity id=<rule id> -->` for an integrity violation. Dedupe lists the open issues and parses the markers, because the search API is eventually consistent. A human-closed issue blocks a new one for the cooldown from its `closed_at`. The state is one issue titled `Guard state`, trusted only when its author is the App's bot. Mutes and investigation entries are bot comments on that issue, folded in on every read. A marker written by anyone else is ignored.

The state body is capped at `GUARD_STATE_MAX_CHARS` (60,000 by default, under GitHub's 65,536-character limit). Before each write, the state drops quiet fingerprints first, then trims the samples, then evicts the oldest fingerprints. The write is optimistic: the sweep re-reads the issue before the update and retries once on a change. GitHub has no conditional issue update, so this narrows the race but does not remove it.

**Chronic.** Over `GUARD_CHRONIC_WINDOW_HOURS`, with at least `GUARD_CHRONIC_MIN_SWEEPS` sweeps recorded, a fingerprint is chronic when either signal holds. The route volume ratio (failures over requests on its route) reaches `GUARD_CHRONIC_ERROR_RATE`. Or the fingerprint appears in at least `GUARD_CHRONIC_RATIO` of the window's sweeps. A chronic fingerprint is labeled `chronic` and no longer alerts as new.

**Investigator.** Its output is `{ hypothesis, evidence, confidence }`. Every evidence quote must be a substring of its inputs, or it is dropped. With no quote left, the issue says that no verified hypothesis exists.

**Integrity (`integrity_check`).** Each rule is a JSON file in `guard/rules/`. A rule selects one number from a health endpoint and compares it with a threshold. The shipped rules use `auth: "none"`, so they need no connector. A violation opens or comments on an issue under the same cooldown and mute rules as the sweep. The format is in [04 Adapt it to your app](04-adapt-to-your-app.md#5-write-integrity-rules).

**Brief (`guard_sweep`, `brief` mode).** A deterministic summary, with no model call: open guard issues, chronic ones, internal clusters and the seven-day trend. It creates or updates one `Guard brief` issue. With a Slack channel set, it also posts a short message with the link.

**Liveness.** Each sweep records a heartbeat in its return value and in `lastSweepAt` of the state.

## Guard rails in code

These are enforced by code and pinned by unit tests. None of them relies on a prompt.

- **Selection** falls back to `mode: "all"` when the selector's confidence is below `SELECTION_MIN_CONFIDENCE`, when a changed file stays unmapped, when the catalog is stale, or when the selector names an unknown spec. `mode: "none"` only when every changed file is ignored.
- **Triage** classifies a test that passed on retry as `flaky`, and a refused connection as `environment`, whatever the model says. A verdict needs an evidence quote that appears in the failure output, or it becomes `unknown`.
- **The fix hint** goes only to a `test_bug` at or above `TRIAGE_FIX_MIN_CONFIDENCE`. An `app_bug` never gets one, because editing a test would hide a real defect.
- **Proof.** `propose_fix` opens a PR only for a verified proof whose spec, exit code, diff hash and checked-out commit match the returned patch and the head SHA. A proof for a non-zero exit, for another spec, or for another commit opens nothing. A branch that moved since the proven commit gets a 409.
- **Path scope.** A fix may change only files under `<app root>/tests/`. A fix can never edit workflows, application source or package files.
- **Budgets** are counts, not prompts: at most `GUARD_MAX_INVESTIGATIONS` investigator calls per trailing hour across sweeps and commands.
- **Tokens** are resolved inside the step that uses them. No step returns or logs a provider token, and a unit test scans the recorded writes and the log output for token-shaped strings.
- **Failures** return `{ ok: false, error }` and never throw. A missing artifact, an empty report, a source that is down or a 403, 404, 422 or 5xx from GitHub all take this path.

## The fixer and its threat model

The fixer runs the pull request's own test code, so that code is treated as hostile.

- The sandbox holds no credential. The clone token is added at the network boundary, for requests to `github.com` only, as a read-only installation token narrowed to one repository's contents. Code in the sandbox cannot push.
- The network policy allows only the hosts in one exported constant, `ALLOWED_HOSTS` in `agent/lib/fixer-network.ts`: `github.com`, the npm registry and two Playwright browser download hosts. Nothing else is reachable.
- The fixer may write only under `<app root>/tests/`. It may run a spec at most `FIXER_MAX_SPEC_RUNS` times per session (default 3). The counter is state of the `run_spec` tool, not an instruction in the prompt.
- The proof is an HMAC over the spec, the exit code, the diff hash and the commit, keyed by `FIXER_PROOF_SECRET`. A step re-checks it against the returned patch and the head SHA, because a workflow tool cannot read a subagent's session state.
- Local development uses eve's local sandbox, which has no firewall. Private repositories are refused there and need the Vercel sandbox.

## Known limits

- **The proof is only as strong as the fixer's run.** It binds a passing run to a diff. A spec the model writes can change `node_modules` or `.git`, or create a symlink under `tests/`, between runs, outside the hashed diff. CI on the pull request's head branch is the real gate for a fix.
- **GitHub has no conditional issue update.** The state write is optimistic and narrowed, not atomic. The hourly sweep has one writer, so a conflict is rare, and a conflicting sweep skips the state write with `state conflict` and recomputes on the next run.
- **The CI principal is low trust.** It can call `select_tests` and nothing that writes, because the workflow claim is a name that a branch can reuse.
- **Slack admins are user ids.** The list takes `U...` and `W...` ids only. Groups and names are rejected at startup, so no `usergroups:read` scope is needed.
- **Single tenant.** The template uses each connector's default installation. It never passes an installation id.
- **Triage proposes nothing for an application bug.** It classifies and comments. A fix is proposed only for a `test_bug`, and only after a person comments `@qa-lead fix <n>`.

## Out of scope

The Exolar dashboard has its own design, in [docs/specs/2026-12-11-exolar-dashboard-design.md](specs/2026-12-11-exolar-dashboard-design.md), and this template does not include it. Also out of scope: multi-tenant deployments, any change to a client's repository, a hosted demo with real users, and a self-managed GitHub App or Slack app. A credential-based path for any of these would add a secret the design rules out.

## Where to read next

- [01 Quickstart](01-quickstart.md): run it locally.
- [02 Connect setup](02-connect-setup.md): create the connectors and the CI side.
- [03 Deploy](03-deploy.md): deploy and run the live check.
- [04 Adapt it to your app](04-adapt-to-your-app.md): point it at your own app.
- [05 Evals](05-evals.md): the eval cases and their fixtures.
