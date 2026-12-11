import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterAll, describe, expect, it } from "vitest";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPT = join(ROOT, "scripts", "leak-scan.mjs");
const WORKFLOW = join(ROOT, ".github", "workflows", "leak-scan.yml");
// Synthetic term only: the fixtures never carry a real client name, email or secret.
const TERM = "Zephyr-Term";

type Finding = { path: string; line: number };
type LeakScan = {
  scanText(path: string, text: string, denylist: string[]): Finding[];
  scanBuffer(path: string, buffer: Buffer, denylist: string[]): Finding[];
  parseDenylist(raw: string | undefined): string[];
  pathMatchesDenylist(path: string, denylist: string[]): boolean;
};

const loadScanner = (): Promise<LeakScan> => import(pathToFileURL(SCRIPT).href);

const tempDirs: string[] = [];
afterAll(() => {
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
});

/** A fresh git repository whose index holds exactly the given files. */
function gitRepo(files: Record<string, Buffer | string>): string {
  const dir = mkdtempSync(join(tmpdir(), "leak-scan-"));
  tempDirs.push(dir);
  for (const [rel, content] of Object.entries(files)) writeFileSync(join(dir, rel), content);
  execFileSync("git", ["init", "-q"], { cwd: dir });
  execFileSync("git", ["add", "-A"], { cwd: dir });
  return dir;
}

function runCli(cwd: string, denylist: string | undefined) {
  const env = { ...process.env };
  delete env.LEAK_DENYLIST;
  if (denylist !== undefined) env.LEAK_DENYLIST = denylist;
  return spawnSync(process.execPath, [SCRIPT], { cwd, env, encoding: "utf8" });
}

