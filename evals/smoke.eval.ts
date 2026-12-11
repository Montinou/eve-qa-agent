import { defineEval } from "eve/evals";

export default defineEval({
  description: "The agent answers a plain greeting without calling any tool.",
  async test(t) {
    await t.send("Hello, what can you do?");
    t.succeeded();
    t.usedNoTools();
  },
});
