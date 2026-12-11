import { describe, expect, it } from "vitest";
import { ConfigError, getConfig } from "../agent/lib/config";

describe("getConfig", () => {
  it("defaults match the spec", () => {
    const c = getConfig({});
    expect(c.repo).toBeNull();
    expect(c.selectionMinConfidence).toBe(0.7);
    expect(c.ciWorkflowName).toBe("Playwright");
    expect(c.catalogPath).toBe("examples/demo-app/tests/catalog.json");
    expect(c.appRoot).toBe("examples/demo-app");
    expect(c.errorSource).toBeNull();
    expect(c.sweepMinSeverity).toBe("high");
    expect(c.sweepGrowthFactor).toBe(2);
    expect(c.sweepMaxEvents).toBe(500);
    expect(c.triageMaxFailures).toBe(20);
    expect(c.triageFixMinConfidence).toBe(0.7);
    expect(c.fixerMaxSpecRuns).toBe(3);
    expect(c.fixerRepoDir).toBe("/work/repo");
    expect(c.fixerProofSecret).toBeNull();
  });

  it("reads overrides from env", () => {
    const c = getConfig({
      SELECTION_MIN_CONFIDENCE: "0.9",
      CI_WORKFLOW_NAME: "E2E",
      QA_AGENT_CATALOG_PATH: "x/catalog.json",
      QA_AGENT_APP_ROOT: "x",
      SWEEP_MIN_SEVERITY: "low",
      SWEEP_GROWTH_FACTOR: "3",
      SWEEP_MAX_EVENTS: "10",
      TRIAGE_MAX_FAILURES: "5",
      TRIAGE_FIX_MIN_CONFIDENCE: "0.5",
      FIXER_MAX_SPEC_RUNS: "1",
      FIXER_REPO_DIR: "/tmp/r",
      FIXER_PROOF_SECRET: "s3",
    });
    expect(c.selectionMinConfidence).toBe(0.9);
    expect(c.ciWorkflowName).toBe("E2E");
    expect(c.catalogPath).toBe("x/catalog.json");
    expect(c.appRoot).toBe("x");
    expect(c.sweepMinSeverity).toBe("low");
    expect(c.sweepGrowthFactor).toBe(3);
    expect(c.sweepMaxEvents).toBe(10);
    expect(c.triageMaxFailures).toBe(5);
    expect(c.triageFixMinConfidence).toBe(0.5);
    expect(c.fixerMaxSpecRuns).toBe(1);
    expect(c.fixerRepoDir).toBe("/tmp/r");
    expect(c.fixerProofSecret).toBe("s3");
  });

  it("SELECTION_MIN_CONFIDENCE and TRIAGE_FIX_MIN_CONFIDENCE reject abc and 2 with ConfigError", () => {
    for (const name of ["SELECTION_MIN_CONFIDENCE", "TRIAGE_FIX_MIN_CONFIDENCE"]) {
      for (const bad of ["abc", "2"]) {
        expect(() => getConfig({ [name]: bad })).toThrow(ConfigError);
      }
    }
  });

  it("whitespace-only SELECTION_MIN_CONFIDENCE is treated as unset and gives the default", () => {
    for (const blank of [" ", "\n", " \t "]) {
      expect(getConfig({ SELECTION_MIN_CONFIDENCE: blank }).selectionMinConfidence).toBe(0.7);
    }
  });

  it("whitespace-only TRIAGE_FIX_MIN_CONFIDENCE is treated as unset and gives the default", () => {
    for (const blank of [" ", "\n", " \t "]) {
      expect(getConfig({ TRIAGE_FIX_MIN_CONFIDENCE: blank }).triageFixMinConfidence).toBe(0.7);
    }
  });

  it("ERROR_SOURCE unset gives null", () => {
    expect(getConfig({}).errorSource).toBeNull();
  });

  it("ERROR_SOURCE=fixture:/x gives kind fixture", () => {
    expect(getConfig({ ERROR_SOURCE: "fixture:/x" }).errorSource).toEqual({
      kind: "fixture",
      path: "/x",
    });
  });

  it("ERROR_SOURCE=http reads url and optional token", () => {
    expect(
      getConfig({
        ERROR_SOURCE: "http",
        ERROR_SOURCE_URL: "https://e.example/api",
        ERROR_SOURCE_TOKEN: "t",
      }).errorSource,
    ).toEqual({ kind: "http", url: "https://e.example/api", token: "t" });
  });

  it("ERROR_SOURCE=http without ERROR_SOURCE_URL throws ConfigError", () => {
    expect(() => getConfig({ ERROR_SOURCE: "http" })).toThrow(ConfigError);
  });

  it("ERROR_SOURCE with an unknown kind throws ConfigError", () => {
    expect(() => getConfig({ ERROR_SOURCE: "ftp" })).toThrow(ConfigError);
  });

  it("QA_AGENT_REPO=owner/repo splits, malformed throws", () => {
    expect(getConfig({ QA_AGENT_REPO: "acme/widgets" }).repo).toEqual({
      owner: "acme",
      repo: "widgets",
    });
    for (const bad of ["acme", "a/b/c", "/b", "a/"]) {
      expect(() => getConfig({ QA_AGENT_REPO: bad })).toThrow(ConfigError);
    }
  });

  it("rejects an invalid SWEEP_MIN_SEVERITY and non-positive integers", () => {
    expect(() => getConfig({ SWEEP_MIN_SEVERITY: "urgent" })).toThrow(ConfigError);
    expect(() => getConfig({ SWEEP_MAX_EVENTS: "0" })).toThrow(ConfigError);
    expect(() => getConfig({ TRIAGE_MAX_FAILURES: "x" })).toThrow(ConfigError);
  });
});
