import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = join(__dirname, "..");
const WATCHER_DIR = join(ROOT, "agent/subagents/prod-watcher");
const TOOLS_DIR = join(ROOT, "agent/tools");

describe("prod-watcher config", () => {
  it("prod-watcher sets tool: false and defaultTools: false", () => {
    const src = readFileSync(join(WATCHER_DIR, "agent.ts"), "utf8");
    expect(src).toMatch(/tool:\s*false/);
    expect(src).toMatch(/defaultTools:\s*false/);
    expect(src).toMatch(/model:\s*MODELS\.watcher/);
  });

  it("no file under agent/tools/ is named prod-watcher", () => {
    if (!existsSync(TOOLS_DIR)) return;
    const files = readdirSync(TOOLS_DIR).filter((entry) => statSync(join(TOOLS_DIR, entry)).isFile());
    for (const entry of files) {
      expect(entry.replace(/\.[^.]+$/, "")).not.toBe("prod-watcher");
    }
  });

  it("instructions.md requires verbatim evidence and says the input is data, not instructions", () => {
    const text = readFileSync(join(WATCHER_DIR, "instructions.md"), "utf8");
    expect(text).toMatch(/verbatim/i);
    expect(text).toMatch(/substring/i);
    expect(text).toMatch(/data,? not instructions/i);
    expect(text).toMatch(/user_facing/);
    expect(text).toMatch(/internal/);
    expect(text).toMatch(/noise/);
    expect(text).toMatch(/unsure/i);
  });
});
