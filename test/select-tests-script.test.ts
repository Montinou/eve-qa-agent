import { execFileSync, spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterAll, describe, expect, it, vi } from "vitest";
import type { Catalog } from "../agent/lib/types";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPT = join(ROOT, "scripts", "select-tests.mjs");
const SECRET_TOKEN = "oidc-secret-token-4f9a1c";

type Selection = { mode: "subset" | "all" | "none"; specs: string[]; reasons: string[]; confidence: number };
type FakeClientOptions = { baseUrl: string; auth: { bearer: string } };
type SelectionModule = {
  runSelection(o: Record<string, unknown>): Promise<Selection>;
  clientModuleUrl(): string;
};
type CatalogLib = {
  buildCatalog(specs: Array<{ spec: string; content: string }>, ignore: string[]): Catalog;
  serializeCatalog(catalog: Catalog): string;
};

const loadScript = (): Promise<SelectionModule> => import(pathToFileURL(SCRIPT).href);
const loadCatalogLib = (): Promise<CatalogLib> => import(pathToFileURL(join(ROOT, "scripts", "catalog-lib.mjs")).href);

const catalog: Catalog = {
  version: 1,
  specsHash: "hash-a",
  ignore: ["**/*.md"],
  entries: [
    { spec: "tests/auth.spec.ts", area: "auth", tags: [], covers: ["src/auth/**"] },
    { spec: "tests/cart.spec.ts", area: "cart", tags: [], covers: ["src/cart/**"] },
  ],
};
const ALL_SPECS = ["tests/auth.spec.ts", "tests/cart.spec.ts"];
const subsetReply = (specs: string[], confidence = 0.9) => ({ mode: "subset", specs, reasons: ["shared helper"], confidence });

type Seams = {
  tokenCalls: string[];
  clientOptions: FakeClientOptions[];
  messages: string[];
  loadCore: () => Promise<{ getIDToken(aud: string): Promise<string> }>;
  loadClient: () => Promise<{ Client: new (o: FakeClientOptions) => unknown }>;
};

/** Fake eve/client and @actions/core that record what they were given. */
function seams(reply: () => Promise<unknown> | unknown, token: () => Promise<string> | string = () => SECRET_TOKEN): Seams {
  const recorded: Seams = {
    tokenCalls: [],
    clientOptions: [],
    messages: [],
    loadCore: async () => ({
      getIDToken: async (aud: string) => {
        recorded.tokenCalls.push(aud);
        return token();
      },
    }),
    loadClient: async () => ({
      Client: class {
        sessions = {
          create: async (input: { message: string }) => {
            recorded.messages.push(input.message);
            return { delivery: { result: async () => ({ data: await reply() }) } };
          },
        };
        constructor(o: FakeClientOptions) {
          recorded.clientOptions.push(o);
        }
      },
    }),
  };
  return recorded;
}

const base = { catalog, currentSpecsHash: "hash-a", appRoot: ".", agentUrl: "https://agent.example.test", audience: "https://github.com/example", timeoutMs: 2000 };

