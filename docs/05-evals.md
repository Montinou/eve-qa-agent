# 05 Evals

Evals check what the agent does when a model reads a message: which workflow tool it calls, with which input, and what the tools write. The unit tests in `test/` check the pure logic underneath (classification, selection, state, parsing). The evals in `evals/` run the whole agent in process against fixture data, with a few tools stubbed.

Read these three points before you run them. They set what the evals can and cannot prove.

1. **`npm run eval` is a pre-production step.** It makes live model calls through AI Gateway, so it needs `AI_GATEWAY_API_KEY` and it spends AI Gateway credits. Nothing in the repository runs it on its own. The in-process Evals workflow (`.github/workflows/evals.yml`) runs `npm run eval -- --strict` only when the `AI_GATEWAY_API_KEY` repository secret exists. Without the secret, that step is skipped and nothing is spent.
2. **Evals cannot set a per-case identity.** A message sent in an eval runs as local dev, and a dispatched schedule runs as the schedule's own app identity. Nothing else. Local dev may call `select_tests` and `triage_run`, and is refused by `propose_fix`, `guard_sweep`, `integrity_check` and `guard_command`. So an eval cannot show that a commenter without write permission is refused, that a GitHub writer is allowed, or that a Slack admin may mute. Those rules are proven by unit tests: `test/authorize.test.ts`, `test/guard-command-tool.test.ts` and `test/propose-fix-tool.test.ts`. The evals cover what the model does and what the tools return and write for those two identities, for example that a refused call writes nothing and that a scheduled sweep opens the right issues.
3. **The fixer proof is checked against the fixer model's run, not against the code that ships.** `propose_fix` opens a PR only when the HMAC proof from `run_spec` matches the returned patch and the head commit. The proof binds a passing run to a diff, but only as the fixer model produced it: a spec the model writes can change files outside the hashed diff between runs, and a symlink under `tests/` can point elsewhere. CI on the pull request's head branch is the real gate for a fix. See [06 Design](06-design.md#known-limits).

## Commands

```bash
npx eve eval --list      # lists every case; needs no key and no spend
export AI_GATEWAY_API_KEY=...
npm run eval             # runs every case live, in process; model calls and spend
```

`npx eve eval --list` prints one line per case: a name (`<file>/<number>`, or the file name alone for the smoke eval) followed by the case's description. At the time of writing it lists 37 cases in 9 files.

## What each file checks

| File | Cases | What it checks |
|---|---|---|
| `evals/smoke.eval.ts` | 1 | A plain greeting gets an answer and calls no tool |
| `evals/routing.eval.ts` | 5 | Each message reaches one workflow tool with the right input. Every workflow tool is stubbed, and each case asserts the others were not called |
| `evals/selection.eval.ts` | 3 | A file a spec covers maps to that spec with no selector call. A low-confidence proposal gives `all`. A docs-only change selects nothing |
| `evals/triage.eval.ts` | 6 | Each failure kind is classified: `app_bug` with no fix hint, `test_bug`, `flaky`, `environment`. The failure list is truncated at `TRIAGE_MAX_FAILURES`. A rerun edits the comment the bot already wrote |
| `evals/fixer.eval.ts` | 4 | `propose_fix` refuses the local-dev caller on each fixture with `not allowed`, opens no PR and starts no fixer run |
| `evals/guard.eval.ts` | 9 | A new critical cluster opens one issue and calls the investigator. A third critical cluster gets no investigation. A known fingerprint comments once its count doubles after the cooldown. Cooldown, chronic, noise, mute and forged-marker text behave as specified. A plain message that asks for a sweep runs as local dev: any `guard_sweep` call is refused, or none is made, and nothing is written. The GitHub writer refusal is a unit test |
| `evals/integrity.eval.ts` | 3 | A violated rule opens one issue with its marker, a passing rule writes nothing, and the cooldown holds |
| `evals/brief.eval.ts` | 2 | Two briefs record one created issue, then one update. With a Slack channel, one notification links the brief issue |
| `evals/guard-command.eval.ts` | 4 | `guard_command` is reached from text, each result agrees with the recorded writes, and a refused call writes nothing |

The fixer evals stub the fixer's sandbox tools. `propose_fix` refuses local dev before it starts the fixer, so those sandbox stubs are never reached today. They are kept for the day an eval can run as a writer.

## Configuration

`evals/evals.config.ts` sets two things for the whole run:

- `maxConcurrency: 1`. The fixture environment is process-global, so one eval runs at a time.
- `setup` loads the `base` scenario and `teardown` releases the temporary directories.

## The fixture port

An eval selects a scenario with `useScenario(name, env?)` from `evals/lib/fixtures.ts`. It copies `evals/fixtures/<name>/` into a fresh temporary directory and sets `QA_AGENT_FIXTURES` to that directory. From then on, the agent's ports are in-memory fakes that read the JSON in the directory, and no call reaches GitHub, Slack, the error source or Connect. The real implementations are never constructed under fixtures.

The layout of a scenario directory:

| Path | Content |
|---|---|
| `runs/<id>/report.json` | A Playwright JSON report for run `<id>` |
| `prs/<n>.json` | `{ headRef, headSha, headRepo?, baseRepo?, comments: [{ id, body, author: { login, type } }] }` |
| `files/<path>` | A repository file, read at a ref (used by the selector and the catalog) |
| `permissions.json` | `{ default, <login> }`, the permission each login has on the repository |
| `issues.json` | An array of issues |
| `comments/<issue n>.json` | An array of comments on issue `<n>` |
| `errors/events.json` | The error events the sweep reads. `ERROR_SOURCE=fixture:<path>` reads the same format |
| `errors/volume.json` | Requests per route, for the volume ratio |
| `probes.json` | `{ "<path>": <json> }`, the answer of each integrity probe |

The fixture bot login is `qa-agent-fixture[bot]` (`FIXTURE_BOT_LOGIN` in `agent/lib/fixture-port.ts`). A marker counts only when its author is that login with type `Bot`, so a fixture comment that should count must be written with that author.

Every write is appended to `<dir>/.writes.json` as `{ op, ...args }`. The `op` is one of `createComment`, `updateComment`, `createIssue`, `updateIssueBody`, `commentIssue`, `addLabels`, `createDraftPr`, `notify`. The evals read it with `scenario.writes()` and assert on it.

The scenario folders in `evals/fixtures/` are tracked, and a copy is what runs, so a `.writes.json` left in a tracked folder would be read as earlier writes. Keep the folders clean. The quickstart shows the cleanup after a manual run.

## Stubs

`t.session({ stubs })` replaces the tools the model calls with canned answers, so a routing eval can check the input the model chose without running the tool. The rules:

- Stubs go only to tools the model calls: the six workflow tools in the routing evals, and the fixer's sandbox tools in the fixer evals.
- A stub is allowed only for the `localDev()` identity. The `allowToolStubs` grant is added by `withToolStubs` in `agent/lib/eve-auth.ts` to that entry alone, so a request cannot ask for a stub.
- A stub replaces the whole tool, so a stubbed tool never runs its authorization step. That is why `propose_fix` is deliberately not stubbed in the fixer evals, and `guard_command` is not stubbed in its evals: the refusal cases there need the real tool to run.

## Adding an eval

1. **Make the fixture.** Copy the closest folder under `evals/fixtures/` and change the data. Keep it synthetic: no real names, addresses or tokens. `test/docs-hygiene.test.ts` fails on an email address other than `demo@example.test`.
2. **Write the case.** Add a `defineEval` to the matching `evals/*.eval.ts` file, or a new `<name>.eval.ts`. Call `useScenario` with your folder name, `t.send` a message, then assert with `t.calledTool(name, { input })` and `t.check` on the reply or on `scenario.writes()`.
3. **Verify the way the plan does for eval tasks.** Run `npx eve eval --list` to confirm the case is listed, and `npx tsc` to typecheck. Do not run `npm run eval` (the live run) while writing; it spends AI Gateway credits.
4. **Keep the unit test.** If the behavior depends on who called, add the case to the authorization unit tests as well. An eval cannot prove that.

Next: [06 Design](06-design.md) for how the agent, its tools and the guard fit together.
