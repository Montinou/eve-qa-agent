#!/usr/bin/env node
// Selects the Playwright specs to run for a change.
// Usage: node scripts/select-tests.mjs --base <ref> --head <ref> [--app-root <dir>] [--catalog <file>] [--specs-dir <dir>]
// Appends `mode=<subset|all|none>` and `specs=<space-separated app-relative spec paths>` to $GITHUB_OUTPUT.
// Files that no spec covers go to the QA agent, authenticated with a GitHub Actions OIDC token. Every
// failure on that path (and any other error) falls back to mode=all: a broken selection never skips tests.
import { execFileSync } from "node:child_process";
import { appendFileSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { computeSpecsHash } from "./catalog-lib.mjs";
import { applyGuardRails, matchFiles } from "../agent/lib/selection.ts";

const DEFAULT_APP_ROOT = "examples/demo-app";
const DEFAULT_CATALOG = "examples/demo-app/tests/catalog.json";
const DEFAULT_TIMEOUT_MS = 120_000;

// What the agent must return for the uncovered files, the JSON form of the Selection schema.
const SELECTION_OUTPUT_SCHEMA = {
  type: "object",
  properties: {
    mode: { type: "string", enum: ["subset", "all", "none"] },
    specs: { type: "array", items: { type: "string" } },
    reasons: { type: "array", items: { type: "string" } },
    confidence: { type: "number", minimum: 0, maximum: 1 },
  },
  required: ["mode", "specs", "reasons", "confidence"],
};

/** An error whose message is safe to log: it never carries a token or a transport message. */
class SafeError extends Error {}

/** The eve client module, resolved from this script's own checkout and never from the working directory. */
export function clientModuleUrl() {
  return import.meta.resolve("eve/client");
}

function withTimeout(promise, timeoutMs) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new SafeError(`no agent reply within ${timeoutMs} ms`)), timeoutMs);
    timer.unref?.();
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

function buildPrompt(uncovered, appRoot, ref) {
  return [
    "These changed files are not covered by any spec in the test catalog.",
    "Call the select_tests tool for them (pass the Ref line as its ref input, when there is one) and reply with its Selection result.",
    `App root: ${appRoot}`,
    // The tool reads the catalog at this ref; without it the default branch's catalog would be used.
    ...(ref ? [`Ref: ${ref}`] : []),
    `Uncovered files (JSON): ${JSON.stringify(uncovered)}`,
  ].join("\n");
}

/** The default transport: a fresh OIDC token is the client's bearer; both modules are loaded lazily. */
function agentCaller(o) {
  const loadClient = o.loadClient ?? (() => import(clientModuleUrl()));
  const loadCore = o.loadCore ?? (() => import("@actions/core"));
  return async (uncovered) => {
    if (!o.agentUrl) throw new SafeError("QA_AGENT_URL is not set");
    if (!o.audience) throw new SafeError("QA_AGENT_CI_AUDIENCE is not set");
    let core;
    try {
      core = await loadCore();
    } catch {
      throw new SafeError("@actions/core could not be imported");
    }
    let token;
    try {
      token = await core.getIDToken(o.audience);
    } catch {
      throw new SafeError("no OIDC token (fork pull request or missing id-token permission)");
    }
    if (typeof token !== "string" || token.trim() === "") throw new SafeError("empty OIDC token");
    let eve;
    try {
      eve = await loadClient();
    } catch {
      throw new SafeError("eve/client could not be imported");
    }
    const client = new eve.Client({ baseUrl: o.agentUrl, auth: { bearer: token } });
    const { delivery } = await client.sessions.create({
      message: buildPrompt(uncovered, o.appRoot, o.ref),
      outputSchema: SELECTION_OUTPUT_SCHEMA,
    });
    return (await delivery.result()).data;
  };
}

async function parseReply(reply) {
  let value = reply;
  if (typeof value === "string") {
    try {
      value = JSON.parse(value);
    } catch {
      throw new SafeError("agent reply is not JSON");
    }
  }
  const { SelectionSchema } = await import("../agent/lib/types.ts");
  const parsed = SelectionSchema.safeParse(value);
  if (!parsed.success) throw new SafeError("agent reply does not match the Selection schema");
  if (parsed.data.mode !== "subset") throw new SafeError(`agent replied mode ${parsed.data.mode}`);
  const { specs, reasons, confidence } = parsed.data;
  return { specs, reasons, confidence };
}