describe("runSelection", () => {
  it("no agent call and no token request when every file is mapped", async () => {
    const { runSelection } = await loadScript();
    const s = seams(() => subsetReply(["tests/cart.spec.ts"]));
    const loadCore = vi.fn(s.loadCore);
    const loadClient = vi.fn(s.loadClient);
    const result = await runSelection({ ...base, files: ["src/auth/login.ts"], loadCore, loadClient });
    expect(result.mode).toBe("subset");
    expect(result.specs).toEqual(["tests/auth.spec.ts"]);
    expect(loadCore).not.toHaveBeenCalled();
    expect(loadClient).not.toHaveBeenCalled();
    expect(s.tokenCalls).toEqual([]);
  });

  it("agent called once with only the uncovered files and the OIDC token as bearer", async () => {
    const { runSelection } = await loadScript();
    const s = seams(() => subsetReply(["tests/cart.spec.ts"]));
    const result = await runSelection({ ...base, files: ["src/auth/login.ts", "src/shared/money.ts"], ...s });
    expect(s.messages).toHaveLength(1);
    expect(s.messages[0]).toContain("src/shared/money.ts");
    expect(s.messages[0]).not.toContain("src/auth/login.ts");
    expect(s.messages[0]).toContain("select_tests");
    expect(s.messages[0]).not.toContain("Ref:");
    expect(s.clientOptions).toEqual([{ baseUrl: "https://agent.example.test", auth: { bearer: SECRET_TOKEN } }]);
    expect(result.mode).toBe("subset");
    expect(result.specs).toEqual(["tests/auth.spec.ts", "tests/cart.spec.ts"]);
  });

  it("passes the head sha as `Ref: <sha>` so select_tests reads the catalog at the PR head", async () => {
    const { runSelection } = await loadScript();
    const s = seams(() => subsetReply(["tests/cart.spec.ts"]));
    await runSelection({ ...base, ref: "0123abcd0123abcd0123abcd0123abcd0123abcd", files: ["src/shared/money.ts"], ...s });
    expect(s.messages).toHaveLength(1);
    expect(s.messages[0].split("\n")).toContain("Ref: 0123abcd0123abcd0123abcd0123abcd0123abcd");
  });

  it("getIDToken receives exactly the audience input", async () => {
    const { runSelection } = await loadScript();
    const s = seams(() => subsetReply(["tests/cart.spec.ts"]));
    await runSelection({ ...base, audience: "https://github.com/some-owner", files: ["src/shared/money.ts"], ...s });
    expect(s.tokenCalls).toEqual(["https://github.com/some-owner"]);
  });

  it("getIDToken throwing (no id-token permission, fork PR) gives mode all", async () => {
    const { runSelection } = await loadScript();
    const s = seams(() => subsetReply(["tests/cart.spec.ts"]), () => {
      throw new Error("Unable to get ACTIONS_ID_TOKEN_REQUEST_URL env variable");
    });
    const result = await runSelection({ ...base, files: ["src/shared/money.ts"], ...s });
    expect(result.mode).toBe("all");
    expect(result.specs).toEqual(ALL_SPECS);
    expect(s.messages).toEqual([]);
  });

  it("agent throws gives mode all", async () => {
    const { runSelection } = await loadScript();
    const s = seams(() => {
      throw new Error("503");
    });
    const result = await runSelection({ ...base, files: ["src/shared/money.ts"], ...s });
    expect(result.mode).toBe("all");
    expect(result.specs).toEqual(ALL_SPECS);
  });

  it("agent never resolves gives mode all after timeoutMs", async () => {
    const { runSelection } = await loadScript();
    const s = seams(() => new Promise(() => {}));
    const started = Date.now();
    const result = await runSelection({ ...base, timeoutMs: 50, files: ["src/shared/money.ts"], ...s });
    expect(result.mode).toBe("all");
    expect(Date.now() - started).toBeLessThan(1500);
  });

  it("an unparsable or non-subset reply gives mode all", async () => {
    const { runSelection } = await loadScript();
    for (const reply of ["not json", { mode: "subset" }, { ...subsetReply([]), mode: "none" }, undefined]) {
      const s = seams(() => reply);
      const result = await runSelection({ ...base, files: ["src/shared/money.ts"], ...s });
      expect(result.mode).toBe("all");
    }
  });

  it("missing QA_AGENT_URL gives mode all when files are uncovered", async () => {
    const { runSelection } = await loadScript();
    const s = seams(() => subsetReply(["tests/cart.spec.ts"]));
    const result = await runSelection({ ...base, agentUrl: undefined, files: ["src/shared/money.ts"], ...s });
    expect(result.mode).toBe("all");
    expect(s.tokenCalls).toEqual([]);
  });

  it("a missing audience gives mode all without requesting a token", async () => {
    const { runSelection } = await loadScript();
    const s = seams(() => subsetReply(["tests/cart.spec.ts"]));
    const result = await runSelection({ ...base, audience: undefined, files: ["src/shared/money.ts"], ...s });
    expect(result.mode).toBe("all");
    expect(s.tokenCalls).toEqual([]);
  });

  it("an empty token gives mode all", async () => {
    const { runSelection } = await loadScript();
    const s = seams(() => subsetReply(["tests/cart.spec.ts"]), () => "");
    const result = await runSelection({ ...base, files: ["src/shared/money.ts"], ...s });
    expect(result.mode).toBe("all");
    expect(s.messages).toEqual([]);
  });

  it("empty diff gives mode none", async () => {
    const { runSelection } = await loadScript();
    const result = await runSelection({ ...base, files: [] });
    expect(result).toMatchObject({ mode: "none", specs: [] });
  });

  it("a docs-only diff gives none", async () => {
    const { runSelection } = await loadScript();
    const s = seams(() => subsetReply([]));
    const result = await runSelection({ ...base, files: ["docs/guide.txt", "README.md"], ...s });
    expect(result).toMatchObject({ mode: "none", specs: [] });
    expect(s.tokenCalls).toEqual([]);
  });

  it("loadClient or loadCore rejecting (module not found) gives mode all", async () => {
    const { runSelection } = await loadScript();
    const ok = seams(() => subsetReply(["tests/cart.spec.ts"]));
    const missing = async () => {
      throw Object.assign(new Error("Cannot find package"), { code: "ERR_MODULE_NOT_FOUND" });
    };
    const noClient = await runSelection({ ...base, files: ["src/shared/money.ts"], loadCore: ok.loadCore, loadClient: missing });
    expect(noClient.mode).toBe("all");
    const noCore = await runSelection({ ...base, files: ["src/shared/money.ts"], loadCore: missing, loadClient: ok.loadClient });
    expect(noCore.mode).toBe("all");
    expect(ok.messages).toEqual([]);
  });

  it("stale catalog hash gives all", async () => {
    const { runSelection } = await loadScript();
    const s = seams(() => subsetReply(["tests/cart.spec.ts"]));
    const result = await runSelection({ ...base, currentSpecsHash: "hash-b", files: ["src/auth/login.ts", "src/shared/money.ts"], ...s });
    expect(result.mode).toBe("all");
    expect(result.specs).toEqual(ALL_SPECS);
    expect(s.tokenCalls).toEqual([]);
  });

  it("a custom callAgent replaces the default transport", async () => {
    const { runSelection } = await loadScript();
    const callAgent = vi.fn(async (uncovered: string[]) => {
      void uncovered;
      return subsetReply(["tests/cart.spec.ts"]);
    });
    const result = await runSelection({ ...base, agentUrl: undefined, files: ["src/shared/money.ts"], callAgent });
    expect(callAgent).toHaveBeenCalledOnce();
    expect(callAgent).toHaveBeenCalledWith(["src/shared/money.ts"]);
    expect(result).toMatchObject({ mode: "subset", specs: ["tests/cart.spec.ts"] });
  });
});

