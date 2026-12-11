#!/usr/bin/env node
// Generates <dir>/catalog.json from the `*.spec.ts` files under the tests directory.
// Usage: node scripts/build-catalog.mjs [--dir <tests dir>] [--out <file>]
// Spec paths are relative to the directory that contains --dir (the app root).
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { buildCatalog, parseSpecHeader, serializeCatalog } from "./catalog-lib.mjs";

const DEFAULT_DIR = "examples/demo-app/tests";
const DEFAULT_IGNORE = ["**/*.md", "docs/**"];

function parseArgs(argv) {
  const args = { dir: DEFAULT_DIR, out: undefined };
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    if (flag !== "--dir" && flag !== "--out") throw new Error(`unknown argument: ${flag}`);
    const value = argv[i + 1];
    if (value === undefined) throw new Error(`${flag} needs a value`);
    args[flag.slice(2)] = value;
    i += 1;
  }
  return args;
}

function findSpecs(dir) {
  const found = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== "node_modules") found.push(...findSpecs(path));
    } else if (entry.name.endsWith(".spec.ts")) {
      found.push(path);
    }
  }
  return found;
}

const { dir, out } = parseArgs(process.argv.slice(2));
const testsDir = resolve(dir);
const appRoot = dirname(testsDir);
const outFile = resolve(out ?? join(testsDir, "catalog.json"));

const specs = findSpecs(testsDir).map((file) => ({
  spec: relative(appRoot, file).split("\\").join("/"),
  content: readFileSync(file, "utf8"),
}));

for (const { spec, content } of specs) {
  if (parseSpecHeader(content).covers.length === 0) {
    process.stderr.write(`warning: ${spec} has no @covers header, it will never be selected\n`);
  }
}

writeFileSync(outFile, serializeCatalog(buildCatalog(specs, DEFAULT_IGNORE)));
