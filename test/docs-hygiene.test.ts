import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const EM_DASH = String.fromCharCode(0x2014);
const DEMO_EMAIL = "demo@example.test";

/** Read a repo file, or null when it does not exist (other lanes write docs/0*.md and AGENTS.md concurrently). */
function readIfPresent(path: string): string | null {
  const full = join(ROOT, path);
  return existsSync(full) ? readFileSync(full, "utf8") : null;
}

/** README.md, AGENTS.md and every docs/0*.md that exists. */
function docFiles(): string[] {
  const docs = existsSync(join(ROOT, "docs"))
    ? readdirSync(join(ROOT, "docs"))
        .filter((name) => /^0.*\.md$/.test(name))
        .map((name) => `docs/${name}`)
    : [];
  return ["README.md", "AGENTS.md", ...docs].filter((path) => existsSync(join(ROOT, path)));
}

/** Tracked files that are text and worth scanning (the lockfile is generated registry data). */
function trackedTextFiles(): string[] {
  const listed = execFileSync("git", ["ls-files", "-z"], { cwd: ROOT, encoding: "utf8" });
  return listed
    .split("\0")
    .filter((path) => path !== "" && path !== "package-lock.json" && existsSync(join(ROOT, path)))
    .filter((path) => !readFileSync(join(ROOT, path)).includes(0));
}

// Synthetic addresses that tests need, per file. Everything else is a leak.
const EMAIL_EXCEPTIONS: Record<string, string[]> = {
  // This file lists the two addresses below, so it is scanned once it is tracked.
  "test/docs-hygiene.test.ts": ["t@example.test", "ana@example.com"],
  "test/select-tests-script.test.ts": ["t@example.test"],
  "test/slack-channel.test.ts": ["ana@example.com"],
};

// Deliberately fake provider tokens that the redaction and secret-scanner tests feed to the code under test,
// per file and per value. Every other file, test files included, is still scanned. Each value is written as
// [prefix, rest] and joined at run time so that this file does not contain a token-looking string itself.
const TOKEN_EXCEPTIONS: Record<string, Array<[string, string]>> = {
  ".gitleaks.toml": [["xoxb-", "123456789012-abcdefghijklmnop"]],
  "test/connect-token.test.ts": [
    ["Bearer ", "abcdefghijklmnopqrstuvwxyz"],
    ["ghp_", "abcdefghijklmnopqrstuvwxyz0123456789"],
    ["github_pat_", "11ABCDEFG0123456789_abcdefghijklmnop"],
    ["sk-", "abcdefghijklmnopqrstuvwx"],
    ["xoxb-", "1234567890-abcdefghij"],
  ],
  "test/error-source.test.ts": [["ghp_", "abcdefghijklmnopqrstuvwxyz0123456789"]],
  "test/fixer-network.test.ts": [["ghs_", "0123456789abcdefghijklmnopqrstuvwxyz"]],
  "test/fixer-wrappers.test.ts": [["ghs_", "0123456789abcdefghijklmnopqrstuvwxyz"]],
  "test/notify-port.test.ts": [["xoxb-", "123456789012-abcdefghijklmnop"]],
  "test/probe-port.test.ts": [["ghp_", "abcdefghijklmnopqrstuvwxyz0123456789"]],
  "test/propose-fix-tool.test.ts": [["ghp_", "abcdefghijklmnopqrstuvwxyz0123456789"]],
  "test/result.test.ts": [["Bearer ", "Z9y8X7w6V5u4T3s2R1q0P"]],
  "test/secrets.test.ts": [
    ["Bearer ", "Z9y8X7w6V5u4T3s2R1q0P"],
    ["eyJhbGciOiJIUzI1NiJ9", ".eyJzdWIiOiJ0ZXN0In0"],
    ["sk-", "Q7w8E9r0T1y2U3i4O5p6"],
  ],
};

const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g;
const TOKEN_LIKE =
  /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk-[A-Za-z0-9]{20,}|xox[baprs]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16})\b|-----BEGIN [A-Z ]*PRIVATE KEY-----|eyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}|Bearer [A-Za-z0-9._-]{20,}/g;

/** Token-looking strings in a file's text that are not on that file's exception list. */
function unlistedTokens(path: string, text: string): string[] {
  const allowed = new Set((TOKEN_EXCEPTIONS[path] ?? []).map(([prefix, rest]) => prefix + rest));
  return (text.match(TOKEN_LIKE) ?? []).filter((token) => !allowed.has(token));
}

