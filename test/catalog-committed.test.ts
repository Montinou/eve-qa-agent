import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";

type Spec = { spec: string; content: string };
type Catalog = {
  version: 1;
  specsHash: string;
  ignore: string[];
  entries: Array<{ spec: string; area: string; tags: string[]; covers: string[] }>;
};
type CatalogLib = {
  buildCatalog(specs: Spec[], ignore: string[]): Catalog;
};

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const appRoot = join(root, "examples", "demo-app");
const testsDir = join(appRoot, "tests");
const catalogFile = join(testsDir, "catalog.json");
const libUrl = pathToFileURL(join(root, "scripts", "catalog-lib.mjs")).href;
// Mirrors DEFAULT_IGNORE in scripts/build-catalog.mjs: the ignore list the committed catalog is built with.
const DEFAULT_IGNORE = ["**/*.md", "docs/**"];

// Same walk as scripts/build-catalog.mjs: every *.spec.ts under the tests directory, node_modules skipped.
function findSpecFiles(dir: string): string[] {
  const found: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== "node_modules") found.push(...findSpecFiles(path));
    } else if (entry.name.endsWith(".spec.ts")) {
      found.push(path);
    }
  }
  return found;
}

const specs: Spec[] = findSpecFiles(testsDir).map((file) => ({
  spec: relative(appRoot, file).split("\\").join("/"),
  content: readFileSync(file, "utf8"),
}));

function readCommittedCatalog(): Catalog {
  return JSON.parse(readFileSync(catalogFile, "utf8")) as Catalog;
}

describe("committed demo catalog", () => {
  it("committed catalog.json equals buildCatalog over the current spec files", async () => {
    const lib = (await import(/* @vite-ignore */ libUrl)) as CatalogLib;

    expect(readCommittedCatalog()).toEqual(lib.buildCatalog(specs, DEFAULT_IGNORE));
  });

  it("every spec file has an entry", () => {
    const listed = readCommittedCatalog().entries.map((entry) => entry.spec);

    expect(specs.length).toBeGreaterThan(0);
    expect(listed).toEqual(expect.arrayContaining(specs.map((s) => s.spec)));
  });
});
