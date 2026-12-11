// Defensive parser for a Playwright JSON reporter file. The file comes from a CI
// artifact, so every property access assumes nothing about its shape; parsing never
// throws and a malformed report yields no failures.
import type { Failure } from "./types";

const MAX_ERROR_CHARS = 4000;
const MAX_SUITE_DEPTH = 50;
const FAILED_STATUSES = new Set(["failed", "timedOut", "interrupted"]);
const ANSI_PATTERN = new RegExp(`${String.fromCharCode(27)}\\[[0-9;?]*[ -/]*[@-~]`, "g");

type Obj = Record<string, unknown>;

function asObject(value: unknown): Obj | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Obj) : undefined;
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function asString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

/** True for the top-level shape of a Playwright JSON report, including one with zero failures. */
export function isPlaywrightReport(json: unknown): boolean {
  const root = asObject(json);
  return root !== undefined && Array.isArray(root.suites);
}

function cleanError(message: string): string {
  return message.replace(ANSI_PATTERN, "").slice(0, MAX_ERROR_CHARS);
}

function resultError(result: Obj): string {
  const direct = asString(asObject(result.error)?.message);
  if (direct) return direct;
  for (const entry of asArray(result.errors)) {
    const message = asString(asObject(entry)?.message);
    if (message) return message;
  }
  return "";
}

function resultAttachments(result: Obj): string[] {
  const paths: string[] = [];
  for (const attachment of asArray(result.attachments)) {
    const path = asString(asObject(attachment)?.path);
    if (path) paths.push(path);
  }
  return paths;
}

function failureFromTest(spec: string, title: string, test: unknown): Failure | undefined {
  const results = asArray(asObject(test)?.results).flatMap((r) => {
    const obj = asObject(r);
    return obj ? [obj] : [];
  });
  const last = results[results.length - 1];
  if (!last) return undefined;

  const failed = results.filter((r) => FAILED_STATUSES.has(asString(r.status)));
  const lastFailed = failed[failed.length - 1];
  if (!lastFailed) return undefined;

  const lastPassed = asString(last.status) === "passed";
  const lastFailing = FAILED_STATUSES.has(asString(last.status));
  if (!lastPassed && !lastFailing) return undefined;

  const retry = last.retry;
  const attachments = [...new Set(failed.flatMap(resultAttachments))];
  return {
    spec,
    title,
    error: cleanError(resultError(lastFailed)),
    retries: typeof retry === "number" && Number.isFinite(retry) ? retry : results.length - 1,
    passedOnRetry: lastPassed,
    attachments,
  };
}

function collect(suite: unknown, inheritedFile: string, depth: number, out: Failure[]): void {
  const node = asObject(suite);
  if (!node || depth > MAX_SUITE_DEPTH) return;
  const file = asString(node.file) || inheritedFile;

  for (const spec of asArray(node.specs)) {
    const specObj = asObject(spec);
    if (!specObj) continue;
    const specFile = asString(specObj.file) || file;
    const title = asString(specObj.title);
    for (const test of asArray(specObj.tests)) {
      const failure = failureFromTest(specFile, title, test);
      if (failure) out.push(failure);
    }
  }
  for (const child of asArray(node.suites)) collect(child, file, depth + 1, out);
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Failures of a Playwright JSON report, sorted by (spec, title) so a failure's number is stable. */
export function parsePlaywrightJson(json: unknown): Failure[] {
  try {
    const root = asObject(json);
    if (!root) return [];
    const out: Failure[] = [];
    for (const suite of asArray(root.suites)) collect(suite, "", 0, out);
    return out.sort((a, b) => compareText(a.spec, b.spec) || compareText(a.title, b.title));
  } catch {
    return [];
  }
}
