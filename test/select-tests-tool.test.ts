import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { authorize, loadCatalog } from "../agent/tools/select_tests";
import { ciPrincipal, githubRequester, localDevCaller } from "../evals/lib/identities";

const CI_REPO = "acme/shop";

// Fixture port directory: permissions say every login is a reader, and the catalog file sits at the
// default catalog path under files/ (the fixture port reads repository paths from there).
function fixtureDir(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), "qa-select-tests-"));
  writeFileSync(join(dir, "issues.json"), "[]");
  writeFileSync(join(dir, "permissions.json"), JSON.stringify({ default: "read" }));
  for (const [path, body] of Object.entries(files)) {
    const target = join(dir, "files", path);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, body);
  }
  return dir;
}

const CATALOG_PATH = "examples/demo-app/tests/catalog.json";

const VALID_CATALOG = {
  version: 1,
  specsHash: "abc123",
  ignore: [],
  entries: [{ spec: "checkout.spec.ts", area: "checkout", tags: ["@smoke"], covers: ["src/checkout/**"] }],
};

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("select_tests tool steps", () => {
  it("authorize refuses a reader before loadCatalog runs", async () => {
    vi.stubEnv("QA_AGENT_FIXTURES", fixtureDir({ [CATALOG_PATH]: JSON.stringify(VALID_CATALOG) }));
    vi.stubEnv("QA_AGENT_CI_REPOSITORY", CI_REPO);
    await expect(authorize(githubRequester("reader"))).resolves.toEqual({ ok: false, error: "not allowed" });
    await expect(authorize(null)).resolves.toEqual({ ok: false, error: "not allowed" });
  });

  it("authorize passes the CI principal and local-dev", async () => {
    vi.stubEnv("QA_AGENT_FIXTURES", fixtureDir({}));
    vi.stubEnv("QA_AGENT_CI_REPOSITORY", CI_REPO);
    await expect(authorize(ciPrincipal({ ciRepository: CI_REPO }))).resolves.toEqual({ ok: true, via: "ci" });
    await expect(authorize(localDevCaller())).resolves.toEqual({ ok: true, via: "local" });
  });

  it("loadCatalog returns ok false for a missing catalog and for a catalog that fails CatalogSchema", async () => {
    vi.stubEnv("QA_AGENT_FIXTURES", fixtureDir({}));
    const missing = await loadCatalog(undefined);
    expect(missing.ok).toBe(false);

    vi.stubEnv("QA_AGENT_FIXTURES", fixtureDir({ [CATALOG_PATH]: JSON.stringify({ version: "one" }) }));
    const invalid = await loadCatalog(undefined);
    expect(invalid.ok).toBe(false);

    vi.stubEnv("QA_AGENT_FIXTURES", fixtureDir({ [CATALOG_PATH]: "{not json" }));
    const notJson = await loadCatalog(undefined);
    expect(notJson.ok).toBe(false);
  });

  it("loadCatalog returns the parsed catalog when the file satisfies CatalogSchema", async () => {
    vi.stubEnv("QA_AGENT_FIXTURES", fixtureDir({ [CATALOG_PATH]: JSON.stringify(VALID_CATALOG) }));
    const loaded = await loadCatalog("feat/x");
    expect(loaded).toEqual({ ok: true, catalog: VALID_CATALOG });
  });
});