describe("leak scan", () => {
  it("finds a denylisted term case-insensitively and reports path and line", async () => {
    const { scanText } = await loadScanner();

    const findings = scanText("docs/notes.md", "first line\nthe zephyr-term is here\nlast", [TERM]);

    expect(findings).toEqual([{ path: "docs/notes.md", line: 2 }]);
  });

  it("the result never contains the matched text", async () => {
    const { scanText } = await loadScanner();

    const findings = scanText("docs/notes.md", "ZEPHYR-TERM on one line\n", [TERM]);

    expect(findings).toHaveLength(1);
    expect(JSON.stringify(findings).toLowerCase()).not.toContain("zephyr");
  });

  it("an empty denylist yields no findings", async () => {
    const { scanText } = await loadScanner();

    expect(scanText("docs/notes.md", "anything at all\n", [])).toEqual([]);
  });

  it("blank entries are ignored", async () => {
    const { scanText, parseDenylist } = await loadScanner();

    expect(scanText("docs/notes.md", "some text here\n", ["", "   "])).toEqual([]);
    expect(scanText("docs/notes.md", "some text here\n", ["", "text"])).toEqual([{ path: "docs/notes.md", line: 1 }]);
    expect(parseDenylist(" alpha, ,beta\n\n gamma ,")).toEqual(["alpha", "beta", "gamma"]);
  });

  it("binary files are skipped", async () => {
    const { scanBuffer } = await loadScanner();
    const payload = Buffer.from(TERM);

    expect(scanBuffer("image.bin", Buffer.concat([Buffer.from([0, 1, 2]), payload]), [TERM])).toEqual([]);
    expect(scanBuffer("notes.txt", payload, [TERM])).toEqual([{ path: "notes.txt", line: 1 }]);
  });

  it("the CLI exits 1 on a finding and prints no term", () => {
    const repo = gitRepo({
      "notes.md": "first\nsecond\nThe Zephyr-Term appears here\n",
      "image.bin": Buffer.concat([Buffer.from([0, 1, 2]), Buffer.from(TERM)]),
    });

    const result = runCli(repo, TERM);

    expect(result.status).toBe(1);
    expect(result.stdout).toContain("notes.md:3");
    expect(result.stdout).not.toContain("image.bin");
    expect(`${result.stdout}${result.stderr}`.toLowerCase()).not.toContain("zephyr");
  });

  it("the CLI exits 0 with a warning when the denylist is empty", () => {
    const repo = gitRepo({ "notes.md": `contains ${TERM} but nothing is denylisted\n` });

    const result = runCli(repo, "  \n ,");

    expect(result.status).toBe(0);
    expect(result.stderr).toMatch(/warning/i);
    expect(`${result.stdout}${result.stderr}`).not.toContain(TERM);
  });

  it("a tracked file name that matches the denylist is reported without the name or the term", () => {
    const repo = gitRepo({ "zephyr-term-notes.md": "nothing sensitive inside\n", "clean.md": "fine\n" });

    const result = runCli(repo, TERM);

    expect(result.status).toBe(1);
    expect(result.stdout).toContain("tracked file #2: path matches the denylist");
    expect(`${result.stdout}${result.stderr}`.toLowerCase()).not.toContain("zephyr");
    expect(result.stdout).not.toContain("notes.md");
    expect(result.stderr).toContain("1 finding");
  });

  it("a content finding in a file whose name matches the denylist withholds the name too", () => {
    const repo = gitRepo({ "zephyr-term.md": "first\nthe zephyr-term again\n" });

    const result = runCli(repo, TERM);

    expect(result.status).toBe(1);
    expect(result.stdout).toContain("tracked file #1:2");
    expect(`${result.stdout}${result.stderr}`.toLowerCase()).not.toContain("zephyr");
  });

  it("pathMatchesDenylist matches case-insensitively and ignores blank terms", async () => {
    const { pathMatchesDenylist } = await loadScanner();

    expect(pathMatchesDenylist("docs/Zephyr-Term/readme.md", [TERM])).toBe(true);
    expect(pathMatchesDenylist("docs/readme.md", [TERM])).toBe(false);
    expect(pathMatchesDenylist("docs/readme.md", ["", "  "])).toBe(false);
  });

  it("a tracked file that was deleted is reported as unreadable by path and fails the scan", () => {
    const repo = gitRepo({ "kept.md": "fine\n", "gone.md": "will be removed\n" });
    unlinkSync(join(repo, "gone.md"));

    const result = runCli(repo, TERM);

    expect(result.status).toBe(1);
    expect(result.stdout).toContain("gone.md: unreadable");
    expect(result.stderr).not.toMatch(/at .*\.mjs|node:internal|ENOENT/);
    expect(`${result.stdout}${result.stderr}`.toLowerCase()).not.toContain("zephyr");
  });

  it("a tracked submodule entry is reported as unreadable instead of crashing", () => {
    const repo = gitRepo({ "kept.md": "fine\n" });
    execFileSync("git", ["update-index", "--add", "--cacheinfo", "160000,1111111111111111111111111111111111111111,vendor/sub"], { cwd: repo });

    const result = runCli(repo, TERM);

    expect(result.status).toBe(1);
    expect(result.stdout).toContain("vendor/sub: unreadable");
    expect(result.stderr).not.toMatch(/at .*\.mjs|node:internal/);
  });

  it("an unreadable path that matches the denylist is withheld", () => {
    const repo = gitRepo({ "zephyr-term-gone.md": "x\n" });
    unlinkSync(join(repo, "zephyr-term-gone.md"));

    const result = runCli(repo, TERM);

    expect(result.status).toBe(1);
    expect(result.stdout).toContain("tracked file #1: unreadable");
    expect(`${result.stdout}${result.stderr}`.toLowerCase()).not.toContain("zephyr");
  });

  it("symlinks are skipped: a dangling one does not fail and a link to a clean file is not an error", () => {
    const dir = mkdtempSync(join(tmpdir(), "leak-scan-"));
    tempDirs.push(dir);
    writeFileSync(join(dir, "target.md"), "clean text\n");
    symlinkSync("missing-target.md", join(dir, "dangling.md"));
    symlinkSync("target.md", join(dir, "link.md"));
    execFileSync("git", ["init", "-q"], { cwd: dir });
    execFileSync("git", ["add", "-A"], { cwd: dir });

    const result = runCli(dir, TERM);

    expect(result.status).toBe(0);
    expect(result.stdout).toContain("leak scan: clean");
  });

  it("documents in the script header that a term containing a comma needs the newline form", () => {
    const header = readFileSync(SCRIPT, "utf8").split("\n").slice(0, 12).join("\n");

    expect(header).toMatch(/term that itself contains a comma/i);
    expect(header).toMatch(/newline/i);
  });
});

