# 04 Adapt it to your app

This page turns the template from the demo shop into your own app. The [Connect setup](02-connect-setup.md) covers the connectors; this page covers the parts that depend on your code: the repository and folders the agent reads, the spec headers that drive test selection, the error source, the integrity rules and the noise patterns.

Two facts shape everything below. The agent works on one repository, named in `QA_AGENT_REPO` (`owner/repo`). And every path it reads is relative to the repository root, except the catalog globs, which are relative to the app root.

## What the agent reads

| Variable | Default | What it controls |
|---|---|---|
| `QA_AGENT_REPO` | unset (required in a deployment) | The repository, as `owner/repo` |
| `QA_AGENT_DEFAULT_BRANCH` | `main` | The branch the catalog is read from when a call names no ref |
| `QA_AGENT_APP_ROOT` | `examples/demo-app` | The folder of the app under test. Catalog globs are relative to it |
| `QA_AGENT_CATALOG_PATH` | `examples/demo-app/tests/catalog.json` | The committed catalog the selector reads |

The app root is also where the fixer may write. Its `write_file` tool accepts only paths under `<app root>/tests/`, so keep your Playwright specs in that folder directly under the app root.

## 1. Replace the demo app

1. **Point the variables at your app.** Set `QA_AGENT_APP_ROOT` and `QA_AGENT_CATALOG_PATH`. In `.github/workflows/playwright.yml`, set the `app-root` and `catalog` inputs of the `select` job to the same values. The action's defaults point at the demo.
2. **Replace the test and merge jobs' paths.** The `test` job in `.github/workflows/playwright.yml` starts the demo app and runs its suite in two shards. Each shard uploads its blob report (`blob-report-<shard>`, from `examples/demo-app/blob-report`). The `merge` job then downloads `blob-report-*` into `examples/demo-app/all-blob-reports`, runs `npx playwright merge-reports --reporter=json ./all-blob-reports` from `examples/demo-app` with `PLAYWRIGHT_JSON_OUTPUT_NAME: report.json`, and uploads `examples/demo-app/report.json` as the artifact `playwright-report-json` with `if-no-files-found: error`. Every one of these `examples/demo-app` paths and working directories is written out in the workflow, so change them all to your app's folder, and make your Playwright config use the blob reporter in CI. Keep the artifact name `playwright-report-json` and the file name `report.json`: the triage tool downloads that artifact by name and parses the failures from it.
3. **Retarget the tests that name the demo.** Some unit tests check the demo app (`test/demo-app.test.ts`, `test/demo-ui.test.ts`, `test/demo-integrity.test.ts`, and `test/catalog-committed.test.ts`, which compares the committed catalog with a fresh build of `examples/demo-app/tests`). Two more pin the workflow text, demo paths included: `test/playwright-workflow.test.ts` (shards, merge job, artifact name) and `test/playwright-select-wiring.test.ts` (the `select` job and its wiring). Update them when you change the workflow, and move or remove the others with the demo. Several other tests only use the demo path as sample data.
4. **Port the evals that assert demo behavior.** The routing and selection evals name demo files and specs (for example `examples/demo-app/src/cart/cart.mjs` and the checkout spec). Their fixtures live under `evals/fixtures/`. [05 Evals](05-evals.md) explains how a fixture scenario is laid out and how to write a new one.
5. **Remove the demo only when nothing still refers to it.** Run `npm test` after each step. A failing test that names a demo path is a reference you have not moved yet.

The agent's own code does not depend on the demo. Only the catalog, the app root and the test commands are specific to the app.

## 2. Write specs with `@covers` headers

Each spec opens with a header comment block that says which source files it covers:

```ts
// @covers src/checkout/**, src/cart/**, src/ui/**
// @area checkout
import { test, expect } from "./fixtures";
```

The rules come from `scripts/catalog-lib.mjs`:

