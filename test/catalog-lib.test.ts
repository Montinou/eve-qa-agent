import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

type Spec = { spec: string; content: string };
type Catalog = {
  version: 1;
  specsHash: string;
  ignore: string[];
  entries: Array<{ spec: string; area: string; tags: string[]; covers: string[] }>;
};
type CatalogLib = {
  parseSpecHeader(source: string): { covers: string[]; area: string; tags: string[] };
  computeSpecsHash(specs: Spec[]): string;
  buildCatalog(specs: Spec[], ignore: string[]): Catalog;
  serializeCatalog(catalog: Catalog): string;
};

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const libUrl = pathToFileURL(join(root, "scripts", "catalog-lib.mjs")).href;
const buildScript = join(root, "scripts", "build-catalog.mjs");

let lib: CatalogLib;
beforeAll(async () => {
  lib = (await import(/* @vite-ignore */ libUrl)) as CatalogLib;
});

const checkoutSpec = [
  "// @covers src/checkout/**, src/cart/**",
  "// @area checkout",
  'import { test } from "@playwright/test";',
  'test("total includes shipping @critical", async () => {});',
  'test("pay with saved card @smoke @critical", async () => {});',
  "",
].join("\n");

const ignore = ["**/*.md", "docs/**"];
const tmpDirs: string[] = [];
afterEach(() => {
  for (const d of tmpDirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe("parseSpecHeader", () => {
  it("parses covers list and area from the header", () => {
    const h = lib.parseSpecHeader(checkoutSpec);
    expect(h.covers).toEqual(["src/checkout/**", "src/cart/**"]);
    expect(h.area).toBe("checkout");
  });

  it("collects @smoke and @critical tags once each from titles", () => {
    const h = lib.parseSpecHeader(checkoutSpec);
    expect(h.tags).toEqual(["@critical", "@smoke"]);
  });

  it("a spec with no @covers header yields covers [] (and the build warns on stderr)", () => {
    const source = 'import { test } from "@playwright/test";\ntest("plain @smoke", async () => {});\n';
    expect(lib.parseSpecHeader(source).covers).toEqual([]);

    const appRoot = mkdtempSync(join(tmpdir(), "catalog-warn-"));
    tmpDirs.push(appRoot);
    mkdirSync(join(appRoot, "tests"));
    writeFileSync(join(appRoot, "tests", "bare.spec.ts"), source);
    const run = spawnSync(process.execPath, [buildScript, "--dir", join(appRoot, "tests")], {
      encoding: "utf8",
    });
    expect(run.status).toBe(0);
    expect(run.stderr).toContain("tests/bare.spec.ts");
    expect(run.stderr).toContain("@covers");
  });

  it("CRLF headers parse", () => {
    const crlf = checkoutSpec.replace(/\n/g, "\r\n");
    const h = lib.parseSpecHeader(crlf);
    expect(h.covers).toEqual(["src/checkout/**", "src/cart/**"]);
    expect(h.area).toBe("checkout");
    expect(h.tags).toEqual(["@critical", "@smoke"]);
  });
});

describe("computeSpecsHash", () => {
  const a: Spec = { spec: "tests/a.spec.ts", content: "alpha" };
  const b: Spec = { spec: "tests/b.spec.ts", content: "beta" };

  it("is sha256 over specs sorted by path, each as path NUL sha256(content) newline", () => {
    const sha = (s: string) => createHash("sha256").update(s).digest("hex");
    const expected = createHash("sha256")
      .update(`${a.spec}\0${sha(a.content)}\n${b.spec}\0${sha(b.content)}\n`)
      .digest("hex");
    expect(lib.computeSpecsHash([a, b])).toBe(expected);
  });

  it("specsHash is stable under input order and changes when one byte of a spec changes", () => {
    expect(lib.computeSpecsHash([a, b])).toBe(lib.computeSpecsHash([b, a]));
    const changed = { ...b, content: "betA" };
    expect(lib.computeSpecsHash([a, changed])).not.toBe(lib.computeSpecsHash([a, b]));
  });
});

describe("buildCatalog", () => {
  it("entries are sorted by spec path", () => {
    const specs: Spec[] = [
      { spec: "tests/cart.spec.ts", content: "// @covers src/cart/**\n// @area cart\n" },
      { spec: "tests/auth.spec.ts", content: "// @covers src/auth/**\n// @area auth\n" },
    ];
    const catalog = lib.buildCatalog(specs, ignore);
    expect(catalog.version).toBe(1);
    expect(catalog.ignore).toEqual(ignore);
    expect(catalog.specsHash).toBe(lib.computeSpecsHash(specs));
    expect(catalog.entries.map((e) => e.spec)).toEqual(["tests/auth.spec.ts", "tests/cart.spec.ts"]);
    expect(catalog.entries[0]).toEqual({
      spec: "tests/auth.spec.ts",
      area: "auth",
      tags: [],
      covers: ["src/auth/**"],
    });
  });
});

describe("build-catalog.mjs", () => {
  it("generator writes a file that equals buildCatalog output byte for byte", () => {
    const appRoot = mkdtempSync(join(tmpdir(), "catalog-gen-"));
    tmpDirs.push(appRoot);
    const testsDir = join(appRoot, "tests");
    mkdirSync(testsDir);
    const files: Record<string, string> = {
      "checkout.spec.ts": checkoutSpec,
      "auth.spec.ts": "// @covers src/auth/**\n// @area auth\ntest('signs in @smoke', () => {});\n",
    };
    for (const [name, content] of Object.entries(files)) writeFileSync(join(testsDir, name), content);
    writeFileSync(join(testsDir, "notes.md"), "not a spec");

    const run = spawnSync(process.execPath, [buildScript, "--dir", testsDir], { encoding: "utf8" });
    expect(run.status).toBe(0);

    const specs: Spec[] = Object.entries(files).map(([name, content]) => ({
      spec: `tests/${name}`,
      content,
    }));
    const expected = lib.serializeCatalog(lib.buildCatalog(specs, ignore));
    const written = readFileSync(join(testsDir, "catalog.json"), "utf8");
    expect(written).toBe(expected);
    expect(written.endsWith("}\n")).toBe(true);
    const parsed = JSON.parse(written) as Catalog;
    expect(Object.keys(parsed)).toEqual(["entries", "ignore", "specsHash", "version"]);
    expect(Object.keys(parsed.entries[0]!)).toEqual(["area", "covers", "spec", "tags"]);
  });

  it("--out writes to the given file", () => {
    const appRoot = mkdtempSync(join(tmpdir(), "catalog-out-"));
    tmpDirs.push(appRoot);
    mkdirSync(join(appRoot, "tests"));
    writeFileSync(join(appRoot, "tests", "a.spec.ts"), "// @covers src/a/**\n// @area a\n");
    const out = join(appRoot, "custom.json");
    const run = spawnSync(
      process.execPath,
      [buildScript, "--dir", join(appRoot, "tests"), "--out", out],
      { encoding: "utf8" },
    );
    expect(run.status).toBe(0);
    expect((JSON.parse(readFileSync(out, "utf8")) as Catalog).entries).toHaveLength(1);
  });
});
