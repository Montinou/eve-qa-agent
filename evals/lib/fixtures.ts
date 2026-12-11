import { cp, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** The env var that switches the agent onto its fixture ports. */
const FIXTURES_ENV = "QA_AGENT_FIXTURES";
const FIXTURES_ROOT = new URL("../fixtures/", import.meta.url);
const SCENARIO_NAME = /^[a-z0-9][a-z0-9-]*$/;

export type Scenario = {
  dir: string;
  writes(): Promise<Array<Record<string, unknown>>>;
};

/** Values each variable held before the current scenario, restored before the next one. */
let saved: Array<[string, string | undefined]> | null = null;
/** Temp dirs created by this run, removed by releaseScenarios(). */
const created: string[] = [];

function restoreEnv(): void {
  if (saved === null) return;
  for (const [key, value] of saved) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  saved = null;
}

function applyEnv(vars: Record<string, string>): void {
  restoreEnv();
  saved = Object.keys(vars).map((key) => [key, process.env[key]]);
  Object.assign(process.env, vars);
}

async function readWrites(dir: string): Promise<Array<Record<string, unknown>>> {
  let raw: string;
  try {
    raw = await readFile(join(dir, ".writes.json"), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  const parsed: unknown = JSON.parse(raw);
  if (!Array.isArray(parsed)) throw new Error(`${dir}/.writes.json must hold a JSON array`);
  return parsed as Array<Record<string, unknown>>;
}

/**
 * Copies evals/fixtures/<name>/ into a fresh temp dir and points QA_AGENT_FIXTURES at it, with the
 * optional env overrides. The previous scenario's values are restored first. Evals run one at a
 * time (maxConcurrency 1 in evals.config.ts) because the env is process-global.
 */
export async function useScenario(name: string, env: Record<string, string> = {}): Promise<Scenario> {
  if (!SCENARIO_NAME.test(name)) throw new Error(`invalid scenario name: ${name}`);
  const source = new URL(`${name}/`, FIXTURES_ROOT);
  const dir = await mkdtemp(join(tmpdir(), `qa-agent-${name}-`));
  created.push(dir);
  await cp(source, dir, { recursive: true });
  applyEnv({ ...env, [FIXTURES_ENV]: dir });
  return { dir, writes: () => readWrites(dir) };
}

/** Restores the env captured before the last scenario and removes every temp dir this run made. */
export async function releaseScenarios(): Promise<void> {
  restoreEnv();
  for (const dir of created.splice(0)) {
    await rm(dir, { recursive: true, force: true });
  }
}