describe("leak scan workflow", () => {
  const workflow = readFileSync(WORKFLOW, "utf8");

  it("the real workflow has no violations", () => {
    expect(workflowViolations(workflow)).toEqual([]);
  });

  it("is named Leak scan and runs gitleaks with the repository config", () => {
    expect(workflow).toMatch(/^name: Leak scan\s*$/m);
    expect(workflow).toMatch(/gitleaks git [^\n]*--config \.gitleaks\.toml/);
  });

  const mutate = (from: string, to: string): string => {
    expect(workflow).toContain(from);
    return workflow.replace(from, to);
  };

  it("rejects a job-level permissions: write-all", () => {
    const mutated = mutate("    runs-on: ubuntu-latest\n", "    runs-on: ubuntu-latest\n    permissions: write-all\n");

    expect(workflowViolations(mutated)).toContainEqual(expect.stringMatching(/permissions/));
  });

  it("rejects an extra top-level permission", () => {
    const mutated = mutate("  contents: read\n", "  contents: read\n  id-token: write\n");

    expect(workflowViolations(mutated)).toContainEqual(expect.stringMatching(/permissions/));
  });

  it("rejects a second top-level permissions block", () => {
    const mutated = mutate("\njobs:\n", "\npermissions: write-all\n\njobs:\n");

    expect(workflowViolations(mutated).join("\n")).toMatch(/permissions|duplicate/);
  });

  it("rejects toJSON(secrets)", () => {
    const mutated = mutate(
      "          LEAK_DENYLIST: ${{ secrets.LEAK_DENYLIST }}\n",
      "          LEAK_DENYLIST: ${{ secrets.LEAK_DENYLIST }}\n          ALL: ${{ toJSON(secrets) }}\n",
    );

    expect(workflowViolations(mutated)).toContainEqual(expect.stringMatching(/secrets/));
  });

  it("rejects a push trigger without a main branch filter even when pull_request has one", () => {
    const mutated = mutate("  push:\n    branches: [main]\n  pull_request:\n", "  push:\n  pull_request:\n    branches: [main]\n");

    expect(workflowViolations(mutated)).toContainEqual(expect.stringMatching(/push/));
  });

  it("rejects a push branch filter other than main", () => {
    const mutated = mutate("    branches: [main]\n", "    branches: [main, dev]\n");

    expect(workflowViolations(mutated)).toContainEqual(expect.stringMatching(/push/));
  });

  it("rejects pull_request_target and any extra trigger", () => {
    const mutated = mutate("  pull_request:\n", "  pull_request_target:\n");

    const violations = workflowViolations(mutated).join("\n");
    expect(violations).toMatch(/pull_request_target/);
    expect(violations).toMatch(/triggers/);
  });

  it("rejects LEAK_DENYLIST at job level instead of a step env", () => {
    const mutated = mutate("        env:\n          LEAK_DENYLIST: ${{ secrets.LEAK_DENYLIST }}\n", "").replace(
      "    runs-on: ubuntu-latest\n",
      "    runs-on: ubuntu-latest\n    env:\n      LEAK_DENYLIST: ${{ secrets.LEAK_DENYLIST }}\n",
    );

    expect(workflowViolations(mutated)).toContainEqual(expect.stringMatching(/LEAK_DENYLIST/));
  });

  it("rejects LEAK_DENYLIST passed through with: or interpolated into run:", () => {
    const viaWith = mutate("        env:\n          LEAK_DENYLIST:", "        with:\n          LEAK_DENYLIST:");
    const viaRun = mutate("        run: node scripts/leak-scan.mjs", '        run: echo "${{ secrets.LEAK_DENYLIST }}"');

    expect(workflowViolations(viaWith)).toContainEqual(expect.stringMatching(/LEAK_DENYLIST/));
    expect(workflowViolations(viaRun)).toContainEqual(expect.stringMatching(/LEAK_DENYLIST|secrets/));
  });

  it("rejects the denylist being echoed from the environment in a run step", () => {
    const mutated = mutate("        run: node scripts/leak-scan.mjs", "        run: echo $LEAK_DENYLIST && node scripts/leak-scan.mjs");

    expect(workflowViolations(mutated)).toContainEqual(expect.stringMatching(/LEAK_DENYLIST/));
  });
});

