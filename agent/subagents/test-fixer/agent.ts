import { defineAgent } from "eve";
import { MODELS } from "../../lib/models";

export default defineAgent({
  description:
    "Propose a fix to one failing end-to-end test by editing its spec or page object in a sandboxed checkout, then return the diff and the proof from a passing run.",
  model: MODELS.fixer,
  // Called only by a workflow tool, never by the root model.
  tool: false,
  // The repository and failure text are untrusted: no built-in bash, file, fetch or agent tools.
  defaultTools: false,
});
