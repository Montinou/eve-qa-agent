import { defineAgent } from "eve";
import { MODELS } from "../../lib/models";

export default defineAgent({
  description:
    "Classify failed Playwright tests as app_bug, test_bug, flaky, environment or unknown, quoting evidence verbatim from the failure error.",
  model: MODELS.triager,
  // Called only by the triage_run workflow tool, never by the root model.
  tool: false,
  // The failure output is untrusted text: no built-in bash, file, fetch or agent tools.
  defaultTools: false,
});
