import { defineAgent } from "eve";
import { MODELS } from "../../lib/models";

export default defineAgent({
  description:
    "Propose one hypothesis for a critical production error cluster from the cluster, the release and the spec history, quoting evidence verbatim from the input.",
  model: MODELS.investigator,
  // Called only by the guard sweep workflow tool, never by the root model.
  tool: false,
  // The cluster, release and spec history are untrusted text: no built-in bash, file, fetch or agent tools.
  defaultTools: false,
});
