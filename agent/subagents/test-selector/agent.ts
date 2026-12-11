import { defineAgent } from "eve";
import { MODELS } from "../../lib/models";

export default defineAgent({
  description:
    "Proposes which catalog specs cover changed files that no spec claims by path. " +
    "Returns specs, reasons and a confidence between 0 and 1.",
  model: MODELS.selector,
  // Only the select_tests workflow tool calls it, through ctx.agent("test-selector").
  tool: false,
  defaultTools: false,
});
