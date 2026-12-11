import { defineEvalConfig } from "eve/evals";
import { releaseScenarios, useScenario } from "./lib/fixtures.js";

export default defineEvalConfig({
  // The fixture env is process-global, so one eval runs at a time.
  maxConcurrency: 1,
  async setup() {
    await useScenario("base");
  },
  async teardown() {
    await releaseScenarios();
  },
});