- The header is read from the leading comment lines. The first line that is neither a comment nor blank ends it.
- `@covers` takes comma-separated globs, relative to the app root. A spec without `@covers` gets a warning from the build and is never selected.
- `@area` takes one word and groups the spec in the catalog.
- The tags `@smoke` and `@critical` are read from the test titles, not from the header. A title that contains the string gets the tag.

Then rebuild the catalog and commit it with the specs:

```bash
npm run catalog                                  # the demo's catalog
node scripts/build-catalog.mjs --dir my-app/tests  # your folder: writes my-app/tests/catalog.json
```

The catalog holds `version`, `specsHash`, `ignore` (`**/*.md` and `docs/**`) and `entries` (`{ spec, area, tags, covers }`). Spec paths in it are relative to the app root, for example `tests/checkout.spec.ts`.

The catalog is checked against the specs on disk. `specsHash` covers every spec's path and content, so any edit to a spec makes the committed catalog stale. A stale catalog makes the selector run every spec (`mode=all`) until you rebuild and commit. Rebuild after every spec change.

Choose globs by what the spec exercises. A broad glob runs the spec more often, and a narrow one can leave a change without its spec. A file that no glob covers goes to the agent (next section), and an answer the agent is unsure of runs everything.

## 3. Use the action with OIDC

The `select` job of `.github/workflows/playwright.yml` asks the agent which specs a pull request needs. It is the only place CI talks to the agent, and it holds no secret:

```yaml
select:
  permissions:
    contents: read
    id-token: write
  steps:
    - uses: actions/checkout@11d5960a326750d5838078e36cf38b85af677262 # v4.4.0
      with:
        fetch-depth: 0
    - id: select
      uses: ./action/select-tests
      with:
        base: ${{ github.event.pull_request.base.sha }}
        head: ${{ github.event.pull_request.head.sha }}
        app-root: my-app
        catalog: my-app/tests/catalog.json
        QA_AGENT_URL: ${{ vars.QA_AGENT_URL }}
        QA_AGENT_CI_AUDIENCE: ${{ vars.QA_AGENT_CI_AUDIENCE }}
```

What to check when you adapt it:

