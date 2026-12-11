import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { isPlaywrightReport, parsePlaywrightJson } from "../agent/lib/report";

function fixture(name: string): unknown {
  return JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8"));
}

function reportWithError(message: string): unknown {
  return {
    suites: [
      {
        file: "a.spec.ts",
        suites: [
          {
            specs: [
              {
                title: "t",
                file: "a.spec.ts",
                tests: [{ results: [{ status: "failed", retry: 0, error: { message } }] }],
              },
            ],
          },
        ],
      },
    ],
  };
}

describe("parsePlaywrightJson", () => {
  it("parses a failed test with spec path, title, error and attachments", () => {
    const failures = parsePlaywrightJson(fixture("report-failed.json"));
    const pays = failures.find((f) => f.title === "pays with a saved card");
    expect(pays).toBeDefined();
    expect(pays?.spec).toBe("checkout.spec.ts");
    expect(pays?.error).toContain("expect(locator).toBeVisible()");
    expect(pays?.retries).toBe(1);
    expect(pays?.passedOnRetry).toBe(false);
    expect(pays?.attachments).toEqual([
      "/work/test-results/pays-1/test-failed-1.png",
      "/work/test-results/pays-1/trace.zip",
      "/work/test-results/pays-1-retry1/test-failed-1.png",
    ]);
  });

  it("marks passedOnRetry when a later result passed", () => {
    const failures = parsePlaywrightJson(fixture("report-retry-pass.json"));
    expect(failures).toHaveLength(1);
    expect(failures[0]).toMatchObject({
      spec: "search.spec.ts",
      title: "finds a saved filter",
      error: "Error: expected 3 rows, received 2",
      retries: 1,
      passedOnRetry: true,
      attachments: ["/work/test-results/search-1/test-failed-1.png"],
    });
  });

  it("skips tests that passed first time", () => {
    const titles = parsePlaywrightJson(fixture("report-failed.json")).map((f) => f.title);
    expect(titles).not.toContain("shows the order total");
    expect(titles).not.toContain("is skipped on mobile");
  });

  it("sorts by spec then title and keeps order stable", () => {
    const failures = parsePlaywrightJson(fixture("report-failed.json"));
    expect(failures.map((f) => `${f.spec}::${f.title}`)).toEqual([
      "account.spec.ts::updates the display name",
      "checkout.spec.ts::pays with a saved card",
    ]);
    expect(parsePlaywrightJson(fixture("report-failed.json"))).toEqual(failures);
  });

  it("returns [] for {}, [], null, a string and a truncated structure", () => {
    expect(parsePlaywrightJson({})).toEqual([]);
    expect(parsePlaywrightJson([])).toEqual([]);
    expect(parsePlaywrightJson(null)).toEqual([]);
    expect(parsePlaywrightJson("{\"suites\":")).toEqual([]);
    expect(parsePlaywrightJson({ suites: [{ suites: [{ specs: [{ tests: null }] }] }] })).toEqual([]);
    expect(parsePlaywrightJson({ suites: [null, 3, { specs: [{ tests: [{ results: "x" }] }] }] })).toEqual([]);
    expect(parsePlaywrightJson(fixture("report-malformed.json"))).toEqual([]);
  });

  it("strips ANSI colour codes", () => {
    const failures = parsePlaywrightJson(fixture("report-failed.json"));
    const timeout = failures.find((f) => f.title === "updates the display name");
    expect(timeout?.error).toBe("Timeout 30000ms exceeded waiting for getByRole('button')");
  });

  it("caps one error message at 4000 characters", () => {
    const failures = parsePlaywrightJson(reportWithError("x".repeat(9000)));
    expect(failures).toHaveLength(1);
    expect(failures[0]?.error).toHaveLength(4000);
  });
});

describe("isPlaywrightReport", () => {
  it("is false for malformed and true for a report with zero failures", () => {
    expect(isPlaywrightReport(fixture("report-malformed.json"))).toBe(false);
    expect(isPlaywrightReport(null)).toBe(false);
    expect(isPlaywrightReport([])).toBe(false);
    expect(isPlaywrightReport("text")).toBe(false);
    expect(isPlaywrightReport({})).toBe(false);
    expect(isPlaywrightReport({ suites: [] })).toBe(true);
    expect(isPlaywrightReport(fixture("report-failed.json"))).toBe(true);
  });
});
