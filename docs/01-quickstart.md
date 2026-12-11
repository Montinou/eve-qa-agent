# 01 Quickstart

This page takes you from a clean clone to the whole story running on your machine: the demo shop app, its Playwright suite, a planted fault, the agent in dev mode and the evals. Nothing here touches GitHub, Slack, an error source or a Vercel account. The next page, [Connect setup](02-connect-setup.md), wires the real services.

## Prerequisites

| You need | Why |
|---|---|
| Node 24 or later (Vercel runs 26.x, pinned in `engines`) | The agent, the tests and the demo app |
| npm | The lockfile is `package-lock.json`; use `npm ci` |
| `AI_GATEWAY_API_KEY`, only for the steps marked "model call" | Models go through AI Gateway. Everything else runs offline |

## 1. Clone and install

```bash
git clone https://github.com/<your-account>/eve-qa-agent.git
cd eve-qa-agent
npm ci
```

`npm ci` also installs the demo app, which is an npm workspace (`examples/demo-app`).

Install the browser the suite drives, once:

```bash
npx playwright install chromium --with-deps
```

On macOS or a machine where you manage system packages yourself, drop `--with-deps`.

## 2. Check the project

```bash
npm run typecheck
npm test
npm run build
```

`npm test` runs the unit tests (`test/*.test.ts`, vitest). `npm run build` runs `eve build`. These are the same three steps as `.github/workflows/ci.yml`.

## 3. Run the demo app and its suite

The demo target is a small shop in `examples/demo-app`: pages `/signin`, `/products`, `/products/:id`, `/cart` and `/checkout`, and a JSON API under `/api`. It uses only Node's built-in `http` and keeps everything in memory, so a reset restores the seed.

Start it by hand if you want to click around:

```bash
npm start -w examples/demo-app
```

It listens on `PORT` (default 4173). Sign in with `demo@example.test` and `demo-pass`. The seeded products are Desk Lamp (40.00), Notebook (5.00) and Backpack (60.00); a checkout total is the subtotal plus a flat shipping of 5.00.

Run the suite. Playwright starts the app itself (`webServer` in `examples/demo-app/playwright.config.ts`), so stop the hand-started one first or let it be reused:

```bash
npm test -w examples/demo-app
```

Expected: 9 passed. Locally the reporters write a JSON report to `examples/demo-app/playwright-report/report.json` and an HTML report to `examples/demo-app/playwright-html`. In CI the reporter is `blob`, merged into the `playwright-report-json` artifact by `.github/workflows/playwright.yml`.

### What the suite contains

`examples/demo-app/tests/` holds:

- `pages/`: one page object per screen (`sign-in.ts`, `catalog.ts`, `cart.ts`, `checkout.ts`).
- `fixtures.ts`: exposes those page objects as fixtures (`signIn`, `catalog`, `cart`, `checkout`) plus an automatic `resetApp` fixture that calls `POST /api/reset` before every test.
- Four specs, one per area (`auth`, `catalog`, `cart`, `checkout`), tagged `@smoke` and `@critical` in the test titles.
- `catalog.json`: the generated list of specs the selector reads.

Two things the design spec (U3) mentions are not built, on purpose. The fixtures do not provide a signed-in page, an API client or a data factory: specs sign in through the `signIn` page object. And the demo app has no route authentication: the sign-in page checks the demo credentials, but no route is gated behind a session, so a spec can open `/cart` directly.

## 4. Trigger a fault

`DEMO_FAULT` plants exactly one known defect in the demo app. The suite is the detector.

| `DEMO_FAULT` | What changes | What fails |
|---|---|---|
| `checkout-total` | The checkout total omits the 5.00 shipping | One `checkout` spec (the order total) |
| `search-empty` | Search returns nothing | One `catalog` spec (search narrows the list) |
| `slow-cart` | The cart answers after 4000 ms | The two `cart` specs, which time out waiting for the cart |
| `integrity-orphan-orders` | `GET /api/health/integrity` reports orders without items; the UI is unchanged | Nothing in the suite. It is the fault the guard's integrity check finds (see [Deploy](03-deploy.md)) |

```bash
DEMO_FAULT=checkout-total npm test -w examples/demo-app
```

Expected: 1 failed (`order total is 45.00 for one Desk Lamp`), 8 passed. That failure is what the triage tool turns into a classified pull request comment once the agent is deployed.

## 5. Run the agent locally

The agent reads its integrations through ports. With `QA_AGENT_FIXTURES=<dir>` it uses the fixture port instead: reports, pull requests, issues and error events come from files in the folder, and every write is appended to `<dir>/.writes.json`. No Connect, no network.

```bash
export QA_AGENT_FIXTURES=evals/fixtures/triage
npx eve dev --no-ui --port 2000 > eve-dev.log 2>&1 &
until grep -q '^\[DEV\] ready at ' eve-dev.log; do sleep 0.5; done
```

Starting the dev server and waiting for `[DEV] ready at` needs no key and costs nothing.

Model call: ask it to triage the fixture run. This needs `AI_GATEWAY_API_KEY` in the environment (or a linked Vercel project, see [Connect setup](02-connect-setup.md)) and spends a few AI Gateway calls:

```bash
export AI_GATEWAY_API_KEY=...
npx eve remote connect --url http://127.0.0.1:2000 --print "Why did CI run run-500 fail? Triage it on PR 101."
cat evals/fixtures/triage/.writes.json
```

Clean up, because the fixture folder is tracked and a leftover `.writes.json` counts as earlier writes in the evals:

```bash
rm -f evals/fixtures/triage/.writes.json
kill %1
```

The [README](../README.md) has the same demo with a short explanation of what each step records.

`eve dev` never fires the hourly and daily schedules. To run one once while you iterate, call the dev route:

```bash
curl -X POST http://localhost:2000/eve/v1/dev/schedules/guard-sweep
```

The route exists only in development. The schedule names are `guard-sweep` and `guard-brief`. Firing one starts a session on the lead model, so it is a model call too. With no `ERROR_SOURCE` set, the sweep reports that it was skipped.

## 6. Run the evals

List them first. This needs no key:

```bash
npx eve eval --list
```

Then, only when you want the live run:

```bash
export AI_GATEWAY_API_KEY=...
npm run eval
```

Read these four points before you run it.

1. `npm run eval` is a pre-production step. It makes live model calls through AI Gateway, so it needs `AI_GATEWAY_API_KEY` and costs AI Gateway spend. Nothing in this repository runs it unless a key is present.
2. The in-process Evals workflow (`.github/workflows/evals.yml`) runs `npm run eval -- --strict` only when the `AI_GATEWAY_API_KEY` repository secret exists. Without the secret it skips the eval step and spends nothing.
3. eve evals cannot set a per-case identity: a message session runs as local dev, and a schedule eval runs as the schedule's own identity. Who may run which tool is proven by unit tests, not evals: `test/authorize.test.ts`, `test/guard-command-tool.test.ts` and `test/propose-fix-tool.test.ts`.
4. Evals use the fixture port and stubs for the model-called tools and the fixer's sandbox tools. They never reach Connect.

[docs/05-evals.md](05-evals.md) explains each eval file.

## Next

- [02 Connect setup](02-connect-setup.md): create the connectors and the CI side.
- [03 Deploy](03-deploy.md): ship it, set the variables, run the live check.
- [04 Adapt it to your app](04-adapt-to-your-app.md), [05 Evals](05-evals.md), [06 Design](06-design.md).
