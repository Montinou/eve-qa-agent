import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = join(__dirname, "..");
const SPEC_TOOLS = [
  "select_tests",
  "triage_run",
  "propose_fix",
  "guard_sweep",
  "integrity_check",
  "guard_command",
];
const SPEC_SUBAGENTS = ["test-selector", "failure-triager", "test-fixer", "prod-watcher", "investigator"];

function names(dir: string, keep: (entry: string, full: string) => boolean): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((entry) => keep(entry, join(dir, entry)))
    .map((entry) => entry.replace(/\.ts$/, ""));
}

describe("agent config", () => {
  it("agent/agent.ts sets defaultTools: false", () => {
    const src = readFileSync(join(ROOT, "agent/agent.ts"), "utf8");
    expect(src).toMatch(/defaultTools:\s*false/);
  });

  it("every file under agent/tools/ (when the folder exists) is one of the six spec tool names", () => {
    const found = names(join(ROOT, "agent/tools"), (_, full) => statSync(full).isFile());
    for (const name of found) {
      expect(SPEC_TOOLS).toContain(name);
    }
  });

  it("every folder under agent/subagents/ (when it exists) is one of the five spec subagent names", () => {
    const found = names(join(ROOT, "agent/subagents"), (_, full) => statSync(full).isDirectory());
    for (const name of found) {
      expect(SPEC_SUBAGENTS).toContain(name);
    }
  });

  it("no tool name equals a subagent name", () => {
    for (const tool of SPEC_TOOLS) {
      expect(SPEC_SUBAGENTS).not.toContain(tool);
    }
  });
});