- **`id-token: write` is required to ask the agent.** Without it, or on a pull request from a fork, no token is minted and the agent cannot be called. A change whose files a spec covers is still matched locally from the committed catalog. When any changed file is uncovered, the action falls back to `mode=all`.
- **The action calls the agent only for uncovered files.** Files that a spec covers are matched locally from the committed catalog. A stale catalog also gives `mode=all` with no call. Any failure of the call (agent down, timeout, invalid answer) gives `mode=all` as well, so a broken agent never skips a test.
- **The action installs its own dependencies at the repository root.** It runs `npm ci --omit=dev` two levels above `action/select-tests`, so the checkout must hold this repository's `package.json` and lockfile there. It does not install your app's workspace.
- **`QA_AGENT_CI_WORKFLOW` must match the workflow's `name:`.** The agent pins the workflow claim of the OIDC token to `Playwright` by default. If you rename the workflow, set `QA_AGENT_CI_WORKFLOW` on the agent to the new name, or the agent rejects the call.
- **The audience and the repository are pinned.** The agent accepts the token only for `QA_AGENT_CI_AUDIENCE` and the repository in `QA_AGENT_CI_REPOSITORY` (default `QA_AGENT_REPO`). The setup and the Deployment Protection requirement are in [02 Connect setup](02-connect-setup.md#the-ci-side).

## 4. Pick an error source

The guard reads production errors from an HTTP JSON feed, or it runs integrity checks only.

**A. Your tracker has a Connect connector.** Find it with `vercel connect discover <tracker>`, then create and attach it as [02 Connect setup](02-connect-setup.md#error-source-errorsqa-agent) describes. Set:

| Variable | Value |
|---|---|
| `ERROR_SOURCE` | `http` |
| `ERROR_SOURCE_URL` | The endpoint that returns the events. Required with `http` |
| `ERROR_SOURCE_CONNECTOR` | The UID that `vercel connect create` printed, for example `sentry/qa-agent` |
| `ERROR_SOURCE_SCOPES` | Optional comma list. Empty uses the connector's default scope |
| `ERROR_SOURCE_AUDIENCE` | Optional. Empty uses the connector's default audience |

**B. There is no connector.** Leave `ERROR_SOURCE` unset. The guard then runs integrity checks only, and `guard_sweep` returns `{ ok: true, skipped: "no source configured" }`. This is a supported setup. Integrity checks also need `GUARD_INTEGRITY_BASE_URL` (section 5): while it is unset, `integrity_check` returns `{ ok: true, skipped: "no rules configured" }` and the hourly run has nothing to check.

Either way, set `GUARD_USER_ROUTES` to the routes that real users hit. It is a comma list of globs, default `/api/**`. The classifier treats a 5xx on a route that matches one of them as user-facing, so a 5xx on a route outside the list is not user-facing by that rule and goes on to the other classification steps ([06 Design](06-design.md#the-guard)).

### The feed contract

The agent requests `GET <ERROR_SOURCE_URL>?since=<ISO time>` with the Connect bearer token, resolved just before the request and never logged. The request times out after 10 seconds. The response is either an array of events, or an object with an `events` array and an optional `volume` object:

```json
{
  "events": [
    { "id": "e-1", "at": "2026-12-11T09:14:00Z", "message": "Cannot read properties of undefined", "stack": "TypeError: ...\n    at loadCart (/app/src/cart/cart.ts:14:3)", "route": "/api/cart", "status": 500, "count": 42 }
  ],
  "volume": { "/api/cart": 1900 }
}
```

Each event is checked against this shape:

| Field | Type | Rule |
|---|---|---|
| `id` | string, required | Duplicates are dropped |
| `at` | string, required | A date the agent can parse. An unparseable date sorts oldest |
| `message` | string, required | Fingerprinted after normalization (numbers, ids, hex and quoted values removed) |
| `stack` | string | The top frame outside `node_modules`, `node:` and `internal/` becomes the second half of the fingerprint |
| `route` | string | Used by the user-facing rule and the volume ratio |
| `status` | number | An HTTP status. A 5xx on a user route is user-facing |
| `count` | number | Anything that is not a finite number becomes 1. Values are clamped to 1 to 1,000,000 |
| `release` | string | Shown in the issue |
| `clientReported` | boolean | A client-side error is user-facing |

Items that fail the schema are dropped, other keys are ignored, and only the newest 500 events are kept (`MAX_EVENTS` in `agent/lib/error-source.ts`). `volume` maps each route to the number of requests since `since`. Negative, fractional or non-numeric values are dropped. Without `volume`, chronic detection uses the sweep share only.

If your tracker's JSON differs from this shape, write a small mapper in front of the endpoint that returns it. The rest of the guard does not change. A source that fails returns `{ ok: false, error }` from the sweep instead of throwing.

## 5. Write integrity rules

Integrity rules are JSON files in `guard/rules/`, one rule per file. Each rule reads one number from a health endpoint and compares it with a threshold. The shipped rules show the format. This is `guard/rules/orders-without-items.json`:

```json
{
  "id": "orders-without-items",
  "description": "Synthetic rule: orders that have no line items",
  "path": "/api/health/integrity",
  "auth": "none",
  "select": "orders.withoutItems",
  "op": "gt",
  "threshold": 0,
  "severity": "high"
}
```

| Key | Rule |
|---|---|
| `id` | Lowercase letters, digits and hyphens, 1 to 60 characters. It is the marker key of the issue |
| `description` | Free text, shown in the issue |
| `path` | Starts with `/`. The probe is a GET to `GUARD_INTEGRITY_BASE_URL` plus this path |
| `auth` | `none` for a public endpoint. `connect` for an endpoint that needs a credential, which then needs `GUARD_INTEGRITY_CONNECTOR` (default `integrity/qa-agent`) |
| `select` | A dotted path with `[n]` indexes, for example `carts.negativeTotal` or `items[0].total` |
| `op` | One of `gt`, `gte`, `lt`, `lte`, `eq`, `neq`. The rule is violated when `value op threshold` is true |
| `threshold` | A number |
| `severity` | `critical`, `high` or `low` |

A rule is a violation when `value op threshold` holds, so `gt` with threshold `0` reports any positive count. A violation opens one issue with the marker `<!-- qa-agent:integrity id=<rule id> -->`, under the same cooldown and mute rules as the sweep. A file that fails the schema is listed in the result's `invalid` list and skipped. A `select` that finds no value is a skip entry for that rule only.

Integrity checks run only when `GUARD_INTEGRITY_BASE_URL` is set to the origin of your health endpoint (no trailing path). Without it the tool returns `skipped` and no rule is probed. Your health endpoint must return JSON that holds the numbers the rules select. The demo's `GET /api/health/integrity` is the example to copy.

## 6. Set the noise patterns

`guard/noise.json` is a JSON array of regular expression sources. Each pattern is compiled with `new RegExp(source)`, with no flags, and tested against every message of a cluster. A cluster that matches is noise, and the guard drops it: no issue and no line in the brief.

The shipped list covers browser noise that is not an application failure:

```json
[
  "^Script error\\.?$",
  "ResizeObserver loop (limit exceeded|completed with undelivered notifications)",
  "Non-Error promise rejection captured",
  "(chrome|moz|safari-web)-extension://",
  "^The operation was aborted\\.?$",
  "^Load failed$"
]
```

Two rules keep this safe. The order of classification puts the user-facing rule first: a 5xx on a user route, or a client-reported error, stays user-facing even when a pattern matches its message. And a pattern is matched case-sensitively, so anchor a narrow pattern and escape the characters you mean literally (`\\.` in JSON). Keep patterns narrow: a broad pattern hides real errors from the guard.

## 7. Keep the denylist out of the repository

Before you publish a copy of this repository, run the leak scan with your own terms (client names, internal hostnames, real addresses). The denylist lives in the `LEAK_DENYLIST` repository secret, comma or newline separated, and is never committed. Run the file scan locally with:

```bash
LEAK_DENYLIST="term one,term two" node scripts/leak-scan.mjs
```

The scan reports `path:line` and never prints the matched text. Setup, the gitleaks step and the workflow are in [03 Deploy](03-deploy.md#the-leak-scan-workflow). The unit tests in `test/docs-hygiene.test.ts` also fail when a document contains an em dash, an email address other than `demo@example.test`, or a token-shaped string, and when a documented `npm run` script does not exist, so `npm test` catches those in your docs too.

## Checklist

- [ ] `QA_AGENT_REPO`, `QA_AGENT_APP_ROOT` and `QA_AGENT_CATALOG_PATH` point at your repository and app.
- [ ] The `select` job's `app-root` and `catalog` inputs match them, and the `test` job runs your app.
- [ ] Every spec has an `@covers` header, and the catalog is rebuilt and committed.
- [ ] `QA_AGENT_CI_WORKFLOW` matches the name of the test workflow.
- [ ] The error source is set (`ERROR_SOURCE=http` with a connector) or left unset on purpose, and `GUARD_USER_ROUTES` matches your user-facing routes.
- [ ] `GUARD_INTEGRITY_BASE_URL` is set, and each rule in `guard/rules/` selects a number your health endpoint returns.
- [ ] `guard/noise.json` holds only patterns you have checked against real messages.
- [ ] `LEAK_DENYLIST` is set, and the local leak scan passes.

Next: [05 Evals](05-evals.md) for the eval fixtures, and [06 Design](06-design.md) for how the parts fit.
