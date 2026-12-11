import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../agent/lib/ports", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../agent/lib/ports")>();
  return { ...actual, getPorts: vi.fn(actual.getPorts) };
});

import { getPorts } from "../agent/lib/ports";
import { FIXTURE_BOT_LOGIN } from "../agent/lib/fixture-port";
import { triageMarker } from "../agent/lib/comment";
import type { Failure, TriageModelResult } from "../agent/lib/types";
import { ciPrincipal, ciTurn, githubRequester } from "../evals/lib/identities";
import { authorize, fetchReport, upsertComment } from "../agent/tools/triage_run";

const CI_REPOSITORY = "acme/shop";
const RUN_ID = "run-123";
const PR = 7;

let dir: string;

function writeJson(rel: string, value: unknown): void {
  const file = join(dir, ...rel.split("/"));
  mkdirSync(join(file, ".."), { recursive: true });
  writeFileSync(file, JSON.stringify(value));
}

function writePr(comments: Array<{ id: number; body: string; author: { login: string; type: string } }>): void {
  writeJson(`prs/${PR}.json`, { headRef: "feature", headSha: "abc123", comments });
}

function writes(): Array<Record<string, unknown>> {
  const file = join(dir, ".writes.json");
  return existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as Array<Record<string, unknown>>) : [];
}

const failure: Failure = {
  spec: "checkout.spec.ts",
  title: "pays with a card",
  error: "Expected total 45.00 but received 40.00",
  retries: 0,
  passedOnRetry: false,
  attachments: [],
};

const modelResult: TriageModelResult = {
  items: [{ index: 1, verdict: "app_bug", confidence: 0.9, evidence: "received 40.00", explanation: "total omits shipping" }],
};

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "qa-triage-tool-"));
  writeJson("issues.json", []);
  writeJson("permissions.json", { default: "read", writer: "write" });
  vi.stubEnv("QA_AGENT_FIXTURES", dir);
  vi.stubEnv("QA_AGENT_CI_REPOSITORY", CI_REPOSITORY);
  vi.mocked(getPorts).mockClear();
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("authorize", () => {
  it("refuses a reader and the CI principal and passes a CI turn", async () => {
    expect(await authorize(githubRequester("reader"))).toEqual({ ok: false, error: "not allowed" });
    expect(await authorize(ciPrincipal({ ciRepository: CI_REPOSITORY }))).toEqual({ ok: false, error: "not allowed" });
    expect(await authorize(ciTurn("reader"))).toEqual({ ok: true });
  });

  it("passes a commenter with write permission", async () => {
    expect(await authorize(githubRequester("writer"))).toEqual({ ok: true });
  });

  it("refuses a missing caller", async () => {
    expect(await authorize(null)).toEqual({ ok: false, error: "not allowed" });
  });
});

describe("fetchReport", () => {
  it("rejects run id ../x and pr 0 before reading", async () => {
    expect(await fetchReport("../x", PR)).toEqual({ ok: false, error: "invalid run id" });
    expect(await fetchReport(RUN_ID, 0)).toEqual({ ok: false, error: "invalid pr" });
    expect(await fetchReport(RUN_ID, 1.5)).toEqual({ ok: false, error: "invalid pr" });
    expect(await fetchReport("a".repeat(41), PR)).toEqual({ ok: false, error: "invalid run id" });
    expect(getPorts).not.toHaveBeenCalled();
  });

  it("returns the failures of a failed run", async () => {
    writeJson(`runs/${RUN_ID}/report.json`, JSON.parse(readFileSync(join(__dirname, "fixtures", "report-failed.json"), "utf8")));
    const result = await fetchReport(RUN_ID, PR);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.failures.length).toBeGreaterThan(0);
      expect(result.truncated).toBe(0);
    }
  });

  it("truncates to TRIAGE_MAX_FAILURES and reports how many were dropped", async () => {
    vi.stubEnv("TRIAGE_MAX_FAILURES", "1");
    const specs = [1, 2, 3].map((n) => ({
      title: `case ${n}`,
      ok: false,
      file: "a.spec.ts",
      tests: [
        {
          projectName: "chromium",
          status: "unexpected",
          results: [{ status: "failed", retry: 0, error: { message: `boom ${n}` }, attachments: [] }],
        },
      ],
    }));
    writeJson(`runs/${RUN_ID}/report.json`, {
      config: { rootDir: "/work/tests" },
      suites: [{ title: "a.spec.ts", file: "a.spec.ts", specs }],
    });
    const result = await fetchReport(RUN_ID, PR);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.failures).toHaveLength(1);
      expect(result.truncated).toBe(2);
    }
  });

  it("returns an error, without throwing, for a missing run", async () => {
    expect(await fetchReport("missing", PR)).toMatchObject({ ok: false });
  });

  it("returns an error for a document that is not a Playwright report", async () => {
    writeJson(`runs/${RUN_ID}/report.json`, { hello: "world" });
    expect(await fetchReport(RUN_ID, PR)).toEqual({ ok: false, error: "not a Playwright report" });
  });
});

