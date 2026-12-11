// Catalog library: spec header parsing, spec hashing and catalog assembly.
// ESM, no dependencies. Spec paths are app-relative (for example `tests/auth.spec.ts`).
import { createHash } from "node:crypto";

const TAGS = ["@smoke", "@critical"];

// A title is the first string literal argument of test(...), it(...) or describe(...),
// including modifiers such as test.only, test.skip and test.describe.
const TITLE_CALL = /\b(?:test|it|describe)(?:\.\w+)*\s*\(\s*(["'`])((?:\\.|(?!\1)[^\\])*)\1/g;

const sha256 = (value) => createHash("sha256").update(value).digest("hex");
const byPath = (a, b) => (a.spec < b.spec ? -1 : a.spec > b.spec ? 1 : 0);

/**
 * Reads `// @covers <glob>[, <glob>]` and `// @area <name>` from the leading comment
 * lines of a spec, and the `@smoke` / `@critical` tags from test titles.
 */
export function parseSpecHeader(source) {
  const covers = [];
  let area = "";
  for (const line of source.split(/\r?\n/)) {
    const text = line.trim();
    if (text === "") continue;
    if (!text.startsWith("//")) break;
    const coversMatch = /^\/\/\s*@covers\s+(.+)$/.exec(text);
    if (coversMatch) {
      for (const glob of coversMatch[1].split(",")) {
        const g = glob.trim();
        if (g !== "") covers.push(g);
      }
      continue;
    }
    const areaMatch = /^\/\/\s*@area\s+(\S+)/.exec(text);
    if (areaMatch && area === "") area = areaMatch[1];
  }

  const found = new Set();
  for (const match of source.matchAll(TITLE_CALL)) {
    for (const tag of TAGS) if (match[2].includes(tag)) found.add(tag);
  }
  return { covers, area, tags: [...found].sort() };
}

/** sha256 hex over specs sorted by path, each as `path\0sha256(content)\n`. */
export function computeSpecsHash(specs) {
  const hash = createHash("sha256");
  for (const { spec, content } of [...specs].sort(byPath)) {
    hash.update(`${spec}\0${sha256(content)}\n`);
  }
  return hash.digest("hex");
}

export function buildCatalog(specs, ignore) {
  const entries = [...specs].sort(byPath).map(({ spec, content }) => {
    const { covers, area, tags } = parseSpecHeader(content);
    return { spec, area, tags, covers };
  });
  return { version: 1, specsHash: computeSpecsHash(specs), ignore: [...ignore], entries };
}

function sortKeys(value) {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((key) => [key, sortKeys(value[key])]),
    );
  }
  return value;
}

/** The on-disk form: sorted keys, two-space indent, trailing newline. */
export function serializeCatalog(catalog) {
  return `${JSON.stringify(sortKeys(catalog), null, 2)}\n`;
}
