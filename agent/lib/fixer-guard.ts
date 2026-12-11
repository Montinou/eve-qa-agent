// Path guard for the fixer sandbox. Pure: no I/O, so every caller checks a path the same way.
import { posix } from "node:path";

export const REPO_ROOT = "/work/repo";

/**
 * Resolves a path the fixer supplies against the repo root and returns the absolute,
 * normalized path, or null when it is empty, contains a NUL byte, or leaves the root.
 * The root check requires a separator after the root, so `/work/repository` is refused.
 */
export function resolveInRepo(p: string, root = REPO_ROOT): string | null {
  if (typeof p !== "string" || p === "" || p.includes("\0")) return null;
  const base = posix.resolve(root);
  const absolute = posix.resolve(base, p);
  const prefix = base.endsWith("/") ? base : `${base}/`;
  return absolute === base || absolute.startsWith(prefix) ? absolute : null;
}
