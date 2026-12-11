import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = join(__dirname, "..");
const GUARD_SWEEP = join(ROOT, "agent/schedules/guard-sweep.md");
const GUARD_NOTE = join(ROOT, "agent/instructions/40-guard.md");
const ALLOWED_TOOLS = ["guard_sweep", "integrity_check"];
// The five subagent names are final (see p3-global-constraints.md); none may appear in a schedule prompt.
const SUBAGENTS = ["test-selector", "failure-triager", "test-fixer", "prod-watcher", "investigator"];
// Tool names in this app are snake_case (select_tests, guard_sweep, ...), so every snake_case word is tool-like.
const TOOL_LIKE = /\b[a-z][a-z0-9]*(?:_[a-z0-9]+)+\b/g;

const EXPECTED_PROMPT = "Call `guard_sweep` with mode `sweep`, then call `integrity_check`, and nothing else.";

// Parses a markdown schedule: `---` front matter with `key: "value"` lines, then the prompt body.
// Accepts LF and CRLF line endings.
function parseSchedule(src: string): { meta: Record<string, string>; prompt: string } {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/.exec(src);
  if (!match) throw new Error("guard-sweep.md has no front matter");
  const meta: Record<string, string> = {};
  for (const line of match[1].split(/\r?\n/)) {
    const pair = /^(\w+):\s*"?([^"]*?)"?\s*$/.exec(line);
    if (pair) meta[pair[1]] = pair[2];
  }
  return { meta, prompt: match[2].trim() };
}

function loadSchedule() {
  return parseSchedule(readFileSync(GUARD_SWEEP, "utf8"));
}

describe("guard-sweep schedule", () => {
  it("guard-sweep runs hourly", () => {
    const { meta } = loadSchedule();
    expect(meta.cron).toBe("0 * * * *");
  });

  it("its prompt names guard_sweep with mode sweep", () => {
    const { prompt } = loadSchedule();
    expect(prompt).toMatch(/`guard_sweep`/);
    expect(prompt).toMatch(/mode `sweep`/);
  });

  it("its prompt names no other tool than guard_sweep and integrity_check", () => {
    const { prompt } = loadSchedule();
    const toolWords = prompt.match(TOOL_LIKE) ?? [];
    expect(toolWords).toContain("guard_sweep");
    for (const word of toolWords) {
      expect(ALLOWED_TOOLS).toContain(word);
    }
  });

  it("the guard-sweep prompt names guard_sweep before integrity_check", () => {
    const { prompt } = loadSchedule();
    const sweep = prompt.indexOf("`guard_sweep`");
    const integrity = prompt.indexOf("`integrity_check`");
    expect(sweep).toBeGreaterThanOrEqual(0);
    expect(integrity).toBeGreaterThan(sweep);
    expect(prompt).toMatch(/mode `sweep`/);
    expect(prompt).toMatch(/and nothing else\.$/);
  });

  it("its prompt names no subagent", () => {
    const { prompt } = loadSchedule();
    for (const name of SUBAGENTS) {
      expect(prompt).not.toMatch(new RegExp(`\\b${name}\\b`));
    }
  });

  it("parses front matter with CRLF line endings", () => {
    const src = readFileSync(GUARD_SWEEP, "utf8").replace(/\n/g, "\r\n");
    const { meta, prompt } = parseSchedule(src);
    expect(meta.cron).toBe("0 * * * *");
    expect(prompt).toBe(EXPECTED_PROMPT);
  });
});

describe("guard routing note", () => {
  const note = readFileSync(GUARD_NOTE, "utf8");

  it("names guard_sweep and integrity_check as the schedule-only tools", () => {
    expect(note).toMatch(/`guard_sweep` and `integrity_check` are schedule-only/);
  });

  it("does not ban guard_command", () => {
    expect(note).not.toMatch(/guard_command[^\n]*\b(never|must not|do not|don't|cannot)\b/i);
  });
});
