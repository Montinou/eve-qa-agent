import { defineAgent } from "eve";
import { MODELS } from "../../lib/models";

export default defineAgent({
  description:
    "Classify undecided production error clusters as user_facing, internal or noise, quoting evidence verbatim from the cluster's messages or stack. " +
    "Returns one verdict per cluster.",
  model: MODELS.watcher,
  // Not exposed as a tool: a caller invokes it by name, and the root model never sees it as a tool.
  tool: false,
  // Cluster text is untrusted: no built-in bash, file, fetch or agent tools.
  defaultTools: false,
});
