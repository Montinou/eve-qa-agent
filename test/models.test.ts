import { describe, expect, it } from "vitest";
import { readModels } from "../agent/lib/models";

const SONNET = "anthropic/claude-sonnet-5.5";
const HAIKU = "anthropic/claude-haiku-5.5";

describe("readModels", () => {
  it("defaults equal the six spec ids", () => {
    expect(readModels({})).toEqual({
      lead: SONNET,
      selector: HAIKU,
      triager: SONNET,
      fixer: SONNET,
      watcher: SONNET,
      investigator: SONNET,
    });
  });

  it("MODEL_INVESTIGATOR overrides investigator only", () => {
    const m = readModels({ MODEL_INVESTIGATOR: "openai/gpt-x" });
    expect(m.investigator).toBe("openai/gpt-x");
    expect(m.lead).toBe(SONNET);
    expect(m.selector).toBe(HAIKU);
    expect(m.triager).toBe(SONNET);
    expect(m.fixer).toBe(SONNET);
    expect(m.watcher).toBe(SONNET);
  });

  it("an empty env value falls back to the default", () => {
    const m = readModels({ MODEL_LEAD: "", MODEL_SELECTOR: "   " });
    expect(m.lead).toBe(SONNET);
    expect(m.selector).toBe(HAIKU);
  });
});
