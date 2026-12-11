// Sandbox tool logic for the fixer. Each run* function takes the sandbox it acts on and returns
// { ok: false, error } rather than throwing, so the tool layer can hand the result straight back.
import { posix } from "node:path";
import { signProof, sha256Hex } from "./fixer-proof";
import { REPO_ROOT, resolveInRepo } from "./fixer-guard";
import { toErrorMessage, type Failed } from "./result";
import type { FixProof } from "./types";

export interface SandboxLike {
  readTextFile(a: { path: string }): Promise<string>;
  writeTextFile(a: { path: string; content: string }): Promise<void>;
  run(a: { command: string }): Promise<{ exitCode: number; stdout: string; stderr: string }>;
}

export interface FixerDeps {
  appRoot: string;
  proofSecret: string | null;
  runLimiter: { take(): boolean };
}

export type ReadResult = { ok: true; content: string } | Failed;
export type WriteResult = { ok: true; path: string } | Failed;
export type SpecResult =
  | { ok: true; passed: boolean; exitCode: number; output: string; proof: FixProof | null }
  | Failed;
export type DiffResult = { ok: true; diff: string } | Failed;

// Only characters that cannot change how a shell reads the spec path.
const SPEC_PATH_CHARS = /^[A-Za-z0-9._/-]+$/;

const outside: Failed = { ok: false, error: "path is outside the repo" };

/** Caps the spec runs: `take` consumes one run and refuses once `max` runs are used. */
export function createRunLimiter(
  max: number,
  state: { get(): number; set(n: number): void },
): { take(): boolean } {
  return {
    take() {
      const used = state.get();
      if (used >= max) return false;
      state.set(used + 1);
      return true;
    },
  };
}

/** The one diff helper: `git add -N` makes created files visible to `git diff`. */
export async function captureDiff(sandbox: SandboxLike): Promise<string> {
  const result = await sandbox.run({ command: `cd ${REPO_ROOT} && git add -N . && git diff` });
  if (result.exitCode !== 0) throw new Error(`git diff exited with ${result.exitCode}`);
  return result.stdout;
}

export async function runReadFile(
  input: { path: string },
  sandbox: SandboxLike,
  deps: FixerDeps,
): Promise<ReadResult> {
  const abs = resolveInRepo(input.path);
  if (abs === null) return outside;
  try {
    return { ok: true, content: await sandbox.readTextFile({ path: abs }) };
  } catch (e) {
    return { ok: false, error: toErrorMessage(e) };
  }
}

export async function runWriteFile(
  input: { path: string; content: string },
  sandbox: SandboxLike,
  deps: FixerDeps,
): Promise<WriteResult> {
  const abs = resolveInRepo(input.path);
  if (abs === null) return outside;
  try {
    await sandbox.writeTextFile({ path: abs, content: input.content });
    return { ok: true, path: abs };
  } catch (e) {
    return { ok: false, error: toErrorMessage(e) };
  }
}

export async function runSpec(
  input: { path: string },
  sandbox: SandboxLike,
  deps: FixerDeps,
): Promise<SpecResult> {
  // A relative input is app-relative; an absolute one must already sit under the app.
  const appDir = posix.join(REPO_ROOT, deps.appRoot);
  const abs = resolveInRepo(input.path, appDir);
  if (abs === null) return outside;
  if (!abs.startsWith(`${appDir}/tests/`)) return { ok: false, error: "spec must be under the app's tests/ directory" };
  if (!abs.endsWith(".spec.ts")) return { ok: false, error: "spec must end in .spec.ts" };
  if (!SPEC_PATH_CHARS.test(abs)) return { ok: false, error: "spec path has disallowed characters" };
  // A segment starting with "-" could be read as an option by the runner.
  if (abs.split("/").some((segment) => segment.startsWith("-"))) {
    return { ok: false, error: "spec path has a segment starting with a dash" };
  }
  const spec = posix.relative(appDir, abs);
  if (!deps.runLimiter.take()) return { ok: false, error: "spec run limit reached" };

  try {
    const run = await sandbox.run({
      command: `cd ${appDir} && npx --no-install playwright test -- ${spec}`,
    });
    const diff = await captureDiff(sandbox);
    const proof = deps.proofSecret
      ? signProof({ spec, exitCode: run.exitCode, diffHash: sha256Hex(diff) }, deps.proofSecret)
      : null;
    return {
      ok: true,
      passed: run.exitCode === 0,
      exitCode: run.exitCode,
      output: `${run.stdout}${run.stderr}`,
      proof,
    };
  } catch (e) {
    return { ok: false, error: toErrorMessage(e) };
  }
}

export async function runDiff(
  input: Record<string, never>,
  sandbox: SandboxLike,
  deps: FixerDeps,
): Promise<DiffResult> {
  try {
    return { ok: true, diff: await captureDiff(sandbox) };
  } catch (e) {
    return { ok: false, error: toErrorMessage(e) };
  }
}