describe("clientModuleUrl", () => {
  it("with cwd in an unrelated temp directory, resolves under the script's own checkout", async () => {
    const elsewhere = mkdtempSync(join(tmpdir(), "select-cwd-"));
    const previous = process.cwd();
    process.chdir(elsewhere);
    try {
      const { clientModuleUrl } = await loadScript();
      const url = clientModuleUrl();
      expect(url.startsWith("file://")).toBe(true);
      expect(fileURLToPath(url).startsWith(join(ROOT, "node_modules", "eve") + "/")).toBe(true);
    } finally {
      process.chdir(previous);
      rmSync(elsewhere, { recursive: true, force: true });
    }
  });
});

const tempDirs: string[] = [];
afterAll(() => {
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
});
const tempDir = (prefix: string): string => {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
};

const GIT_ENV = {
  ...process.env,
  GIT_AUTHOR_NAME: "t",
  GIT_AUTHOR_EMAIL: "t@example.test",
  GIT_COMMITTER_NAME: "t",
  GIT_COMMITTER_EMAIL: "t@example.test",
};
const git = (cwd: string, ...args: string[]): string =>
  execFileSync("git", args, { cwd, env: GIT_ENV, encoding: "utf8" }).trim();
const put = (dir: string, path: string, content: string): void => {
  mkdirSync(dirname(join(dir, path)), { recursive: true });
  writeFileSync(join(dir, path), content);
};

