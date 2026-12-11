// The code gate between a fixer's patch and a pull request: preflight on the triage verdict,
// the branch name, the path allowlist for the patch and the rendering of the PR text.
// Proof verification is not here: propose_fix verifies the proof before it calls fixGate.
import { parsePatch } from "diff";
import type { parseTriageData } from "./comment";
import { qualifiesForFix } from "./triage";
import type { Failure, FixResult } from "./types";
import { neutralise } from "./untrusted";

const SANDBOX_REPO_PREFIX = "/work/repo/";
const TESTS_DIR = "tests/";
const NO_FILE = "/dev/null";
const RUN_ID = /^[A-Za-z0-9_-]{1,40}$/;
const GITHUB_BODY_LIMIT = 65536;
const TITLE_LIMIT = 120;
const FAILURE_TITLE_LIMIT = 90;
const ERROR_EXCERPT_CHARS = 2000;
const SUMMARY_EXCERPT_CHARS = 2000;
const FIELD_CHARS = 200;

export type FixGateResult = { ok: true } | { ok: false; error: string };

export function fixPreflight(
  data: ReturnType<typeof parseTriageData>,
  n: number,
  min: number,
): { ok: true } | { ok: false; error: "failure does not qualify for an automatic fix" } {
  const item = data.find((candidate) => candidate.index === n);
  if (item === undefined || !qualifiesForFix(item, min)) {
    return { ok: false, error: "failure does not qualify for an automatic fix" };
  }
  return { ok: true };
}

/** `qa-agent/fix-<run>-<n>`, or null when the run id or n could not make a safe branch name. */
export function fixBranchName(runId: string, n: number): string | null {
  if (!RUN_ID.test(runId) || !Number.isInteger(n) || n <= 0) return null;
  return `qa-agent/fix-${runId}-${n}`;
}

function cleanAppRoot(appRoot: string): string {
  return appRoot.replace(/^(\.\/)+/, "").replace(/\/+$/, "");
}

function stripAppPrefix(path: string, appRoot: string): string {
  let out = path;
  while (out.startsWith("./")) out = out.slice(2);
  const root = cleanAppRoot(appRoot);
  if (root !== "" && root !== "." && out.startsWith(`${root}/`)) out = out.slice(root.length + 1);
  return out;
}

/** Makes an absolute sandbox path and an app-relative path compare equal. */
export function normalizeSpecPath(p: string, appRoot: string): string {
  const unrooted = p.startsWith(SANDBOX_REPO_PREFIX) ? p.slice(SANDBOX_REPO_PREFIX.length) : p;
  const relative = stripAppPrefix(unrooted, appRoot);
  return relative.startsWith(TESTS_DIR) ? relative : `${TESTS_DIR}${relative}`;
}

/**
 * Old and new names of every file header, without `a/` and `b/`; `/dev/null` is ignored. A
 * leading `Index:` name is included too, because some patch tools prefer it. Null for a patch
 * that does not parse or has no file header.
 */
export function patchPaths(patch: string): string[] | null {
  let files: ReturnType<typeof parsePatch>;
  try {
    files = parsePatch(patch);
  } catch {
    return null;
  }
  if (files.length === 0) return null;
  const paths: string[] = [];
  for (const file of files) {
    const names = [file.oldFileName, file.newFileName, file.index].filter(
      (name): name is string => typeof name === "string" && name !== "" && name !== NO_FILE,
    );
    if (names.length === 0) return null;
    for (const name of names) paths.push(name.replace(/^[ab]\//, ""));
  }
  return paths;
}

function insideAppTests(path: string, appRoot: string): boolean {
  if (path.startsWith("/") || path.includes("\\") || path.includes("\0")) return false;
  if (path.split("/").includes("..")) return false;
  // Patch paths are repo-rooted (the sandbox diff is taken from /work/repo) and createDraftPr
  // uses them as repo-root paths, so a bare `tests/x` would land outside the app's tests folder.
  const root = cleanAppRoot(appRoot);
  const prefix = root === "" || root === "." ? TESTS_DIR : `${root}/${TESTS_DIR}`;
  return path.startsWith(prefix) && path.length > prefix.length;
}

export function fixGate(r: FixResult, expect: { spec: string; appRoot: string }): FixGateResult {
  if (!r.ok) return { ok: false, error: "the fixer reported failure" };
  if (r.patch.trim() === "") return { ok: false, error: "the patch is empty" };
  if (r.proof === null) return { ok: false, error: "the fix has no proof" };
  if (normalizeSpecPath(r.proof.spec, expect.appRoot) !== normalizeSpecPath(expect.spec, expect.appRoot)) {
    return { ok: false, error: "the proof is for another spec" };
  }
  const paths = patchPaths(r.patch);
  if (paths === null) return { ok: false, error: "the patch does not parse or has no file header" };
  const outside = paths.find((path) => !insideAppTests(path, expect.appRoot));
  if (outside !== undefined) {
    return { ok: false, error: `the patch touches a path outside the tests directory: ${JSON.stringify(outside)}` };
  }
  return { ok: true };
}

/** At most `limit` characters, the ellipsis included. */
export function clip(text: string, limit: number): string {
  if (text.length <= limit) return text;
  if (limit <= 3) return text.slice(0, Math.max(0, limit));
  return `${text.slice(0, limit - 3)}...`;
}

/**
 * Neutralised, on one line, clipped and escaped so it cannot break the markdown around it. A zero-width
 * space after the scheme colon keeps GitHub from turning a bare URL into a link.
 */
export function inline(text: string, limit: number): string {
  const safe = clip(neutralise(text, "github").replace(/\s+/g, " ").trim().replace(/:\/\//g, ":\u200b//"), limit);
  return safe
    .replace(/[\\`|[\]]/g, (char) => `\\${char}`)
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

/** A code block whose fence is longer than any backtick run inside it. */
function fenced(text: string, limit: number): string {
  const safe = clip(neutralise(text, "github"), limit).replace(/\r/g, "");
  const longest = Math.max(0, ...(safe.match(/`+/g) ?? []).map((run) => run.length));
  const fence = "`".repeat(Math.max(3, longest + 1));
  return `${fence}\n${safe}\n${fence}`;
}

export function renderFixPr(f: Failure, r: FixResult, runId: string, n: number): { title: string; body: string } {
  const failureTitle = neutralise(f.title, "github").replace(/\s+/g, " ").trim();
  const title = clip(`fix(test): ${clip(failureTitle, FAILURE_TITLE_LIMIT)}`, TITLE_LIMIT);
  const lines = [
    "This pull request is a proposal from the QA agent. It changes tests only, was not reviewed by a person and is never merged by the agent.",
    "",
    `- Spec: ${inline(f.spec, FIELD_CHARS)}`,
    `- Failure: ${inline(f.title, FIELD_CHARS)}`,
    `- Run: ${inline(runId, FIELD_CHARS)} (failure ${n})`,
    "",
    "Error from the failing run:",
    "",
    fenced(f.error, ERROR_EXCERPT_CHARS),
    "",
    "Summary from the fixer:",
    "",
    fenced(r.summary, SUMMARY_EXCERPT_CHARS),
    "",
  ];
  return { title, body: clip(lines.join("\n"), GITHUB_BODY_LIMIT) };
}
