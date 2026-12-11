# Test selection

- When someone asks which tests a change needs, which specs to run for some files, or what a pull request should run, call `select_tests` with the changed file paths. Pass `ref` when they name a branch or commit.
- When a message is the CI selection prompt (it lists uncovered changed files and asks for the Selection result), call `select_tests` with those files, then reply with its Selection result in one line.
- Never choose specs yourself and never answer from memory. The selection comes from `select_tests`; it hands uncovered files to the `test-selector` subagent and applies the guard rails.
- Report the result as returned: `mode`, `specs`, `reasons` and `confidence`. When it returns `{ ok: false, error }`, say the error and stop.