/**
 * Maps the changed files to specs. The agent is asked only about files that no spec covers; its
 * proposal then passes through the same guard rails as every other selection.
 */
export async function runSelection(o) {
  const { files, catalog, currentSpecsHash, appRoot, timeoutMs } = o;
  const rails = { currentSpecsHash, appRoot };
  const baseline = applyGuardRails(catalog, files, undefined, rails);
  const { uncovered } = matchFiles(catalog, files, appRoot);
  const stale = currentSpecsHash !== undefined && currentSpecsHash !== catalog.specsHash;
  if (uncovered.length === 0 || stale) return baseline;

  let proposal;
  try {
    const callAgent = o.callAgent ?? agentCaller(o);
    proposal = await parseReply(await withTimeout(callAgent(uncovered), timeoutMs));
  } catch (error) {
    const reason = error instanceof SafeError ? error.message : "agent call failed";
    return { ...baseline, reasons: [`fallback: ${reason}`] };
  }
  return applyGuardRails(catalog, files, proposal, rails);
}

function parseArgs(argv) {
  const flags = new Set(["base", "head", "app-root", "catalog", "specs-dir"]);
  const args = {};
  for (let i = 0; i < argv.length; i += 2) {
    const name = argv[i]?.startsWith("--") ? argv[i].slice(2) : undefined;
    if (name === undefined || !flags.has(name)) throw new Error(`unknown argument: ${argv[i]}`);
    if (argv[i + 1] === undefined) throw new Error(`--${name} needs a value`);
    args[name] = argv[i + 1];
  }
  for (const required of ["base", "head"]) if (args[required] === undefined) throw new Error(`--${required} is required`);
  return args;
}

function changedFiles(base, head) {
  const out = execFileSync("git", ["diff", "--name-only", "--no-renames", `${base}...${head}`], {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  return out.split("\n").filter((line) => line !== "");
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

/** Spec hash the way build-catalog computes it: app-relative paths, file contents. */
function currentHash(specsDir, appRoot) {
  const root = resolve(appRoot);
  return computeSpecsHash(
    findSpecs(resolve(specsDir)).map((file) => ({
      spec: relative(root, file).split("\\").join("/"),
      content: readFileSync(file, "utf8"),
    })),
  );
}

function writeOutputs(selection, env) {
  const lines = `mode=${selection.mode}\nspecs=${selection.specs.join(" ")}\n`;
  if (env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, lines);
  else process.stdout.write(lines);
}

async function main(argv, env) {
  const args = parseArgs(argv);
  const appRoot = args["app-root"] ?? DEFAULT_APP_ROOT;
  const catalogFile = args.catalog ?? DEFAULT_CATALOG;
  const specsDir = args["specs-dir"] ?? dirname(resolve(catalogFile));
  const timeoutMs = Number(env.QA_AGENT_TIMEOUT_MS) > 0 ? Number(env.QA_AGENT_TIMEOUT_MS) : DEFAULT_TIMEOUT_MS;

  let catalog;
  let selection;
  try {
    catalog = JSON.parse(readFileSync(catalogFile, "utf8"));
    selection = await runSelection({
      files: changedFiles(args.base, args.head),
      catalog,
      currentSpecsHash: currentHash(specsDir, appRoot),
      appRoot,
      ref: args.head,
      agentUrl: env.QA_AGENT_URL,
      audience: env.QA_AGENT_CI_AUDIENCE,
      timeoutMs,
    });
  } catch (error) {
    process.stderr.write(`select-tests: ${error instanceof Error ? error.constructor.name : "error"}, running every spec\n`);
    const specs = Array.isArray(catalog?.entries) ? [...new Set(catalog.entries.map((entry) => entry.spec))].sort() : [];
    selection = { mode: "all", specs, reasons: ["fallback: selection failed"], confidence: 0 };
  }
  writeOutputs(selection, env);
  process.stderr.write(`select-tests: mode=${selection.mode} specs=${selection.specs.length} (${selection.reasons[0] ?? ""})\n`);
}

const isMain = process.argv[1] !== undefined && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
if (isMain) {
  try {
    await main(process.argv.slice(2), process.env);
    // A hung transport must not keep the step alive once the outputs are written.
    process.exit(0);
  } catch (error) {
    process.stderr.write(`select-tests: ${error instanceof Error ? error.message : "failed"}\n`);
    process.exit(2);
  }
}
