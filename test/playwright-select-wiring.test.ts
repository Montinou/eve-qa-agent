import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// No YAML parser is installed, so the workflow is checked as text: each assertion targets one literal line or step.
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const workflow = readFileSync(resolve(root, ".github/workflows/playwright.yml"), "utf8");

// A job's block: from its two-space header up to the next job header or top-level key.
function job(name: string): string {
  const lines = workflow.split("\n");
  const start = lines.indexOf(`  ${name}:`);
  expect(start, `job ${name}`).toBeGreaterThan(-1);
  const end = lines.findIndex((line, i) => i > start && /^(\S|  \S)/.test(line));
  return lines.slice(start, end === -1 ? undefined : end).join("\n");
}

describe("playwright select wiring", () => {
  it("the select job runs only on pull_request", () => {
    expect(job("select")).toMatch(/if: \$\{\{ github\.event_name == 'pull_request' \}\}/);
  });

  it("the select job grants id-token write and the other jobs do not", () => {
    expect(job("select")).toMatch(/permissions:\s+contents: read\s+id-token: write/);
    expect(job("test")).not.toMatch(/id-token/);
    expect(job("merge")).not.toMatch(/id-token/);
    expect(workflow.match(/id-token: write/g)).toHaveLength(1);
  });

  it("select checks out with fetch-depth 0", () => {
    expect(job("select")).toMatch(/uses: actions\/checkout@[0-9a-f]{40}\s+# v\d+\.\d+\.\d+\s+with:\s+fetch-depth: 0/);
  });

  it("select runs the action on the PR shas for the demo app and exposes mode and specs", () => {
    const select = job("select");
    expect(select).toMatch(/uses: \.\/action\/select-tests/);
    expect(select).toContain("base: ${{ github.event.pull_request.base.sha }}");
    expect(select).toContain("head: ${{ github.event.pull_request.head.sha }}");
    expect(select).toContain("app-root: examples/demo-app");
    expect(select).toContain("catalog: examples/demo-app/tests/catalog.json");
    expect(select).toContain("mode: ${{ steps.select.outputs.mode }}");
    expect(select).toContain("specs: ${{ steps.select.outputs.specs }}");
  });

  it("select passes QA_AGENT_URL and QA_AGENT_CI_AUDIENCE from vars", () => {
    const select = job("select");
    expect(select).toContain("QA_AGENT_URL: ${{ vars.QA_AGENT_URL }}");
    expect(select).toContain("QA_AGENT_CI_AUDIENCE: ${{ vars.QA_AGENT_CI_AUDIENCE }}");
  });

  it("the shard job needs select and is skipped when mode is none", () => {
    const test = job("test");
    expect(test).toMatch(/needs: select/);
    expect(test).toContain("needs.select.outputs.mode != 'none'");
  });

  it("the shard job's if is !cancelled() && (needs.select.result == 'skipped' || needs.select.outputs.mode != 'none'), so a push with select skipped still runs it", () => {
    expect(job("test")).toContain(
      "if: ${{ !cancelled() && (needs.select.result == 'skipped' || needs.select.outputs.mode != 'none') }}",
    );
  });

  it("the subset step runs with working-directory examples/demo-app", () => {
    expect(job("test")).toMatch(
      /- name: Run shard\s+env:[\s\S]*?working-directory: examples\/demo-app\s+run: npx playwright test --shard=\$\{\{ matrix\.shard \}\}\/2 \$SPECS/,
    );
  });

  it("a subset run passes specs through env, never inline in run", () => {
    const test = job("test");
    expect(test).toContain(
      "SPECS: ${{ needs.select.outputs.mode == 'subset' && needs.select.outputs.specs || inputs.specs }}",
    );
    for (const line of test.split("\n").filter((l) => /^\s+run:/.test(l))) {
      expect(line, "no expression inside run").not.toContain("${{ needs.");
      expect(line, "no spec expression inside run").not.toMatch(/\$\{\{[^}]*specs/);
    }
  });

  it("mode all and push events run the whole suite", () => {
    // Only mode subset swaps in the selected specs; every other case falls back to the (empty by default) dispatch input.
    const test = job("test");
    expect(test).toContain("needs.select.outputs.mode == 'subset' &&");
    expect(test).toContain("|| inputs.specs }}");
    expect(job("select")).toMatch(/if: \$\{\{ github\.event_name == 'pull_request' \}\}/);
  });

  it("the merge job does not run when the shard job was skipped", () => {
    const merge = job("merge");
    expect(merge).toMatch(/needs: test/);
    expect(merge).toContain("if: ${{ !cancelled() && needs.test.result != 'skipped' }}");
  });

  it("the workflow is still named Playwright and still uploads playwright-report-json", () => {
    expect(workflow).toMatch(/^name: Playwright$/m);
    expect(job("merge")).toMatch(/name: playwright-report-json/);
  });

  it("the workflow references no secrets context and no removed credential variable", () => {
    expect(workflow).not.toMatch(/\bsecrets\b/);
    expect(workflow).not.toMatch(/QA_AGENT_TOKEN|QA_AGENT_CI_CONNECTOR|GITHUB_TOKEN|VERCEL_TOKEN/);
    expect(workflow).not.toContain("—");
  });
});