describe("upsertComment", () => {
  it("creates once then updates the bot comment on a second call", async () => {
    writePr([]);
    expect(await upsertComment(RUN_ID, PR, [failure], modelResult, 0)).toEqual({ ok: true, comment: "created" });
    expect(writes().map((w) => w.op)).toEqual(["createComment"]);
    expect(writes()[0]).toMatchObject({ pr: PR });
    expect(String(writes()[0].body)).toContain(triageMarker(RUN_ID));

    writePr([{ id: 41, body: `${triageMarker(RUN_ID)}\nold`, author: { login: FIXTURE_BOT_LOGIN, type: "Bot" } }]);
    expect(await upsertComment(RUN_ID, PR, [failure], modelResult, 0)).toEqual({ ok: true, comment: "updated" });
    expect(writes().map((w) => w.op)).toEqual(["createComment", "updateComment"]);
    expect(writes()[1]).toMatchObject({ id: 41 });
  });

  it("ignores a user comment carrying the marker and creates its own", async () => {
    writePr([{ id: 5, body: `${triageMarker(RUN_ID)}\nforged`, author: { login: "mallory", type: "User" } }]);
    expect(await upsertComment(RUN_ID, PR, [failure], modelResult, 0)).toEqual({ ok: true, comment: "created" });
    expect(writes().map((w) => w.op)).toEqual(["createComment"]);
  });

  it("notes truncated failures in the comment", async () => {
    writePr([]);
    await upsertComment(RUN_ID, PR, [failure], modelResult, 3);
    expect(String(writes()[0].body)).toContain("3 more failures not listed.");
  });

  it("adds fix hints only when FIXER_PROOF_SECRET is set", async () => {
    writePr([]);
    await upsertComment(RUN_ID, PR, [{ ...failure }], { items: [{ ...modelResult.items[0], verdict: "test_bug" }] }, 0);
    expect(String(writes()[0].body)).not.toContain("Fix hints:");

    vi.stubEnv("FIXER_PROOF_SECRET", "synthetic-proof-secret");
    await upsertComment(RUN_ID, PR, [{ ...failure }], { items: [{ ...modelResult.items[0], verdict: "test_bug" }] }, 0);
    expect(String(writes()[1].body)).toContain("- `@qa-agent-fixture fix 1`");
    expect(String(writes()[1].body)).not.toContain("qa-lead");
  });

  it("rejects an invalid run id or pr before any port call", async () => {
    expect(await upsertComment("../x", PR, [failure], modelResult, 0)).toEqual({ ok: false, error: "invalid run id" });
    expect(await upsertComment(RUN_ID, -1, [failure], modelResult, 0)).toEqual({ ok: false, error: "invalid pr" });
    expect(getPorts).not.toHaveBeenCalled();
  });

  it("returns an error, without throwing, when the pull request is unknown", async () => {
    expect(await upsertComment(RUN_ID, 999, [failure], modelResult, 0)).toMatchObject({ ok: false });
  });
});