/** A temp git repo with an app under `app/`, a committed catalog and one base commit. */
async function makeRepo(): Promise<string> {
  const dir = tempDir("select-repo-");
  git(dir, "init", "-q", "-b", "main");
  const specs = [
    { spec: "tests/auth.spec.ts", content: "// @covers src/auth/**\n// @area auth\n" },
    { spec: "tests/cart.spec.ts", content: "// @covers src/cart/**\n// @area cart\n" },
  ];
  for (const { spec, content } of specs) put(dir, `app/${spec}`, content);
  const lib = await loadCatalogLib();
  put(dir, "app/tests/catalog.json", lib.serializeCatalog(lib.buildCatalog(specs, ["**/*.md"])));
  put(dir, "app/src/auth/login.ts", "export const a = 1;\n");
  put(dir, "app/src/cart/cart.ts", "export const c = 1;\n");
  put(dir, "app/src/shared/money.ts", "export const m = 1;\n");
  put(dir, "docs/guide.txt", "docs\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "base");
  return dir;
}

const CLI_ARGS = ["--app-root", "app", "--catalog", "app/tests/catalog.json", "--specs-dir", "app/tests"];

function runCli(cwd: string, base: string, extraEnv: Record<string, string> = {}, script = SCRIPT) {
  const out = join(tempDir("select-out-"), "github-output");
  writeFileSync(out, "");
  const env: Record<string, string> = { ...(process.env as Record<string, string>) };
  for (const key of ["QA_AGENT_URL", "QA_AGENT_CI_AUDIENCE", "GITHUB_OUTPUT"]) delete env[key];
  const proc = spawnSync(process.execPath, [script, "--base", base, "--head", "HEAD", ...CLI_ARGS], {
    cwd,
    env: { ...env, GITHUB_OUTPUT: out, ...extraEnv },
    encoding: "utf8",
  });
  return { ...proc, output: readFileSync(out, "utf8") };
}

describe("CLI", () => {
  it("writes exactly mode= and specs= lines for a mapped change", async () => {
    const dir = await makeRepo();
    const before = git(dir, "rev-parse", "HEAD");
    put(dir, "app/src/auth/login.ts", "export const a = 2;\n");
    put(dir, "app/src/cart/cart.ts", "export const c = 2;\n");
    git(dir, "commit", "-q", "-am", "change");
    const run = runCli(dir, before);
    expect(run.status).toBe(0);
    expect(run.output).toBe("mode=subset\nspecs=tests/auth.spec.ts tests/cart.spec.ts\n");
  });

  it("a deleted file is matched", async () => {
    const dir = await makeRepo();
    const before = git(dir, "rev-parse", "HEAD");
    git(dir, "rm", "-q", "app/src/auth/login.ts");
    git(dir, "commit", "-q", "-m", "delete");
    expect(runCli(dir, before).output).toBe("mode=subset\nspecs=tests/auth.spec.ts\n");
  });

  it("both sides of a rename are matched", async () => {
    const dir = await makeRepo();
    const before = git(dir, "rev-parse", "HEAD");
    git(dir, "mv", "app/src/auth/login.ts", "app/src/cart/login.ts");
    git(dir, "commit", "-q", "-m", "rename");
    expect(runCli(dir, before).output).toBe("mode=subset\nspecs=tests/auth.spec.ts tests/cart.spec.ts\n");
  });

  it("a docs-only diff prints mode none and an empty specs line", async () => {
    const dir = await makeRepo();
    const before = git(dir, "rev-parse", "HEAD");
    put(dir, "docs/guide.txt", "changed\n");
    put(dir, "app/NOTES.md", "changed\n");
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", "docs");
    expect(runCli(dir, before).output).toBe("mode=none\nspecs=\n");
  });

  it("an empty diff prints mode none", async () => {
    const dir = await makeRepo();
    expect(runCli(dir, "HEAD").output).toBe("mode=none\nspecs=\n");
  });

  it("an uncovered file without QA_AGENT_URL prints mode all with every spec", async () => {
    const dir = await makeRepo();
    const before = git(dir, "rev-parse", "HEAD");
    put(dir, "app/src/shared/money.ts", "export const m = 2;\n");
    git(dir, "commit", "-q", "-am", "shared");
    const run = runCli(dir, before);
    expect(run.status).toBe(0);
    expect(run.output).toBe("mode=all\nspecs=tests/auth.spec.ts tests/cart.spec.ts\n");
  });

  it("a stale catalog prints mode all", async () => {
    const dir = await makeRepo();
    const before = git(dir, "rev-parse", "HEAD");
    put(dir, "app/tests/auth.spec.ts", "// @covers src/auth/**\n// @area auth\n// edited\n");
    put(dir, "app/src/auth/login.ts", "export const a = 3;\n");
    git(dir, "commit", "-q", "-am", "stale");
    expect(runCli(dir, before).output).toBe("mode=all\nspecs=tests/auth.spec.ts tests/cart.spec.ts\n");
  });

  it("an unreadable base still prints mode all", async () => {
    const dir = await makeRepo();
    const run = runCli(dir, "no-such-ref");
    expect(run.status).toBe(0);
    expect(run.output.split("\n")[0]).toBe("mode=all");
  });
});

/** The script, its sibling library and the selection library copied into a tree of their own. */
function copyTree(): string {
  const tree = tempDir("select-tree-");
  mkdirSync(join(tree, "scripts"), { recursive: true });
  mkdirSync(join(tree, "agent", "lib"), { recursive: true });
  cpSync(SCRIPT, join(tree, "scripts", "select-tests.mjs"));
  cpSync(join(ROOT, "scripts", "catalog-lib.mjs"), join(tree, "scripts", "catalog-lib.mjs"));
  cpSync(join(ROOT, "agent", "lib", "selection.ts"), join(tree, "agent", "lib", "selection.ts"));
  cpSync(join(ROOT, "agent", "lib", "types.ts"), join(tree, "agent", "lib", "types.ts"));
  writeFileSync(join(tree, "package.json"), '{ "type": "module" }\n');
  return tree;
}

describe("CLI in a copied tree", () => {
  it("the CLI copied into a temp tree with no node_modules prints mode=all when a file is uncovered", async () => {
    const dir = await makeRepo();
    const before = git(dir, "rev-parse", "HEAD");
    put(dir, "app/src/shared/money.ts", "export const m = 2;\n");
    git(dir, "commit", "-q", "-am", "shared");
    const tree = copyTree();
    expect(existsSync(join(tree, "node_modules"))).toBe(false);
    const run = runCli(dir, before, { QA_AGENT_URL: "https://agent.example.test", QA_AGENT_CI_AUDIENCE: "https://github.com/example" }, join(tree, "scripts", "select-tests.mjs"));
    expect(run.status).toBe(0);
    expect(run.output).toBe("mode=all\nspecs=tests/auth.spec.ts tests/cart.spec.ts\n");
    expect(run.stderr).toContain("@actions/core could not be imported");
  });

  it("the OIDC token is never printed to stdout, stderr or the output file", async () => {
    const dir = await makeRepo();
    const before = git(dir, "rev-parse", "HEAD");
    put(dir, "app/src/shared/money.ts", "export const m = 2;\n");
    git(dir, "commit", "-q", "-am", "shared");
    const tree = copyTree();
    const modules = join(tree, "node_modules");
    mkdirSync(join(modules, "@actions", "core"), { recursive: true });
    mkdirSync(join(modules, "eve"), { recursive: true });
    symlinkSync(join(ROOT, "node_modules", "zod"), join(modules, "zod"), "dir");
    writeFileSync(join(modules, "@actions", "core", "package.json"), JSON.stringify({ name: "@actions/core", type: "module", exports: "./index.js" }));
    writeFileSync(join(modules, "@actions", "core", "index.js"), `export const getIDToken = async () => "${SECRET_TOKEN}";\n`);
    writeFileSync(join(modules, "eve", "package.json"), JSON.stringify({ name: "eve", type: "module", exports: { "./client": "./client.js" } }));
    // The fake client fails with the bearer in its message, as a careless transport error could.
    writeFileSync(
      join(modules, "eve", "client.js"),
      `export class Client { constructor(o) { this.o = o; this.sessions = { create: async () => { throw new Error("denied for " + this.o.auth.bearer); } }; } }\n`,
    );
    const run = runCli(dir, before, { QA_AGENT_URL: "https://agent.example.test", QA_AGENT_CI_AUDIENCE: "https://github.com/example" }, join(tree, "scripts", "select-tests.mjs"));
    expect(run.status).toBe(0);
    expect(run.output).toBe("mode=all\nspecs=tests/auth.spec.ts tests/cart.spec.ts\n");
    expect(run.stderr).toContain("agent call failed");
    expect(run.stdout).not.toContain(SECRET_TOKEN);
    expect(run.stderr).not.toContain(SECRET_TOKEN);
    expect(run.output).not.toContain(SECRET_TOKEN);
  });
});

describe("action.yml", () => {
  const readAction = (): string => readFileSync(join(ROOT, "action", "select-tests", "action.yml"), "utf8");
  const inputNames = (action: string): string[] => {
    const block = action.match(/^inputs:\n((?:[ \t]+.*\n|\n)*)/m);
    return [...(block?.[1] ?? "").matchAll(/^ {2}([A-Za-z_-]+):/gm)].map((m) => m[1]);
  };

  it("has no secrets context, no install input, and runs npm ci --omit=dev with working-directory github.action_path/../..", () => {
    const action = readAction();
    expect(action).not.toMatch(/\bsecrets\b/);
    expect(inputNames(action)).toEqual(["base", "head", "app-root", "catalog", "QA_AGENT_URL", "QA_AGENT_CI_AUDIENCE"]);
    expect(inputNames(action)).not.toContain("install");
    expect(action).toMatch(/working-directory: \$\{\{ github\.action_path \}\}\/\.\.\/\.\.\n\s+run: npm ci --omit=dev/);
    expect(action).toContain("node ${{ github.action_path }}/../../scripts/select-tests.mjs");
    expect(action).toMatch(/node-version: "?24"?/);
  });

  it("defaults app-root and catalog to the demo app and exposes mode and specs outputs", () => {
    const action = readAction();
    expect(action).toContain("default: examples/demo-app\n");
    expect(action).toContain("default: examples/demo-app/tests/catalog.json");
    expect(action).toMatch(/^outputs:\n(?:.*\n)*?\s{2}mode:/m);
    expect(action).toMatch(/^\s{2}specs:/m);
  });

  it("passes the URL and audience through env, not inline in the command", () => {
    const action = readAction();
    expect(action).toMatch(/QA_AGENT_URL: \$\{\{ inputs\.QA_AGENT_URL \}\}/);
    expect(action).toMatch(/QA_AGENT_CI_AUDIENCE: \$\{\{ inputs\.QA_AGENT_CI_AUDIENCE \}\}/);
    const runLines = action.split("\n").filter((line) => /^\s+run:/.test(line));
    expect(runLines.filter((line) => line.includes("${{ inputs."))).toEqual([]);
  });
});
