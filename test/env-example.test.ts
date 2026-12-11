import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

// process.env reads that are not configuration of the agent or the guard. Keep this short.
const ALLOWLIST: Record<string, string> = {
  NODE_ENV: "set by the runtime and the test runner, not by the operator",
  CI: "set by GitHub Actions; switches the demo's Playwright config to its CI mode",
  GITHUB_OUTPUT: "set by GitHub Actions; the select-tests script appends its outputs there",
  PORT: "demo app listen port, not agent configuration",
  DEMO_FAULT: "demo app fault switch, not agent configuration",
  QA_AGENT_FIXTURES: "offline fixture port for evals and the README demo, never a deployment setting",
};

const REMOVED = [
  "QA_AGENT_TOKEN",
  "QA_AGENT_CI_CONNECTOR",
  "FIXER_GIT_TOKEN",
  "VERCEL_TOKEN",
  "GITHUB_APP_ID",
  "GITHUB_APP_PRIVATE_KEY",
  "GITHUB_WEBHOOK_SECRET",
  "GITHUB_TOKEN",
  "ERROR_SOURCE_TOKEN",
];

function envExample(): string {
  const path = join(ROOT, ".env.example");
  expect(existsSync(path), ".env.example exists").toBe(true);
  return readFileSync(path, "utf8");
}

/** Names assigned on a line of their own (comments do not count). */
function declared(): Map<string, string> {
  const out = new Map<string, string>();
  for (const line of envExample().split("\n")) {
    const m = /^([A-Z][A-Z0-9_]*)=(.*)$/.exec(line);
    if (m) out.set(m[1], m[2]);
  }
  return out;
}

function sourceFiles(dir: string): string[] {
  const full = join(ROOT, dir);
  if (!existsSync(full)) return [];
  const out: string[] = [];
  for (const entry of readdirSync(full)) {
    const child = join(dir, entry);
    if (entry === "node_modules") continue;
    if (statSync(join(ROOT, child)).isDirectory()) out.push(...sourceFiles(child));
    else if (/\.(ts|mjs)$/.test(entry)) out.push(child);
  }
  return out;
}

describe(".env.example", () => {
  it("every env name read through config.ts and models.ts helpers appears in .env.example", () => {
    const config = readFileSync(join(ROOT, "agent/lib/config.ts"), "utf8");
    const models = readFileSync(join(ROOT, "agent/lib/models.ts"), "utf8");
    const names = new Set<string>();
    for (const m of config.matchAll(/\bread\w*\(env, "([A-Z][A-Z0-9_]*)"/g)) names.add(m[1]);
    for (const m of models.matchAll(/"([A-Z][A-Z0-9_]{2,})"/g)) names.add(m[1]);
    expect(names.size).toBeGreaterThan(30);
    expect(names.has("QA_AGENT_URL")).toBe(true);
    expect(names.has("MODEL_LEAD")).toBe(true);
    const have = declared();
    expect([...names].filter((name) => !have.has(name))).toEqual([]);
  });

  it("every env.X or process.env.X read in any .ts or .mjs file under agent/, scripts/ and examples/demo-app/src appears in .env.example, except the allowlist", () => {
    const names = new Set<string>();
    for (const file of ["agent", "scripts", "examples/demo-app/src"].flatMap(sourceFiles)) {
      const text = readFileSync(join(ROOT, file), "utf8");
      // `\benv` also matches the tail of `process.env`, and covers an env object passed as a parameter (main(argv, env)).
      for (const m of text.matchAll(/\benv\.([A-Z][A-Z0-9_]*)/g)) names.add(m[1]);
      for (const m of text.matchAll(/\benv\["([A-Z][A-Z0-9_]*)"\]/g)) names.add(m[1]);
    }
    const have = declared();
    expect([...names].filter((name) => !(name in ALLOWLIST) && !have.has(name))).toEqual([]);
  });

  it("the allowlist has at most eight entries", () => {
    expect(Object.keys(ALLOWLIST).length).toBeLessThanOrEqual(8);
  });

  it("no removed variable appears", () => {
    const text = envExample();
    const found = REMOVED.filter((name) => new RegExp(`\\b${name}\\b`).test(text));
    expect(found).toEqual([]);
  });

  it("FIXER_PROOF_SECRET has an empty value", () => {
    expect(declared().get("FIXER_PROOF_SECRET")).toBe("");
  });
});
