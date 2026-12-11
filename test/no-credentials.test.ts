import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const SCANNED_DIRS = ["agent", "scripts", "action", ".github"];
const SCANNED_EXTENSIONS = [".ts", ".mjs", ".yml"];
const CREDENTIAL_NAMES = [
  "GITHUB_APP_PRIVATE_KEY",
  "GITHUB_WEBHOOK_SECRET",
  "GITHUB_APP_ID",
  "GITHUB_TOKEN",
  "QA_AGENT_TOKEN",
  "FIXER_GIT_TOKEN",
  "ERROR_SOURCE_TOKEN",
  "VERCEL_TOKEN",
];

/** Every scanned file under the given directories, found at run time. Missing directories contribute nothing. */
function scannedFiles(): string[] {
  const files: string[] = [];
  const walk = (dir: string): void => {
    if (!existsSync(dir)) return;
    for (const entry of readdirSync(dir)) {
      const full = join(dir, entry);
      if (statSync(full).isDirectory()) {
        walk(full);
      } else if (SCANNED_EXTENSIONS.some((ext) => entry.endsWith(ext))) {
        files.push(full);
      }
    }
  };
  for (const dir of SCANNED_DIRS) walk(join(ROOT, dir));
  return files;
}

describe("no credentials in code", () => {
  it("no file reads GITHUB_APP_PRIVATE_KEY, GITHUB_WEBHOOK_SECRET, GITHUB_APP_ID, GITHUB_TOKEN, QA_AGENT_TOKEN, FIXER_GIT_TOKEN, ERROR_SOURCE_TOKEN or VERCEL_TOKEN", () => {
    const pattern = new RegExp(`\\b(${CREDENTIAL_NAMES.join("|")})\\b`);
    const offenders = scannedFiles().filter((file) => pattern.test(readFileSync(file, "utf8")));
    expect(offenders).toEqual([]);
  });

  it("no file under agent/channels passes privateKey or webhookSecret", () => {
    const channels = scannedFiles().filter((file) => file.startsWith(join(ROOT, "agent", "channels") + "/"));
    const offenders = channels.filter((file) => /\b(privateKey|webhookSecret)\b/.test(readFileSync(file, "utf8")));
    expect(offenders).toEqual([]);
  });
});
