#!/usr/bin/env node
// Whole-repo leak scan. Reports where a denylisted term appears in a tracked text file, as `path:line`.
// The matched text itself never reaches any output. Usage: LEAK_DENYLIST="term one,term two" node scripts/leak-scan.mjs
// Exits 1 on any finding; exits 0 with a warning when the denylist is empty (nothing is scanned then).
// Tracked file names are matched too; a matching name is withheld and shown as `tracked file #<n>` (n is the position in `git ls-files`).
// A tracked path that cannot be read is reported as `path: unreadable` and fails the scan; symlinks are skipped, never followed.
// The comma separates terms, so a term that itself contains a comma cannot be written on one line: put every term on its own line (newline form) instead.
// Node built-ins only: this file is imported by node and by the tests, so it stays erasable-TypeScript-free.
import { execFileSync } from "node:child_process";
import { lstatSync, readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const MAX_GIT_OUTPUT_BYTES = 64 * 1024 * 1024;

/** Splits a LEAK_DENYLIST value (comma or newline separated) into trimmed, non-blank terms. */
export function parseDenylist(raw) {
  return String(raw ?? "")
    .split(/[,\n]/)
    .map((term) => term.trim())
    .filter((term) => term.length > 0);
}

/** A file is binary when its bytes contain a NUL. */
export function isBinary(buffer) {
  return buffer.includes(0);
}

/** Findings as `{ path, line }` only: the term is matched case-insensitively and never returned. */
export function scanText(path, text, denylist) {
  const terms = denylist.map((term) => term.trim().toLowerCase()).filter((term) => term.length > 0);
  if (terms.length === 0) return [];
  const findings = [];
  text.split("\n").forEach((line, index) => {
    const lower = line.toLowerCase();
    if (terms.some((term) => lower.includes(term))) findings.push({ path, line: index + 1 });
  });
  return findings;
}

/** True when the path contains a denylisted term (case-insensitive). The term is never returned. */
export function pathMatchesDenylist(path, denylist) {
  const lower = path.toLowerCase();
  return denylist.some((term) => {
    const needle = term.trim().toLowerCase();
    return needle.length > 0 && lower.includes(needle);
  });
}

/** Like scanText over raw bytes; binary files are skipped. */
export function scanBuffer(path, buffer, denylist) {
  if (isBinary(buffer)) return [];
  return scanText(path, buffer.toString("utf8"), denylist);
}

/** Every tracked file of the repository in the current directory, as listed by git. */
function trackedFiles() {
  const listing = execFileSync("git", ["ls-files", "-z"], { encoding: "utf8", maxBuffer: MAX_GIT_OUTPUT_BYTES });
  return listing.split("\0").filter((path) => path.length > 0);
}

/** Runs the scan and returns the process exit code. */
export function main(env = process.env) {
  const denylist = parseDenylist(env.LEAK_DENYLIST);
  if (denylist.length === 0) {
    console.warn("warning: LEAK_DENYLIST is empty, so no tracked file was scanned");
    return 0;
  }
  let problems = 0;
  trackedFiles().forEach((path, index) => {
    // A path that contains a denylisted term must not be printed, so it is shown by its position instead.
    const named = pathMatchesDenylist(path, denylist);
    const label = named ? `tracked file #${index + 1}` : path;
    if (named) {
      console.log(`${label}: path matches the denylist`);
      problems += 1;
    }
    let buffer;
    try {
      if (lstatSync(path).isSymbolicLink()) return;
      buffer = readFileSync(path);
    } catch {
      console.log(`${label}: unreadable`);
      problems += 1;
      return;
    }
    for (const finding of scanBuffer(label, buffer, denylist)) {
      console.log(`${finding.path}:${finding.line}`);
      problems += 1;
    }
  });
  if (problems > 0) {
    console.error(`leak scan: ${problems} finding(s)`);
    return 1;
  }
  console.log("leak scan: clean");
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main();
}
