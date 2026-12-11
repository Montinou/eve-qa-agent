import type { Severity } from "./types";

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConfigError";
  }
}

export type Config = {
  repo: { owner: string; repo: string } | null;
  defaultBranch: string;
  selectionMinConfidence: number;
  catalogPath: string;
  appRoot: string;
  githubConnector: string;
  slackConnector: string;
  ciAudience: string | null;
  ciRepository: string | null;
  ciWorkflow: string;
  errorSource:
    | { kind: "http"; url: string; connector: string; scopes: string[]; audience: string | null }
    | { kind: "fixture"; path: string }
    | null;
  integrityConnector: string;
  integrityBaseUrl: string | null;
  guardUserRoutes: string[];
  guardMinSeverity: Severity;
  guardCriticalCount: number;
  guardGrowthFactor: number;
  guardCooldownMinutes: number;
  guardChronicWindowHours: number;
  guardChronicRatio: number;
  guardChronicErrorRate: number;
  guardChronicMinSweeps: number;
  guardStateMaxChars: number;
  guardMaxMuteHours: number;
  guardMaxInvestigations: number;
  guardSlackChannel: string | null;
  guardSlackAdmins: string[];
  guardSlackTeamId: string | null;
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

function readOptional(env: NodeJS.ProcessEnv, name: string): string | null {
  return read(env, name) ?? null;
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

/** Comma-separated list: each entry trimmed, empty entries dropped. */
function readList(env: NodeJS.ProcessEnv, name: string, fallback: string[]): string[] {
  const raw = read(env, name);
  if (raw === undefined) return fallback;
  return raw
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry !== "");
}

// Slack user ids only: U... (users) or W... (enterprise users). Group ids (S...) and names are rejected.
const SLACK_USER_ID = /^[UW][A-Z0-9]+$/;

function readSlackAdmins(env: NodeJS.ProcessEnv): string[] {
  const ids = readList(env, "GUARD_SLACK_ADMINS", []);
  for (const id of ids) {
    if (!SLACK_USER_ID.test(id)) {
      throw new ConfigError(`GUARD_SLACK_ADMINS must be Slack user ids (U... or W...), got "${id}"`);
    }
  }
  return ids;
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
    return {
      kind: "http",
      url,
      connector: readString(env, "ERROR_SOURCE_CONNECTOR", "errors/qa-agent"),
      scopes: readList(env, "ERROR_SOURCE_SCOPES", []),
      audience: readOptional(env, "ERROR_SOURCE_AUDIENCE"),
    };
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
    defaultBranch: readString(env, "QA_AGENT_DEFAULT_BRANCH", "main"),
    selectionMinConfidence: readConfidence(env, "SELECTION_MIN_CONFIDENCE", 0.7),
    catalogPath: readString(env, "QA_AGENT_CATALOG_PATH", "examples/demo-app/tests/catalog.json"),
    appRoot: readString(env, "QA_AGENT_APP_ROOT", "examples/demo-app"),
    githubConnector: readString(env, "QA_AGENT_GITHUB_CONNECTOR", "github/qa-agent"),
    slackConnector: readString(env, "QA_AGENT_SLACK_CONNECTOR", "slack/qa-agent"),
    ciAudience: read(env, "QA_AGENT_CI_AUDIENCE") ?? read(env, "QA_AGENT_URL") ?? null,
    ciRepository: read(env, "QA_AGENT_CI_REPOSITORY") ?? read(env, "QA_AGENT_REPO") ?? null,
    ciWorkflow: readString(env, "QA_AGENT_CI_WORKFLOW", "Playwright"),
    errorSource: readErrorSource(env),
    integrityConnector: readString(env, "GUARD_INTEGRITY_CONNECTOR", "integrity/qa-agent"),
    integrityBaseUrl: readOptional(env, "GUARD_INTEGRITY_BASE_URL"),
    guardUserRoutes: readList(env, "GUARD_USER_ROUTES", ["/api/**"]),
    guardMinSeverity: readSeverity(env, "GUARD_MIN_SEVERITY", "high"),
    guardCriticalCount: readPositiveInt(env, "GUARD_CRITICAL_COUNT", 20),
    guardGrowthFactor: readPositive(env, "GUARD_GROWTH_FACTOR", 2),
    guardCooldownMinutes: readPositiveInt(env, "GUARD_COOLDOWN_MINUTES", 60),
    guardChronicWindowHours: readPositiveInt(env, "GUARD_CHRONIC_WINDOW_HOURS", 24),
    guardChronicRatio: readConfidence(env, "GUARD_CHRONIC_RATIO", 0.5),
    guardChronicErrorRate: readConfidence(env, "GUARD_CHRONIC_ERROR_RATE", 0.05),
    guardChronicMinSweeps: readPositiveInt(env, "GUARD_CHRONIC_MIN_SWEEPS", 6),
    guardStateMaxChars: readPositiveInt(env, "GUARD_STATE_MAX_CHARS", 60000),
    guardMaxMuteHours: readPositiveInt(env, "GUARD_MAX_MUTE_HOURS", 168),
    guardMaxInvestigations: readPositiveInt(env, "GUARD_MAX_INVESTIGATIONS", 2),
    guardSlackChannel: readOptional(env, "GUARD_SLACK_CHANNEL"),
    guardSlackAdmins: readSlackAdmins(env),
    guardSlackTeamId: readOptional(env, "GUARD_SLACK_TEAM_ID"),
    triageMaxFailures: readPositiveInt(env, "TRIAGE_MAX_FAILURES", 20),
    triageFixMinConfidence: readConfidence(env, "TRIAGE_FIX_MIN_CONFIDENCE", 0.7),
    fixerMaxSpecRuns: readPositiveInt(env, "FIXER_MAX_SPEC_RUNS", 3),
    fixerRepoDir: readString(env, "FIXER_REPO_DIR", "/work/repo"),
    fixerProofSecret: read(env, "FIXER_PROOF_SECRET") ?? null,
  };
}
