import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// No YAML parser is installed, so the workflow is checked as text: each assertion targets one literal line or step.
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const workflow = readFileSync(resolve(root, ".github/workflows/playwright.yml"), "utf8");

// A top-level key's block: from its line up to the next line that starts at column 0.
function topLevel(key: string): string {
  const lines = workflow.split("\n");
  const start = lines.indexOf(`${key}:`);
  expect(start, `top-level key ${key}`).toBeGreaterThan(-1);
  const end = lines.findIndex((line, i) => i > start && /^\S/.test(line));
  return lines.slice(start, end === -1 ? undefined : end).join("\n");
}

// A job's block: from its two-space header up to the next job header or top-level key.
function job(name: string): string {
  const lines = workflow.split("\n");
  const start = lines.indexOf(`  ${name}:`);
  expect(start, `job ${name}`).toBeGreaterThan(-1);
  const end = lines.findIndex((line, i) => i > start && /^(\S|  \S)/.test(line));
  return lines.slice(start, end === -1 ? undefined : end).join("\n");
}

describe("playwright workflow", () => {
  it("is named Playwright", () => {
    expect(workflow).toMatch(/^name: Playwright$/m);
  });

  it("runs on pull_request and on push to main, with an optional specs input", () => {
    const on = topLevel("on");
    expect(on).toMatch(/pull_request:/);
    expect(on).toMatch(/push:\s+branches: \[main\]/);
    expect(on).toMatch(/workflow_dispatch:[\s\S]*specs:/);
    expect(job("test")).toMatch(/SPECS: \$\{\{ .*\|\| inputs\.specs \}\}/);
  });

  it("permissions are read-only, except id-token write on the select job", () => {
    expect(topLevel("permissions").trim()).toBe("permissions:\n  contents: read");
    expect(job("test")).not.toMatch(/permissions:/);
    expect(job("merge")).not.toMatch(/permissions:/);
    const writes = workflow.match(/^.*: write\b.*$/gm) ?? [];
    expect(writes.map((line) => line.trim())).toEqual(["id-token: write"]);
    expect(job("select")).toContain("id-token: write");
  });

  it("no secrets context", () => {
    expect(workflow).not.toMatch(/\bsecrets\b/);
  });

  it("matrix shards are 1 and 2 of 2", () => {
    const test = job("test");
    expect(test).toMatch(/shard: \[1, 2\]/);
    expect(test).toContain("--shard=${{ matrix.shard }}/2");
  });

  it("runs the shard in the demo app and uploads its blob report from there", () => {
    const test = job("test");
    expect(test).toMatch(/working-directory: examples\/demo-app\s+run: npx playwright test --shard=\$\{\{ matrix\.shard \}\}\/2/);
    expect(test).toMatch(
      /uses: actions\/upload-artifact@[0-9a-f]{40}\s+# v\d+\.\d+\.\d+\s+with:\s+name: blob-report-\$\{\{ matrix\.shard \}\}\s+path: examples\/demo-app\/blob-report/,
    );
  });

  it("installs chromium with deps", () => {
    expect(job("test")).toContain("npx playwright install --with-deps chromium");
  });

  it("merge job runs after the shards even when one fails, and never when they were skipped", () => {
    const merge = job("merge");
    expect(merge).toMatch(/needs: test/);
    expect(merge).toMatch(/if: \$\{\{ !cancelled\(\) && needs\.test\.result != 'skipped' \}\}/);
    expect(merge).toMatch(/uses: actions\/download-artifact@[0-9a-f]{40}\s+# v\d+\.\d+\.\d+\s+with:\s+pattern: blob-report-\*\s+path: examples\/demo-app\/all-blob-reports\s+merge-multiple: true/);
  });

  it("merges the blob reports into a JSON report named report.json", () => {
    const merge = job("merge");
    expect(merge).toMatch(/PLAYWRIGHT_JSON_OUTPUT_NAME: report\.json/);
    expect(merge).toMatch(/working-directory: examples\/demo-app\s+run: npx playwright merge-reports --reporter=json \.\/all-blob-reports/);
  });

  it("uploads an artifact named playwright-report-json", () => {
    expect(job("merge")).toMatch(
      /uses: actions\/upload-artifact@[0-9a-f]{40}\s+# v\d+\.\d+\.\d+\s+with:\s+name: playwright-report-json\s+path: examples\/demo-app\/report\.json\s+if-no-files-found: error/,
    );
  });
});
