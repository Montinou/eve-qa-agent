import type { Severity } from "./types";

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConfigError";
  }
}

export type Config = {
  repo: { owner: string; repo: string } | null;
  selectionMinConfidence: number;
  ciWorkflowName: string;
  catalogPath: string;
  appRoot: string;
  errorSource:
    | { kind: "http"; url: string; token?: string }
    | { kind: "fixture"; path: string }
    | null;
  sweepMinSeverity: Severity;
  sweepGrowthFactor: number;
  sweepMaxEvents: number;
  triageMaxFailures: number;
  triageFixMinConfidence: number;
  fixerMaxSpecRuns: number;
  fixerRepoDir: string;
  fixerProofSecret: string | null;
};

function read(env: NodeJS.ProcessEnv, name: string): string | undefined {
  const v = env[name];
  return v === undefined || v.trim() === "" ? undefined : v.trim();
}

function readString(env: NodeJS.ProcessEnv, name: string, fallback: string): string {
  return read(env, name) ?? fallback;
}

function readConfidence(env: NodeJS.ProcessEnv, name: string, fallback: number): number {
  const raw = read(env, name);
  if (raw === undefined) return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0 || n > 1) {
    throw new ConfigError(`${name} must be a number between 0 and 1, got "${raw}"`);
  }
  return n;
}

function readPositive(env: NodeJS.ProcessEnv, name: string, fallback: number): number {
  const raw = read(env, name);
  if (raw === undefined) return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) {
    throw new ConfigError(`${name} must be a positive number, got "${raw}"`);
  }
  return n;
}

function readPositiveInt(env: NodeJS.ProcessEnv, name: string, fallback: number): number {
  const n = readPositive(env, name, fallback);
  if (!Number.isInteger(n)) {
    throw new ConfigError(`${name} must be a positive integer, got "${env[name]}"`);
  }
  return n;
}

function readRepo(env: NodeJS.ProcessEnv): Config["repo"] {
  const raw = read(env, "QA_AGENT_REPO");
  if (raw === undefined) return null;
  const parts = raw.split("/");
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    throw new ConfigError(`QA_AGENT_REPO must be "owner/repo", got "${raw}"`);
  }
  return { owner: parts[0], repo: parts[1] };
}

function readErrorSource(env: NodeJS.ProcessEnv): Config["errorSource"] {
  const raw = read(env, "ERROR_SOURCE");
  if (raw === undefined) return null;
  if (raw === "http") {
    const url = read(env, "ERROR_SOURCE_URL");
    if (url === undefined) {
      throw new ConfigError("ERROR_SOURCE=http requires ERROR_SOURCE_URL");
    }
    const token = read(env, "ERROR_SOURCE_TOKEN");
    return token === undefined ? { kind: "http", url } : { kind: "http", url, token };
  }
  if (raw.startsWith("fixture:")) {
    const path = raw.slice("fixture:".length);
    if (path === "") throw new ConfigError("ERROR_SOURCE=fixture: requires a path");
    return { kind: "fixture", path };
  }
  throw new ConfigError(`ERROR_SOURCE must be "http" or "fixture:<path>", got "${raw}"`);
}

function readSeverity(env: NodeJS.ProcessEnv, name: string, fallback: Severity): Severity {
  const raw = read(env, name);
  if (raw === undefined) return fallback;
  if (raw === "critical" || raw === "high" || raw === "low") return raw;
  throw new ConfigError(`${name} must be critical, high or low, got "${raw}"`);
}

export function getConfig(env: NodeJS.ProcessEnv = process.env): Config {
  return {
    repo: readRepo(env),
    selectionMinConfidence: readConfidence(env, "SELECTION_MIN_CONFIDENCE", 0.7),
    ciWorkflowName: readString(env, "CI_WORKFLOW_NAME", "Playwright"),
    catalogPath: readString(env, "QA_AGENT_CATALOG_PATH", "examples/demo-app/tests/catalog.json"),
    appRoot: readString(env, "QA_AGENT_APP_ROOT", "examples/demo-app"),
    errorSource: readErrorSource(env),
    sweepMinSeverity: readSeverity(env, "SWEEP_MIN_SEVERITY", "high"),
    sweepGrowthFactor: readPositive(env, "SWEEP_GROWTH_FACTOR", 2),
    sweepMaxEvents: readPositiveInt(env, "SWEEP_MAX_EVENTS", 500),
    triageMaxFailures: readPositiveInt(env, "TRIAGE_MAX_FAILURES", 20),
    triageFixMinConfidence: readConfidence(env, "TRIAGE_FIX_MIN_CONFIDENCE", 0.7),
    fixerMaxSpecRuns: readPositiveInt(env, "FIXER_MAX_SPEC_RUNS", 3),
    fixerRepoDir: readString(env, "FIXER_REPO_DIR", "/work/repo"),
    fixerProofSecret: read(env, "FIXER_PROOF_SECRET") ?? null,
  };
}
