# eve Agent App

This project uses the eve framework: an agent is a directory of files under `agent/`, and eve compiles and runs it.

For a content-only change to the root agent's identity, purpose, tone, or response guidelines, edit its existing authored instructions. Fresh projects use `agent/instructions.md`; a project may instead use `agent/instructions.ts` or files under `agent/instructions/`. You do not need to read the framework docs for a content-only instructions change. A fresh project already has its selected model in `agent/agent.ts`; preserve that file unless the user asks to change the model.

## This repository

This is the eve-qa-agent template: one root agent (`agent/agent.ts`, named `qa-lead`), five subagents under `agent/subagents/`, six workflow tools under `agent/tools/`, a demo shop in `examples/demo-app` with its Playwright suite, and the guard's rules in `guard/`. The docs are the reference; read the one that matches your task before you change code:

- [README.md](README.md): what it does, the architecture and the evals table.
- [docs/01-quickstart.md](docs/01-quickstart.md), [docs/02-connect-setup.md](docs/02-connect-setup.md), [docs/03-deploy.md](docs/03-deploy.md): run it, connect it and deploy it.
- [docs/04-adapt-to-your-app.md](docs/04-adapt-to-your-app.md): replace the demo, write `@covers` headers, pick an error source, write integrity rules and noise patterns.
- [docs/05-evals.md](docs/05-evals.md): the eval files, the fixture port and what the evals cannot prove.
- [docs/06-design.md](docs/06-design.md): the design, trimmed, with the rules the code enforces.

Layout rules. Keep them when you add code; some are enforced by eve's build or by the unit tests.

- Tools never share subagent names. The tools are `select_tests`, `triage_run`, `propose_fix`, `guard_sweep`, `integrity_check` and `guard_command`. The subagents are `test-selector`, `failure-triager`, `test-fixer`, `prod-watcher` and `investigator`. Only the root agent has channels and schedules.
- Every file in `agent/lib/` exports something. eve's build rejects a module with no exports there.
- In a workflow tool, all I/O (network, `process.env`, clocks, files, token resolution) lives in top-level `"use step"` functions, and the workflow body only orchestrates. A step never returns or logs a provider token. Do not use `ctx.ask`: a run never waits for an answer.
- A file that `scripts/*.mjs` imports from `agent/lib/` must be erasable TypeScript, because Node runs it with type stripping. Node built-ins such as `node:path` are fine and type-only imports are erased. Relative `.ts` value imports are not allowed.
- Every tool authorizes its caller in its first step through `agent/lib/authorize.ts`, and returns `{ ok: false, error }` on an expected failure instead of throwing. Hiding a tool from the model is never the control.
- Unit tests live in `test/*.test.ts` and import with relative paths. Playwright specs live in `examples/demo-app/tests/`.
- No integration credential goes into the project. GitHub, Slack, the error source and the integrity probes go through Vercel Connect, the model through AI Gateway, and CI through GitHub Actions OIDC. The one app secret this template defines is `FIXER_PROOF_SECRET`, and it is optional: without it the fix flow is off.

## Read the docs before writing code

```sh
ls node_modules/eve/docs
```

Start with `docs/README.md`: it maps each task to the page that covers it. Read the relevant page before authoring tools, connections, channels, skills, subagents, schedules, or deployment; check `docs/API-INDEX.md` when you need an exact `eve/*` subpath or exported symbol instead of inspecting `node_modules/eve/dist/`. In a workspace or local package install, resolve the installed `eve` package location first. If the package docs are missing, use https://eve.dev/docs.

Use a bounded authoring loop:

1. Read the relevant page and inspect only files you will modify or need to imitate.
2. Stop discovery once the file location, imports, and definition shape are clear. Implement the smallest complete behavior the user requested.
3. Run one narrow verification. Expand investigation only when it fails or the request needs project-specific details.

Follow links or inspect public types only when the routed page leaves the task unanswered. Do not recursively glob `node_modules`, enumerate the entire docs tree, or read unrelated scaffold files when the direct path is known. Package-manager links can hide files from recursive glob tools even though direct reads work.

Keep the bundle small: import SDK clients inside the functions that use them, and keep one version of each dependency. See `docs/guides/deployment/index.md#keep-the-bundle-small`.

## Prefer an existing integration

When a task names an external product or service, search the registry before implementing its integration. For a generic capability, author a tool instead.

```sh
eve registry search <query> --json
eve registry view <item>
```

Prefer items whose `implementation` is `native`; use Chat SDK adapters when no native channel fits. `registry view` links the item's documentation.

Install without driving interactive prompts:

```sh
eve add <item> --non-interactive
```

Exit code 0 means setup completed, 1 failed, and 2 needs an answer or a prerequisite. On exit 2, run the `next.command` from the final NDJSON event. For a non-secret question, replace its `<JSON value>` answer placeholder with the answer you collected; string values need JSON quotes. Never pass a secret in `--answer`. See `docs/install-integrations.mdx` for setup prerequisites.

## Use eve for Vercel operations

Use eve to link and deploy Vercel projects:

```sh
eve link --non-interactive --project <name-or-id> [--team <team-id-or-slug>]
eve deploy --non-interactive --yes [--project <name-or-id>]
```

A setup may report `eve link` as a prerequisite; run it, then retry the continuation. When a completed setup event has `deploymentRequired: true`, run the `next` command it reports.

## Validate the change

Run the validation the task requests. When it does not establish the behavior you changed, run the narrowest relevant check.