describe("gitleaks configuration", () => {
  const config = readFileSync(join(ROOT, ".gitleaks.toml"), "utf8");
  const literals = (key: string): string[] => {
    const block = config.match(new RegExp(`^${key} = \\[([\\s\\S]*?)^\\]`, "m"));
    expect(block, `${key} array`).not.toBeNull();
    return [...block![1].matchAll(/'{3}(.*?)'{3}/g)].map((match) => match[1]);
  };

  it("extends the default ruleset", () => {
    expect(config).toMatch(/^\[extend\]\s*\nuseDefault = true\s*$/m);
  });

  it("has exactly one AND allowlist naming only the two fixture paths and their two values", () => {
    expect(config.match(/^\[\[allowlists\]\]/gm)).toHaveLength(1);
    expect(config.match(/^\[allowlist\]/gm)).toBeNull();
    expect(config).toMatch(/^condition = "AND"\s*$/m);
    expect(literals("paths")).toEqual(["^test/notify-port\\.test\\.ts$", "^test/secrets\\.test\\.ts$"]);
    expect(literals("regexes")).toHaveLength(2);
    for (const pattern of literals("regexes")) expect(pattern).toMatch(/^\^.*\$$/);
  });

  it("the allowlisted values match the fixtures they were written for, and nothing broader", () => {
    const token = readFileSync(join(ROOT, "test", "notify-port.test.ts"), "utf8").match(/xoxb-[\w-]+/)![0];
    const jwt = readFileSync(join(ROOT, "test", "secrets.test.ts"), "utf8").match(/eyJ[\w.]+/)![0];
    const [tokenPattern, jwtPattern] = literals("regexes").map((pattern) => new RegExp(pattern));

    expect(tokenPattern.test(token)).toBe(true);
    expect(jwtPattern.test(jwt)).toBe(true);
    expect(tokenPattern.test(`${token}x`)).toBe(false);
    expect(jwtPattern.test(`${jwt}.extra`)).toBe(false);
  });
});

// ---- structural workflow checks (no YAML dependency) ----

type YamlNode = string | YamlNode[] | { [key: string]: YamlNode };
type YamlMap = { [key: string]: YamlNode };

