import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = join(__dirname, "..");
const FIXER_DIR = join(ROOT, "agent/subagents/test-fixer");
const TOOLS_DIR = join(ROOT, "agent/tools");

function read(rel: string): string {
  return readFileSync(join(ROOT, rel), "utf8");
}

describe("test-fixer config", () => {
  it("test-fixer sets tool: false", () => {
    expect(read("agent/subagents/test-fixer/agent.ts")).toMatch(/tool:\s*false/);
  });

  it("test-fixer sets defaultTools: false", () => {
    expect(read("agent/subagents/test-fixer/agent.ts")).toMatch(/defaultTools:\s*false/);
  });

  it("no file under agent/tools/ is named test-fixer", () => {
    if (!existsSync(TOOLS_DIR)) return;
    const names = readdirSync(TOOLS_DIR).map((entry) => entry.replace(/\.[^.]+$/, ""));
    expect(names).not.toContain("test-fixer");
  });

  it("instructions.md tells the model to copy the proof verbatim and never to edit application source", () => {
    const text = read("agent/subagents/test-fixer/instructions.md");
    expect(text).toMatch(/copy[^\n]*proof[^\n]*verbatim|verbatim[^\n]*proof/i);
    expect(text).toMatch(/never[^\n]*application source/i);
  });

  it("instructions.md runs the single failing spec at most three times", () => {
    expect(read("agent/subagents/test-fixer/instructions.md")).toMatch(/at most three times/i);
  });

  it("30-fix.md routes fix comments to propose_fix and states the agent never merges", () => {
    const text = read("agent/instructions/30-fix.md");
    expect(text).toMatch(/fix <n>/);
    expect(text).toMatch(/propose_fix/);
    expect(text).toMatch(/never merges?/i);
  });

  it("30-fix.md passes the pull request number and reports only the tool's fields", () => {
    const text = read("agent/instructions/30-fix.md");
    expect(text).toMatch(/pull request number/i);
    expect(text).toMatch(/Report only what `propose_fix` returns/);
    expect(text).toMatch(/Add nothing/);
    expect(text).not.toMatch(/verbatim/i);
  });
});
