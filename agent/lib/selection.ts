import { matchesGlob } from "node:path";
import type { Catalog, Selection, SelectionProposal } from "./types";

/** Paths that never need a test run, checked against the full repository path. */
export const REPO_IGNORE = ["docs/**", "**/*.md"];

const DEFAULT_MIN_CONFIDENCE = 0.7;

export type FileMatch = {
  /** Changed file (as given) mapped to the catalog specs whose covers match it. */
  mapped: Record<string, string[]>;
  /** Changed files under appRoot that no spec covers, or outside appRoot and not ignored. */
  uncovered: string[];
  ignored: string[];
};

export type GuardRailOptions = {
  currentSpecsHash?: string;
  minConfidence?: number;
  appRoot?: string;
};

function normalizeAppRoot(appRoot: string): string {
  let root = appRoot;
  while (root.startsWith("./")) root = root.slice(2);
  while (root.endsWith("/")) root = root.slice(0, -1);
  return root === "" ? "." : root;
}

/** The app-relative path of a file under appRoot, or null when the file lies outside it. */
function appRelative(root: string, file: string): string | null {
  if (root === ".") return file;
  const prefix = `${root}/`;
  return file.startsWith(prefix) ? file.slice(prefix.length) : null;
}

function matchesAny(path: string, globs: string[]): boolean {
  return globs.some((glob) => matchesGlob(path, glob));
}

function uniqueSorted(values: string[]): string[] {
  return [...new Set(values)].sort();
}

export function matchFiles(catalog: Catalog, files: string[], appRoot = "."): FileMatch {
  const root = normalizeAppRoot(appRoot);
  const result: FileMatch = { mapped: {}, uncovered: [], ignored: [] };
  for (const file of files) {
    const rel = appRelative(root, file);
    if (rel === null) {
      if (matchesAny(file, REPO_IGNORE)) result.ignored.push(file);
      else result.uncovered.push(file);
      continue;
    }
    if (matchesAny(file, REPO_IGNORE) || matchesAny(rel, catalog.ignore)) {
      result.ignored.push(file);
      continue;
    }
    const specs = catalog.entries.filter((entry) => matchesAny(rel, entry.covers)).map((e) => e.spec);
    if (specs.length === 0) result.uncovered.push(file);
    else result.mapped[file] = uniqueSorted(specs);
  }
  return result;
}

function fallbackAll(catalog: Catalog, reason: string): Selection {
  return {
    mode: "all",
    specs: uniqueSorted(catalog.entries.map((entry) => entry.spec)),
    reasons: [`fallback: ${reason}`],
    confidence: 0,
  };
}

export function applyGuardRails(
  catalog: Catalog,
  files: string[],
  proposal?: SelectionProposal,
  opts: GuardRailOptions = {},
): Selection {
  const minConfidence = opts.minConfidence ?? DEFAULT_MIN_CONFIDENCE;
  const { mapped, uncovered } = matchFiles(catalog, files, opts.appRoot ?? ".");
  if (Object.keys(mapped).length === 0 && uncovered.length === 0) {
    return { mode: "none", specs: [], reasons: ["no test-relevant files changed"], confidence: 1 };
  }
  if (opts.currentSpecsHash !== undefined && opts.currentSpecsHash !== catalog.specsHash) {
    return fallbackAll(catalog, "stale catalog");
  }
  const mappedSpecs = Object.values(mapped).flat();
  if (uncovered.length === 0) {
    return {
      mode: "subset",
      specs: uniqueSorted(mappedSpecs),
      reasons: ["every changed file maps to catalog specs"],
      confidence: 1,
    };
  }
  if (proposal === undefined) return fallbackAll(catalog, "no proposal");
  if (proposal.confidence < minConfidence) {
    return fallbackAll(catalog, `confidence ${proposal.confidence} below ${minConfidence}`);
  }
  const known = new Set(catalog.entries.map((entry) => entry.spec));
  if (proposal.specs.some((spec) => !known.has(spec))) return fallbackAll(catalog, "unknown spec");
  if (proposal.specs.length === 0) return fallbackAll(catalog, "uncovered file unmapped");
  return {
    mode: "subset",
    specs: uniqueSorted([...mappedSpecs, ...proposal.specs]),
    reasons: [...proposal.reasons],
    confidence: proposal.confidence,
  };
}
