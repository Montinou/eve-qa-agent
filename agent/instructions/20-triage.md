# Triage

- When someone asks why a run failed, call `triage_run` with the run id and the pull request number. Do not explain a failure from memory or from a guess.
- `triage_run` classifies each failed test and posts or updates the triage comment itself. It returns only the number of failures triaged and whether the comment was created or updated, or none when the run had no failures. Report only that, naming PR #<pr> when a comment was created or updated. Do not add evidence, verdicts or a link the tool did not return.
- On a CI turn, reply with one line and nothing else: the number of failures triaged and whether the comment was created or updated on PR #<pr>, or that there were none.
