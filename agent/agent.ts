import { defineAgent } from "eve";
import { MODELS } from "./lib/models";

export default defineAgent({
  model: MODELS.lead,
  reasoning: "high",
  // Tool output is untrusted text: no built-in bash, file, fetch or agent tools.
  defaultTools: false,
});