/** Parses the small YAML subset the workflow uses: maps, lists, flow lists, quoted scalars and `|` or `>` blocks. Throws on a duplicate key. */
function parseYaml(text: string): YamlNode {
  const lines = text.split("\n");
  let at = 0;
  const indentOf = (line: string) => line.length - line.trimStart().length;
  const skipBlank = () => {
    while (at < lines.length && (lines[at].trim() === "" || lines[at].trim().startsWith("#"))) at++;
  };
  const scalar = (raw: string): YamlNode => {
    const value = raw.trim();
    if (value.startsWith("[") && value.endsWith("]")) {
      return value
        .slice(1, -1)
        .split(",")
        .map((item) => item.trim().replace(/^["']|["']$/g, ""))
        .filter((item) => item !== "");
    }
    return value.replace(/^"(.*)"$/, "$1").replace(/^'(.*)'$/, "$1");
  };
  const blockScalar = (parentIndent: number): string => {
    const body: string[] = [];
    while (at < lines.length && (lines[at].trim() === "" || indentOf(lines[at]) > parentIndent)) body.push(lines[at++].trim());
    return body.join("\n").trim();
  };
  function parseBlock(): YamlNode {
    skipBlank();
    if (at >= lines.length) return "";
    const indent = indentOf(lines[at]);
    return lines[at].trim().startsWith("- ") ? parseList(indent) : parseMap(indent);
  }
  function parseList(indent: number): YamlNode[] {
    const items: YamlNode[] = [];
    for (skipBlank(); at < lines.length && indentOf(lines[at]) === indent && lines[at].trim().startsWith("- "); skipBlank()) {
      const rest = lines[at].trim().slice(2);
      if (/^[A-Za-z_][\w-]*:(\s|$)/.test(rest)) {
        lines[at] = `${" ".repeat(indent + 2)}${rest}`;
        items.push(parseMap(indent + 2));
      } else {
        at++;
        items.push(scalar(rest));
      }
    }
    return items;
  }
  function parseMap(indent: number): YamlMap {
    const map: YamlMap = {};
    for (skipBlank(); at < lines.length && indentOf(lines[at]) === indent && !lines[at].trim().startsWith("- "); skipBlank()) {
      const match = lines[at].trim().match(/^([^:]+):(?:\s+(.*))?$/);
      if (!match) throw new Error(`unparseable line: ${lines[at]}`);
      const key = match[1].trim();
      if (key in map) throw new Error(`duplicate key: ${key}`);
      const rest = (match[2] ?? "").trim();
      at++;
      if (rest === "|" || rest === ">" || rest === "|-" || rest === ">-") {
        map[key] = blockScalar(indent);
      } else if (rest !== "") {
        map[key] = scalar(rest);
      } else {
        skipBlank();
        const nextIndent = at < lines.length ? indentOf(lines[at]) : -1;
        const sameIndentList = nextIndent === indent && lines[at].trim().startsWith("- ");
        map[key] = nextIndent > indent || sameIndentList ? parseBlock() : "";
      }
    }
    return map;
  }
  return parseBlock();
}

const isMap = (node: YamlNode | undefined): node is YamlMap => typeof node === "object" && node !== null && !Array.isArray(node);

/** Paths to every `key` entry anywhere in the tree. */
function findKeys(node: YamlNode, key: string, path: string[] = []): string[][] {
  if (Array.isArray(node)) return node.flatMap((item, index) => findKeys(item, key, [...path, String(index)]));
  if (!isMap(node)) return [];
  return Object.entries(node).flatMap(([name, child]) => [...(name === key ? [[...path, name]] : []), ...findKeys(child, key, [...path, name])]);
}

/** Violations of the leak-scan workflow's security contract; empty when the workflow is as required. */
function workflowViolations(text: string): string[] {
  let doc: YamlNode;
  try {
    doc = parseYaml(text);
  } catch (error) {
    return [`workflow does not parse: ${(error as Error).message}`];
  }
  const violations: string[] = [];
  const root: YamlMap = isMap(doc) ? doc : {};

  const triggers: YamlMap = isMap(root.on) ? root.on : {};
  if (Object.keys(triggers).sort().join(",") !== "pull_request,push") violations.push("triggers must be exactly push and pull_request");
  if (text.includes("pull_request_target")) violations.push("pull_request_target must not appear");
  const push = triggers.push;
  if (!isMap(push) || JSON.stringify(push.branches) !== JSON.stringify(["main"])) violations.push("push must be filtered to branches: [main]");

  const permissionKeys = findKeys(doc, "permissions");
  if (permissionKeys.length !== 1 || permissionKeys[0].length !== 1) violations.push("permissions must appear exactly once, at the top level");
  if (JSON.stringify(root.permissions) !== JSON.stringify({ contents: "read" })) violations.push("permissions must be exactly contents: read");

  if ((text.match(/\bsecrets\b/g) ?? []).length !== 1) violations.push("the word secrets must appear exactly once");
  if ((text.match(/LEAK_DENYLIST/g) ?? []).length !== 2) violations.push("LEAK_DENYLIST must appear exactly twice (env key and secret name)");
  const bound = findKeys(doc, "env").filter((path) => {
    let node: YamlNode = doc;
    for (const part of path) node = Array.isArray(node) ? node[Number(part)] : (node as YamlMap)[part];
    return isMap(node) && node.LEAK_DENYLIST === "${{ secrets.LEAK_DENYLIST }}";
  });
  const isStepEnv = (path: string[]) => path.length === 5 && path[0] === "jobs" && path[2] === "steps" && path[4] === "env";
  if (bound.length !== 1 || !isStepEnv(bound[0])) violations.push("LEAK_DENYLIST must be bound exactly once, as secrets.LEAK_DENYLIST under a step's env");
  return violations;
}