describe("docs hygiene", () => {
  it("README.md, AGENTS.md and docs/0*.md contain no em dash", () => {
    const offenders = docFiles().filter((path) => readFileSync(join(ROOT, path), "utf8").includes(EM_DASH));
    expect(offenders).toEqual([]);
  });

  it("README.md exists and is the project README", () => {
    const readme = readIfPresent("README.md");
    expect(readme).not.toBeNull();
    expect(readme).toMatch(/^# eve-qa-agent/m);
  });

  it("no tracked text file contains an email address other than the demo's demo@example.test or a token-looking string", () => {
    const emailOffenders: string[] = [];
    const tokenOffenders: string[] = [];
    for (const path of trackedTextFiles()) {
      const text = readFileSync(join(ROOT, path), "utf8");
      const allowed = new Set([DEMO_EMAIL, ...(EMAIL_EXCEPTIONS[path] ?? [])]);
      for (const email of text.match(EMAIL) ?? []) {
        if (!allowed.has(email)) emailOffenders.push(`${path}: ${email}`);
      }
      for (const token of unlistedTokens(path, text)) tokenOffenders.push(`${path}: ${token.slice(0, 8)}...`);
    }
    expect(emailOffenders).toEqual([]);
    expect(tokenOffenders).toEqual([]);
  });

  it("a token-looking string is flagged in a test file that is not on the exception list, and in a listed file when the value differs", () => {
    const fake = "ghp_" + "a".repeat(30);
    expect(unlistedTokens("test/not-listed.test.ts", `const t = "${fake}";`)).toEqual([fake]);
    expect(unlistedTokens("test/error-source.test.ts", `const t = "${fake}";`)).toEqual([fake]);
    const [prefix, rest] = TOKEN_EXCEPTIONS["test/error-source.test.ts"][0];
    expect(unlistedTokens("test/error-source.test.ts", `const t = "${prefix + rest}";`)).toEqual([]);
    expect(unlistedTokens("test/not-listed.test.ts", `const t = "${prefix + rest}";`)).toEqual([prefix + rest]);
  });

  it("no tracked file outside the plan writes the agent name as a bare mention (a real GitHub user owns that name)", () => {
    const mention = "@" + "qa-lead";
    const offenders = trackedTextFiles()
      .filter((path) => !path.startsWith("docs/plans/") && !path.startsWith(".methodology/"))
      .filter((path) => readFileSync(join(ROOT, path), "utf8").includes(mention));
    expect(offenders).toEqual([]);
  });

  it("LICENSE starts with MIT License", () => {
    const license = readIfPresent("LICENSE");
    expect(license).not.toBeNull();
    expect(license!.startsWith("MIT License")).toBe(true);
  });

  it("README.md has a fenced architecture diagram, a 60-second demo heading and an Evals table row for every evals/*.eval.ts file", () => {
    const readme = readIfPresent("README.md");
    expect(readme).not.toBeNull();
    const text = readme as string;

    const fences = [...text.matchAll(/^```[^\n]*\n([\s\S]*?)^```/gm)].map((m) => m[1]);
    expect(fences.some((body) => body.includes("qa-lead") && body.includes("test-selector") && body.includes("guard_sweep"))).toBe(true);

    expect(text).toMatch(/^#{1,6} .*60-second demo/m);

    const evalFiles = readdirSync(join(ROOT, "evals")).filter((name) => name.endsWith(".eval.ts"));
    expect(evalFiles.length).toBeGreaterThan(0);
    const rows = text.split("\n").filter((line) => line.trimStart().startsWith("|"));
    for (const file of evalFiles) {
      expect(rows.some((row) => row.includes(`evals/${file}`)), `Evals table row for evals/${file}`).toBe(true);
    }
  });

  it("every npm run <script> named in README.md and docs/0*.md exists in package.json", () => {
    const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as { scripts: Record<string, string> };
    const missing: string[] = [];
    for (const path of docFiles().filter((p) => p !== "AGENTS.md")) {
      const text = readFileSync(join(ROOT, path), "utf8");
      for (const m of text.matchAll(/\bnpm run ([A-Za-z0-9:_-]+)/g)) {
        if (!(m[1] in pkg.scripts)) missing.push(`${path}: npm run ${m[1]}`);
      }
    }
    expect(missing).toEqual([]);
  });
});
