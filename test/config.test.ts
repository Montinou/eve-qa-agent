import { describe, expect, it } from "vitest";
import { ConfigError, getConfig } from "../agent/lib/config";

describe("getConfig", () => {
  it("defaults match the spec", () => {
    const c = getConfig({});
    expect(c.repo).toBeNull();
    expect(c.defaultBranch).toBe("main");
    expect(c.selectionMinConfidence).toBe(0.7);
    expect(c.catalogPath).toBe("examples/demo-app/tests/catalog.json");
    expect(c.appRoot).toBe("examples/demo-app");
    expect(c.githubConnector).toBe("github/qa-agent");
    expect(c.slackConnector).toBe("slack/qa-agent");
    expect(c.ciAudience).toBeNull();
    expect(c.ciRepository).toBeNull();
    expect(c.ciWorkflow).toBe("Playwright");
    expect(c.errorSource).toBeNull();
    expect(c.integrityConnector).toBe("integrity/qa-agent");
    expect(c.integrityBaseUrl).toBeNull();
    expect(c.guardUserRoutes).toEqual(["/api/**"]);
    expect(c.guardMinSeverity).toBe("high");
    expect(c.guardCriticalCount).toBe(20);
    expect(c.guardGrowthFactor).toBe(2);
    expect(c.guardCooldownMinutes).toBe(60);
    expect(c.guardChronicWindowHours).toBe(24);
    expect(c.guardChronicRatio).toBe(0.5);
    expect(c.guardChronicErrorRate).toBe(0.05);
    expect(c.guardChronicMinSweeps).toBe(6);
    expect(c.guardStateMaxChars).toBe(60000);
    expect(c.guardMaxMuteHours).toBe(168);
    expect(c.guardMaxInvestigations).toBe(2);
    expect(c.guardSlackChannel).toBeNull();
    expect(c.guardSlackAdmins).toEqual([]);
    expect(c.guardSlackTeamId).toBeNull();
    expect(c.triageMaxFailures).toBe(20);
    expect(c.triageFixMinConfidence).toBe(0.7);
    expect(c.fixerMaxSpecRuns).toBe(3);
    expect(c.fixerRepoDir).toBe("/work/repo");
    expect(c.fixerProofSecret).toBeNull();
  });

  it("reads overrides from env", () => {
    const c = getConfig({
      QA_AGENT_DEFAULT_BRANCH: "dev",
      SELECTION_MIN_CONFIDENCE: "0.9",
      QA_AGENT_CATALOG_PATH: "x/catalog.json",
      QA_AGENT_APP_ROOT: "x",
      QA_AGENT_GITHUB_CONNECTOR: "github/other",
      QA_AGENT_SLACK_CONNECTOR: "slack/other",
      QA_AGENT_CI_WORKFLOW: "E2E",
      GUARD_INTEGRITY_CONNECTOR: "integrity/other",
      GUARD_INTEGRITY_BASE_URL: "https://i.example",
      GUARD_USER_ROUTES: "/a/**, /b/*",
      GUARD_MIN_SEVERITY: "critical",
      GUARD_CRITICAL_COUNT: "5",
      GUARD_GROWTH_FACTOR: "3",
      GUARD_COOLDOWN_MINUTES: "15",
      GUARD_CHRONIC_WINDOW_HOURS: "12",
      GUARD_CHRONIC_RATIO: "0.25",
      GUARD_CHRONIC_ERROR_RATE: "0.1",
      GUARD_CHRONIC_MIN_SWEEPS: "3",
      GUARD_STATE_MAX_CHARS: "1000",
      GUARD_MAX_MUTE_HOURS: "24",
      GUARD_MAX_INVESTIGATIONS: "1",
      GUARD_SLACK_CHANNEL: "C0123",
      GUARD_SLACK_ADMINS: "U012AB3CD,W01234567",
      GUARD_SLACK_TEAM_ID: "T0123",
      TRIAGE_MAX_FAILURES: "5",
      TRIAGE_FIX_MIN_CONFIDENCE: "0.5",
      FIXER_MAX_SPEC_RUNS: "1",
      FIXER_REPO_DIR: "/tmp/r",
      FIXER_PROOF_SECRET: "s3",
    });
    expect(c.defaultBranch).toBe("dev");
    expect(c.selectionMinConfidence).toBe(0.9);
    expect(c.catalogPath).toBe("x/catalog.json");
    expect(c.appRoot).toBe("x");
    expect(c.githubConnector).toBe("github/other");
    expect(c.slackConnector).toBe("slack/other");
    expect(c.ciWorkflow).toBe("E2E");
    expect(c.integrityConnector).toBe("integrity/other");
    expect(c.integrityBaseUrl).toBe("https://i.example");
    expect(c.guardUserRoutes).toEqual(["/a/**", "/b/*"]);
    expect(c.guardMinSeverity).toBe("critical");
    expect(c.guardCriticalCount).toBe(5);
    expect(c.guardGrowthFactor).toBe(3);
    expect(c.guardCooldownMinutes).toBe(15);
    expect(c.guardChronicWindowHours).toBe(12);
    expect(c.guardChronicRatio).toBe(0.25);
    expect(c.guardChronicErrorRate).toBe(0.1);
    expect(c.guardChronicMinSweeps).toBe(3);
    expect(c.guardStateMaxChars).toBe(1000);
    expect(c.guardMaxMuteHours).toBe(24);
    expect(c.guardMaxInvestigations).toBe(1);
    expect(c.guardSlackChannel).toBe("C0123");
    expect(c.guardSlackAdmins).toEqual(["U012AB3CD", "W01234567"]);
    expect(c.guardSlackTeamId).toBe("T0123");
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

  it("QA_AGENT_CI_AUDIENCE falls back to QA_AGENT_URL and QA_AGENT_CI_REPOSITORY to QA_AGENT_REPO", () => {
    const fallback = getConfig({
      QA_AGENT_URL: "https://qa.example",
      QA_AGENT_REPO: "acme/widgets",
    });
    expect(fallback.ciAudience).toBe("https://qa.example");
    expect(fallback.ciRepository).toBe("acme/widgets");

    const explicit = getConfig({
      QA_AGENT_URL: "https://qa.example",
      QA_AGENT_CI_AUDIENCE: "https://aud.example",
      QA_AGENT_REPO: "acme/widgets",
      QA_AGENT_CI_REPOSITORY: "acme/ci",
    });
    expect(explicit.ciAudience).toBe("https://aud.example");
    expect(explicit.ciRepository).toBe("acme/ci");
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

  it("ERROR_SOURCE=http gives connector errors/qa-agent, scopes from ERROR_SOURCE_SCOPES split on commas and trimmed, audience null", () => {
    expect(
      getConfig({
        ERROR_SOURCE: "http",
        ERROR_SOURCE_URL: "https://e.example/api",
        ERROR_SOURCE_SCOPES: " read:errors , write:errors ",
      }).errorSource,
    ).toEqual({
      kind: "http",
      url: "https://e.example/api",
      connector: "errors/qa-agent",
      scopes: ["read:errors", "write:errors"],
      audience: null,
    });
  });

  it("ERROR_SOURCE=http without ERROR_SOURCE_URL throws ConfigError", () => {
    expect(() => getConfig({ ERROR_SOURCE: "http" })).toThrow(ConfigError);
  });

  it("ERROR_SOURCE_TOKEN is ignored and errorSource has no token field", () => {
    const source = getConfig({
      ERROR_SOURCE: "http",
      ERROR_SOURCE_URL: "https://e.example/api",
      ERROR_SOURCE_TOKEN: "t",
    }).errorSource;
    expect(source).not.toBeNull();
    expect(source).not.toHaveProperty("token");
    expect(JSON.stringify(source)).not.toContain('"t"');
  });

  it("CI_WORKFLOW_NAME is not read (QA_AGENT_CI_WORKFLOW is)", () => {
    expect(getConfig({ CI_WORKFLOW_NAME: "Other" }).ciWorkflow).toBe("Playwright");
    expect(getConfig({ QA_AGENT_CI_WORKFLOW: "Other" }).ciWorkflow).toBe("Other");
  });

  it("GUARD_SLACK_ADMINS accepts U and W ids and throws ConfigError on a group id S123 or a name", () => {
    expect(getConfig({ GUARD_SLACK_ADMINS: "U012AB3CD, W01234567" }).guardSlackAdmins).toEqual([
      "U012AB3CD",
      "W01234567",
    ]);
    expect(() => getConfig({ GUARD_SLACK_ADMINS: "S123" })).toThrow(ConfigError);
    expect(() => getConfig({ GUARD_SLACK_ADMINS: "U012AB3CD,alice" })).toThrow(ConfigError);
  });

  it("GUARD_CHRONIC_RATIO and GUARD_CHRONIC_ERROR_RATE reject values outside 0..1", () => {
    for (const name of ["GUARD_CHRONIC_RATIO", "GUARD_CHRONIC_ERROR_RATE"]) {
      for (const bad of ["-0.1", "1.5", "abc"]) {
        expect(() => getConfig({ [name]: bad })).toThrow(ConfigError);
      }
    }
  });

  it("GUARD_MIN_SEVERITY rejects medium", () => {
    expect(() => getConfig({ GUARD_MIN_SEVERITY: "medium" })).toThrow(ConfigError);
  });

  it("integer settings reject 1.5", () => {
    for (const name of [
      "GUARD_CRITICAL_COUNT",
      "GUARD_COOLDOWN_MINUTES",
      "GUARD_CHRONIC_WINDOW_HOURS",
      "GUARD_CHRONIC_MIN_SWEEPS",
      "GUARD_STATE_MAX_CHARS",
      "GUARD_MAX_MUTE_HOURS",
      "GUARD_MAX_INVESTIGATIONS",
      "TRIAGE_MAX_FAILURES",
    ]) {
      expect(() => getConfig({ [name]: "1.5" })).toThrow(ConfigError);
    }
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

  it("rejects an invalid ERROR_SOURCE kind and non-positive integers", () => {
    expect(() => getConfig({ ERROR_SOURCE: "ftp" })).toThrow(ConfigError);
    expect(() => getConfig({ GUARD_CRITICAL_COUNT: "0" })).toThrow(ConfigError);
    expect(() => getConfig({ TRIAGE_MAX_FAILURES: "x" })).toThrow(ConfigError);
  });
});
