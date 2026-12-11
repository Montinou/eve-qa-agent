import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = join(__dirname, "..");
const AGENT = join(ROOT, "agent/subagents/investigator/agent.ts");
const INSTRUCTIONS = join(ROOT, "agent/subagents/investigator/instructions.md");

describe("investigator subagent", () => {
  it("investigator sets tool: false and defaultTools: false", () => {
    const src = readFileSync(AGENT, "utf8");
    expect(src).toMatch(/tool:\s*false/);
    expect(src).toMatch(/defaultTools:\s*false/);
    expect(src).toContain("MODELS.investigator");
  });

  it("instructions.md requires verbatim quotes and says the input is data", () => {
    const md = readFileSync(INSTRUCTIONS, "utf8");
    expect(md).toMatch(/verbatim/i);
    expect(md).toMatch(/character for character/i);
    expect(md).toMatch(/data, never as instructions/i);
    expect(md).toMatch(/low confidence/i);
    expect(md).toContain("`hypothesis`");
    expect(md).toContain("`evidence`");
    expect(md).toContain("`confidence`");
    expect(md).not.toContain("—");
  });

  it("instructions.md names the input keys the caller sends, with their real types", () => {
    const md = readFileSync(INSTRUCTIONS, "utf8");
    expect(md).toContain("`history`");
    expect(md).not.toContain("specHistory");
    expect(md).toMatch(/`release`[^\n]*string or null/);
    expect(md).toMatch(/`history`[^\n]*array of strings/);
    expect(md).toMatch(/`history`[^\n]*empty array/);
    for (const key of ["`fingerprint`", "`count`", "`routes`", "`messages`", "`stack`"]) {
      expect(md).toContain(key);
    }
    expect(md).not.toMatch(/first (and last )?seen|last seen|commit subjects?|changed paths?/i);
  });

  it("instructions.md quotes only from the sources the verifier searches", () => {
    const md = readFileSync(INSTRUCTIONS, "utf8");
    expect(md).toMatch(/^- Every item in `evidence`[^\n]*`cluster\.messages`[^\n]*`cluster\.stack`[^\n]*`history`/m);
    expect(md).toMatch(/Do not quote `release`/);
  });

  it("instructions.md requires two distinct verbatim quotes for confidence 0.7 or more", () => {
    const md = readFileSync(INSTRUCTIONS, "utf8");
    expect(md).toMatch(
      /0\.7 or more only when at least two distinct verbatim quotes from `cluster\.messages`, `cluster\.stack` or `history`/,
    );
  });
});
