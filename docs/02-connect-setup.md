# 02 Connect setup

This is the one setup guide for the integrations. Every service the agent talks to goes through [Vercel Connect](https://vercel.com/docs/connect), the model goes through AI Gateway, and CI authenticates with GitHub Actions OIDC. The project holds no GitHub private key, no webhook secret, no provider token and no Vercel token. The only secret of the agent is `FIXER_PROOF_SECRET`, covered in [Deploy](03-deploy.md).

Do this on a sandbox copy first: a repository you can write issues and draft pull requests to, and a Vercel project you can deploy to. [Deploy](03-deploy.md) ends with a live check you run against that copy.

## The connectors at a glance

A connector is owned by a Vercel team and is identified by a UID of the form `<service>/<name>`, for example `github/qa-agent`. Creating a connector and attaching a project to it are two separate commands. The agent reads each UID from an environment variable, with the default below.

| Connector | Variable (default) | Needed when | Created with |
|---|---|---|---|
| GitHub App | `QA_AGENT_GITHUB_CONNECTOR` (`github/qa-agent`) | Always. Comments, issues, draft pull requests, the guard's state | `eve add channel/github`, then the install from the Connect dashboard |
| Slack app | `QA_AGENT_SLACK_CONNECTOR` (`slack/qa-agent`) | Optional. Slack commands, alerts and the brief | `eve add channel/slack` |
| Error source | `ERROR_SOURCE_CONNECTOR` (`errors/qa-agent`) | Only when `vercel connect discover` finds a connector for your error tracker | `vercel connect create`, `vercel connect attach` |
| Integrity probes | `GUARD_INTEGRITY_CONNECTOR` (`integrity/qa-agent`) | Only when a rule in `guard/rules/*.json` has `"auth": "connect"` | `vercel connect create`, `vercel connect attach` |

CI needs no connector and no secret. It is covered under [The CI side](#the-ci-side).

The defaults `errors/qa-agent` and `integrity/qa-agent` are placeholders. A real UID starts with the service name, so set the variable to the UID that `vercel connect create` prints.

## Prerequisites

- The Vercel CLI, signed in to the team that will own the connectors: `vercel login`, then `vercel whoami` to confirm.
- A Vercel project for the agent, linked to this directory. `eve link` does the link and also pulls the AI Gateway credential:

```bash
npx eve link --non-interactive --project <project-name> --team <team-slug>
```

  `vercel link` alone also works when you only need the link (see [Local development](#local-development)).
- Admin access to the GitHub repository the agent will work on.

Inspect what already exists before you create anything:

```bash
vercel connect list                  # connectors linked to this project
vercel connect list --all-projects   # every connector of the team
vercel connect list --type github    # filter by type: slack, github, oauth, custom
```

## GitHub: `github/qa-agent`

The GitHub channel (`agent/channels/github.ts`) takes its credentials from `connectGitHubCredentials(...)`. Connect creates and hosts the GitHub App, forwards its webhooks to `/eve/v1/github` and checks their signature, and mints installation tokens. You hold nothing.

1. Create the connector with eve's guided setup:

```bash
npx eve add channel/github
```

   It signs you in, links the project, creates the connector and routes webhooks to `/eve/v1/github`. This repository already has `agent/channels/github.ts` with the template's hooks (the CI-turn handling and the reply delivery), so do not let the command replace it. Run it without `--overwrite`, decline any prompt to rewrite the file, and check that `git diff agent/channels/github.ts` is empty afterwards. If you named the connector something other than `github/qa-agent`, set `QA_AGENT_GITHUB_CONNECTOR` to its UID.

2. Confirm the connector exists and is attached to the project:

```bash
vercel connect list --type github
```

   If the project is not attached, attach it. With no `-e` flag it enables production, preview and development:

```bash
vercel connect attach github/qa-agent
```

3. Install the App on **one repository only**, the one the agent works on. Open the connector in the Connect dashboard and use its GitHub install link:

```bash
vercel connect open github/qa-agent
```

   Choose "Only select repositories" and pick the repository. The template is single tenant: it uses the connector's default installation, so one App installation on one repository is the whole model.

4. Make sure the App receives these webhook events: `issue_comment`, `pull_request_review_comment` and `workflow_run`. The first two start a turn when someone writes the invocation token. `workflow_run` is what starts a triage turn when the Playwright workflow fails on a pull request.

**The invocation token.** `agent/channels/github.ts` sets no `botName`, so eve uses the slug of the GitHub App that Connect created. People write that slug after an `@` in a comment (`@<slug> why did run 123 fail`). The triage comment prints its fix hint inside a code span, built from the running App's slug (`` `@<slug> fix <n>` ``), so it notifies nobody; copy it into a new comment to use it. The docs write commands as `@<slug>`.

Who may do what from a GitHub comment is decided in code, not by the prompt: a commenter needs `write` or `admin` permission on the repository, and the table lives in `agent/lib/authorize.ts`.

## Slack, optional: `slack/qa-agent`

Skip this section and the guard works on GitHub issues alone. With Slack, alerts and the daily brief are posted to a channel and people can run guard commands from Slack.

1. Create the Slack app through Connect and install it into a workspace:

```bash
npx eve add channel/slack
```

   As with GitHub, `agent/channels/slack.ts` already exists. Keep it. The manual equivalent of the connector step, taken from the CLI's own help, is:

```bash
vercel connect create slack --connection-method slack-app --name qa-agent
vercel connect attach slack/qa-agent
```

2. Invite the app to the channel that will receive alerts.
3. Set three variables on the Vercel project (see [Deploy](03-deploy.md) for how):

| Variable | Value | Effect when unset |
|---|---|---|
| `GUARD_SLACK_CHANNEL` | The channel id (starts with `C`), from the channel's details panel | Alerts and the brief go to GitHub issues only |
| `GUARD_SLACK_TEAM_ID` | The workspace id (starts with `T`). Opened in a browser, Slack's URL is `app.slack.com/client/<team id>/<channel id>` | Every Slack caller is refused |
| `GUARD_SLACK_ADMINS` | Comma-separated Slack user ids (`U...` or `W...`), from "Copy member ID" on a profile. Group ids and names are rejected at startup | Nobody can run `guard mute` or `guard investigate` |

Members of the configured workspace may run the read verbs (`guard status`, `guard chronic`). Only the admin list may run `guard mute <fingerprint> <hours>` and `guard investigate <fingerprint>`. A bot caller or another workspace is refused. This is proven by `test/guard-command-tool.test.ts` and `test/authorize.test.ts`.

## Error source: `errors/qa-agent`

The guard needs an HTTP JSON source of production error events. Whether you have one depends on whether Connect has a connector for your tracker, and you find out with:

```bash
vercel connect discover <your tracker>     # for example: vercel connect discover sentry
vercel connect discover --json             # the full catalog, machine readable
```

- **A service is listed.** Create a connector for it, attach the project, then set the four variables:

```bash
vercel connect create <service> --name qa-agent
vercel connect attach <service>/qa-agent
```

  Set `ERROR_SOURCE=http`, `ERROR_SOURCE_URL` (the endpoint that returns the events), `ERROR_SOURCE_CONNECTOR=<service>/qa-agent`, and when the provider needs them `ERROR_SOURCE_SCOPES` (comma list) and `ERROR_SOURCE_AUDIENCE`. If the CLI cannot tell how to connect (it lists methods such as `oauth`, `api-key` or `mcp`), run `vercel connect create <service> --help` and pass `--connection-method`. Creation or authorization may open a browser; finish the provider flow there.

- **Nothing is listed.** Leave `ERROR_SOURCE` unset. This is a supported setup, not a failure: with no error source the guard runs **integrity checks only**. `guard_sweep` answers `skipped` ("no source configured"), nothing is swept into issues, and `integrity_check` still runs. `vercel connect create` also accepts the URL of an OAuth or MCP server, but the events endpoint must still return the JSON shape described in [04 Adapt it to your app](04-adapt-to-your-app.md).

The token is resolved inside a workflow step just before each request and is never returned or logged.

## Integrity probes: `integrity/qa-agent`

The three shipped rules in `guard/rules/` all use `"auth": "none"`: they read a public health endpoint, so **no connector is needed**. Set only `GUARD_INTEGRITY_BASE_URL` to the base URL the rules' `path` is resolved against. Empty disables integrity checks.

Create a connector only if you add a rule with `"auth": "connect"`, because the endpoint behind it needs a credential:

```bash
vercel connect discover <your service>
vercel connect create <service> --name qa-agent
vercel connect attach <service>/qa-agent
```

Then set `GUARD_INTEGRITY_CONNECTOR=<service>/qa-agent`. The probe asks Connect for an app token just before each request.

## The CI side

CI reaches the agent with a GitHub Actions OIDC token. No connector, no secret and no stored token are involved. Three pieces fit together.

**1. The workflow grants the permission.** In `.github/workflows/playwright.yml` the `select` job has:

```yaml
permissions:
  contents: read
  id-token: write
```

and calls the `./action/select-tests` action, which mints a fresh token for the audience with `getIDToken(<audience>)` on every call. Pull requests from forks get no token; the action then runs every spec (`mode=all`). Any failure of the call falls back to `mode=all` too, so the agent being down never skips a test.

**2. The workflow knows where the agent is.** Set two repository variables (not secrets):

```bash
gh variable set QA_AGENT_URL --body "https://<your-agent-domain>"
gh variable set QA_AGENT_CI_AUDIENCE --body "https://<your-agent-domain>"
```

The audience is a label both sides agree on. The agent defaults it to `QA_AGENT_URL`, so using the URL for both is simplest. The action only calls the agent for files that no spec covers; everything else is matched locally from the committed catalog.

**3. The agent accepts only that token.** `agent/channels/eve.ts` builds its auth walk in `agent/lib/eve-auth.ts` as `vercelOidc()`, then an `oidc()` entry, then `localDev()`. The `oidc()` entry is pinned:

| Pin | Variable (default) | Value checked |
|---|---|---|
| Issuer | fixed | `https://token.actions.githubusercontent.com` |
| Audience | `QA_AGENT_CI_AUDIENCE` (`QA_AGENT_URL`) | The `aud` claim |
| Repository | `QA_AGENT_CI_REPOSITORY` (`QA_AGENT_REPO`) | The `repository` claim |
| Workflow | `QA_AGENT_CI_WORKFLOW` (`Playwright`) | The `workflow` claim, the `name:` of the workflow file |

If the audience or the repository resolves to nothing, the `oidc()` entry is dropped and CI is rejected (it fails closed, and the action falls back to `mode=all`). There is no `none()` entry in the walk. Only the `localDev()` identity can start a stubbed eval session; a request can never ask for that.

### Deployment Protection

The action sends the GitHub token as `Authorization: Bearer <token>`. It does not send the `x-vercel-trusted-oidc-idp-token` header that Vercel's Trusted Sources feature reads. Two consequences:

- **The URL in `QA_AGENT_URL` must answer without a Vercel login.** Point it at a production domain of the agent project (a generated deployment URL can be protected even for production, depending on the project's settings), and check it from outside your session. A response from the agent itself (an error status with a JSON body, because the request carries no valid token) means the request got past Vercel; Vercel's login or "Authentication Required" page means Deployment Protection is in the way:

```bash
curl -sS -i -X POST "$QA_AGENT_URL/eve/v1/session" -H "content-type: application/json" -d '{}' | head -n 5
```

  With protection in the way, the action simply runs every spec, so the effect is lost savings, not a broken pipeline. Adjust the project's protection in the Vercel dashboard (Settings, Deployment Protection) so the production domain is reachable.
- **Preview deployments are protected by default**, so CI cannot call a preview URL. For a preview you would need a Trusted Sources rule for the GitHub issuer in the project's Deployment Protection settings and a caller that sends the trusted header; the shipped action does not. The supported path is production.

## Preview versus production connectors

A project link authorizes token requests, but it does not isolate a connector's provider installations. Production and preview share an installation unless you create a second connector. For anything that writes (GitHub, Slack), keep preview traffic on its own connector so a preview branch never comments on real pull requests or posts to the real channel.

1. Create a preview connector with triggers, and attach it to the preview environment of one branch. The branch option and the trigger path are the ones `vercel connect attach --help` lists:

```bash
vercel connect create github --name qa-agent-preview --triggers
vercel connect attach github/qa-agent-preview \
  --environment preview \
  --triggers \
  --git-branch <preview-branch> \
  --trigger-path /eve/v1/github \
  --yes
```

   For Slack the same pattern applies with `slack` and `--trigger-path /eve/v1/slack`.

2. Keep the production connector off preview, so the two never overlap:

```bash
vercel connect attach github/qa-agent --environment production --yes
```

3. Tell preview deployments to use the preview connector. The channel files read the UID from the environment at runtime, so a Preview-scoped variable is all it takes:

```bash
vercel env add QA_AGENT_GITHUB_CONNECTOR --environment preview --value github/qa-agent-preview --yes
vercel env add QA_AGENT_SLACK_CONNECTOR --environment preview --value slack/qa-agent-preview --yes
```

   Use `--git-branch <preview-branch>` on those commands to limit them to one branch.

4. Install the preview GitHub App on your sandbox repository only. Do not install it where production's App already is.

The error source and the integrity probes read production data. Do not create preview versions of them; leave `ERROR_SOURCE` unset in the Preview environment so a preview deployment never sweeps real errors.

## Local development

```bash
vercel link                      # link this directory to the agent's Vercel project
vercel env pull                  # writes .env.local with the development environment
```

`vercel env pull` brings in the project's development variables, including the short-lived Vercel OIDC token that Connect and AI Gateway use. That token expires, so pull again when authentication starts failing. `.env.local` is gitignored; never commit it and never print it.

`npx eve dev` then runs the agent against **real** connectors, so a request can comment on a real pull request or open a real issue on the repository the App is installed on. For a safe offline run use the fixture port, as in the [quickstart](01-quickstart.md) (`QA_AGENT_FIXTURES=<dir>`).

Use `.env.example` as the reference for every variable and its default. It is documentation, not a place for secrets.

## Check your setup

```bash
vercel connect list                       # every connector you need is listed for this project
npx eve info                              # the resolved application: channels, tools, schedules
npm run typecheck && npm test
```

Then continue with [03 Deploy](03-deploy.md).
