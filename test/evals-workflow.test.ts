import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const workflow = readFileSync(
  new URL("../.github/workflows/evals.yml", import.meta.url),
  "utf8",
);
const packageJson = readFileSync(
  new URL("../package.json", import.meta.url),
  "utf8",
);

// Step items sit at six spaces under `steps:`; each chunk runs to the next item.
const steps = workflow.split(/^ {6}- /m).slice(1);
const evalStep = steps.find((step) => step.includes("npm run eval"));

// Indentation-aware reader for the block YAML this workflow uses. Each line records the
// chain of mapping keys and list items above it (`frames`), so a rule can ask which key owns
// a value without a YAML dependency. A list item is a frame with key "-".
interface Frame {
  lineNo: number;
  key: string;
}
interface Line {
  lineNo: number;
  key: string | null;
  value: string;
  frames: Frame[];
}

const KEY_LINE = /^([A-Za-z_][\w-]*):(?:\s+(.*))?$/;

function parseBlockYaml(text: string): Line[] {
  const lines: Line[] = [];
  const stack: { indent: number; frame: Frame }[] = [];
  const popTo = (column: number) => {
    while (stack.length > 0 && stack[stack.length - 1].indent >= column) {
      stack.pop();
    }
  };
  text.split("\n").forEach((raw, index) => {
    const lineNo = index + 1;
    const body = raw.trimStart();
    if (body === "" || body.startsWith("#")) return;
    let rest = body;
    let column = raw.length - body.length;
    if (rest.startsWith("- ")) {
      popTo(column);
      stack.push({ indent: column, frame: { lineNo, key: "-" } });
      rest = rest.slice(2).trimStart();
      column = raw.length - rest.length;
    }
    const match = KEY_LINE.exec(rest);
    if (!match) {
      // Block scalar and flow content: kept so every line is visible, owns no frame.
      lines.push({ lineNo, key: null, value: rest, frames: stack.map((e) => e.frame) });
      return;
    }
    popTo(column);
    const frames = stack.map((entry) => entry.frame);
    lines.push({ lineNo, key: match[1], value: (match[2] ?? "").trim(), frames });
    stack.push({ indent: column, frame: { lineNo, key: match[1] } });
  });
  return lines;
}

const parentOf = (line: Line): Frame | undefined => line.frames[line.frames.length - 1];
const childrenOf = (lines: Line[], lineNo: number): Line[] =>
  lines.filter((line) => parentOf(line)?.lineNo === lineNo);
const stepOf = (line: Line): number | undefined =>
  [...line.frames].reverse().find((frame) => frame.key === "-")?.lineNo;

// The step whose `run:` executes the eval command, identified by its list item line.
function evalStepLineNo(lines: Line[]): number | undefined {
  const run = lines.find(
    (line) => line.key === "run" && /\bnpm run eval\b/.test(line.value),
  );
  return run ? stepOf(run) : undefined;
}

// Every occurrence of the word "secrets" (any case, GitHub context names are case-insensitive)
// must be exactly secrets.AI_GATEWAY_API_KEY, and must sit on a key of an env mapping: either
// AI_GATEWAY_KEY_PRESENT under the job's env, or AI_GATEWAY_API_KEY under the eval step's env.
function secretViolations(text: string): string[] {
  const lines = parseBlockYaml(text);
  const evalStep = evalStepLineNo(lines);
  const problems: string[] = [];
  text.split("\n").forEach((raw, index) => {
    const lineNo = index + 1;
    for (const hit of raw.matchAll(/secrets/gi)) {
      if (!/^secrets\.AI_GATEWAY_API_KEY(?![\w-])/.test(raw.slice(hit.index ?? 0))) {
        problems.push(`line ${lineNo}: secrets reference is not exactly secrets.AI_GATEWAY_API_KEY`);
        continue;
      }
      const line = lines.find((candidate) => candidate.lineNo === lineNo);
      if (!line || line.key === null) {
        problems.push(`line ${lineNo}: secrets reference is outside a key mapping`);
        continue;
      }
      const frames = line.frames;
      const owner = frames[frames.length - 2];
      const grandOwner = frames[frames.length - 3];
      const underEnv = parentOf(line)?.key === "env";
      const jobLevel = underEnv && owner?.key !== "-" && grandOwner?.key === "jobs";
      const evalStepEnv = underEnv && owner?.key === "-" && owner.lineNo === evalStep;
      const allowed =
        (line.key === "AI_GATEWAY_KEY_PRESENT" && jobLevel) ||
        (line.key === "AI_GATEWAY_API_KEY" && evalStepEnv);
      if (!allowed) {
        problems.push(
          `line ${lineNo}: "${line.key}" holds a secrets reference outside an allowed env mapping`,
        );
      }
    }
  });
  return problems;
}

// Exactly one permissions key, at the top level, and its only entry is contents: read.
function permissionViolations(text: string): string[] {
  const lines = parseBlockYaml(text);
  const keys = lines.filter((line) => line.key === "permissions");
  if (keys.length !== 1) {
    return [`expected one permissions key, found ${keys.length}`];
  }
  if (keys[0].frames.length !== 0) {
    return ["the permissions key is not at the top level"];
  }
  const entries = childrenOf(lines, keys[0].lineNo).map(
    (line) => `${line.key}: ${line.value}`,
  );
  return entries.join("\n") === "contents: read"
    ? []
    : [`top-level permissions must be only "contents: read", found ${JSON.stringify(entries)}`];
}

// The eval step's env maps AI_GATEWAY_API_KEY to the secret expression.
function evalEnvViolations(text: string): string[] {
  const lines = parseBlockYaml(text);
  const step = evalStepLineNo(lines);
  if (step === undefined) return ["no step runs npm run eval"];
  const env = childrenOf(lines, step).find((line) => line.key === "env");
  const apiKey = env
    ? childrenOf(lines, env.lineNo).find((line) => line.key === "AI_GATEWAY_API_KEY")
    : undefined;
  return apiKey?.value === "${{ secrets.AI_GATEWAY_API_KEY }}"
    ? []
    : ["the eval step env must map AI_GATEWAY_API_KEY to ${{ secrets.AI_GATEWAY_API_KEY }}"];
}

// actions/checkout must not leave the token in the git config.
function checkoutViolations(text: string): string[] {
  const lines = parseBlockYaml(text);
  const checkout = lines.find(
    (line) => line.key === "uses" && /^actions\/checkout@/.test(line.value),
  );
  const step = checkout ? stepOf(checkout) : undefined;
  if (step === undefined) return ["no actions/checkout step"];
  const withLine = childrenOf(lines, step).find((line) => line.key === "with");
  const persist = withLine
    ? childrenOf(lines, withLine.lineNo).find((line) => line.key === "persist-credentials")
    : undefined;
  return persist?.value === "false"
    ? []
    : ["actions/checkout must set with: persist-credentials: false"];
}

// Every external `uses:` reference must be a full 40-char commit SHA with a trailing `# vX.Y.Z`
// comment naming the tag it was resolved from. Local actions (./...) are exempt.
function pinViolations(text: string): string[] {
  const problems: string[] = [];
  text.split("\n").forEach((raw, index) => {
    const match = /^\s*(?:-\s+)?uses:\s*(\S+)(.*)$/.exec(raw);
    if (!match || match[1].startsWith("./")) return;
    const pinned = /^[\w.-]+\/[\w.-]+(?:\/[\w./-]+)?@[0-9a-f]{40}$/.test(match[1]);
    const tagged = /^\s+# v\d+\.\d+\.\d+\s*$/.test(match[2]);
    if (!pinned) problems.push(`line ${index + 1}: ${match[1]} is not pinned to a 40-char commit SHA`);
    else if (!tagged) problems.push(`line ${index + 1}: ${match[1]} has no trailing # vX.Y.Z comment`);
  });
  return problems;
}

// Superseded runs must be cancelled: a top-level concurrency keyed on the ref with cancel-in-progress.
function concurrencyViolations(text: string): string[] {
  const lines = parseBlockYaml(text);
  const concurrency = lines.filter((line) => line.key === "concurrency");
  if (concurrency.length !== 1 || concurrency[0].frames.length !== 0) {
    return ["expected one top-level concurrency key"];
  }
  const entries = childrenOf(lines, concurrency[0].lineNo);
  const value = (key: string) => entries.find((line) => line.key === key)?.value;
  const problems: string[] = [];
  if (value("group") !== "evals-${{ github.ref }}") {
    problems.push("concurrency.group must be evals-${{ github.ref }}");
  }
  if (value("cancel-in-progress") !== "true") {
    problems.push("concurrency.cancel-in-progress must be true");
  }
  return problems;
}

function evalScriptViolations(pkgText: string): string[] {
  const scripts = (JSON.parse(pkgText) as { scripts?: Record<string, string> }).scripts ?? {};
  const script = scripts.eval;
  if (typeof script !== "string") return ["package.json has no eval script"];
  return /--url/.test(script) ? [`the eval script passes --url: ${script}`] : [];
}

// Replaces one exact fragment of the real workflow; fails loudly if the fragment is missing,
// so a negative test can never pass on a no-op mutation.
function mutate(source: string, from: string, to: string): string {
  const out = source.replace(from, () => to);
  if (out === source) throw new Error(`mutation target not found: ${from}`);
  return out;
}

describe("Evals workflow", () => {
  it("is named Evals", () => {
    expect(workflow).toMatch(/^name: Evals\s*$/m);
  });

  it("triggers are workflow_dispatch and pull_request", () => {
    const on = workflow.match(/^on:\n((?:[ \t]+.*\n?)*)/m);
    expect(on).not.toBeNull();
    const triggers = on![1]
      .split("\n")
      .filter((line) => /^ {2}\S/.test(line))
      .map((line) => line.trim().replace(/:$/, ""));
    expect(triggers).toEqual(["workflow_dispatch", "pull_request"]);
  });

  it("has no pull_request_target", () => {
    expect(workflow).not.toMatch(/pull_request_target/);
  });

  it("grants only contents: read, with no job-level permissions", () => {
    expect(permissionViolations(workflow)).toEqual([]);
  });

  it("references the key only as secrets.AI_GATEWAY_API_KEY under an env mapping", () => {
    expect(secretViolations(workflow)).toEqual([]);
  });

  it("skips the eval step when the key is absent and passes --strict when present", () => {
    expect(workflow).toMatch(
      /^ {4}env:\n {6}AI_GATEWAY_KEY_PRESENT: \$\{\{ secrets\.AI_GATEWAY_API_KEY != '' \}\}/m,
    );
    expect(evalStep).toBeDefined();
    expect(evalStep).toMatch(
      /if: \$\{\{ env\.AI_GATEWAY_KEY_PRESENT == 'true' \}\}/,
    );
    expect(evalStep).toMatch(/run: npm run eval -- --strict\s*$/m);
  });

  it("passes the key through env, never as an argument", () => {
    expect(evalEnvViolations(workflow)).toEqual([]);
    const runLine = evalStep!.match(/run: (.*)/)![1];
    expect(runLine).not.toMatch(/AI_GATEWAY|secrets|api-key|--key/i);
  });

  it("runs evals in process with no --url argument", () => {
    expect(workflow).not.toMatch(/--url/);
  });

  it("the eval script in package.json has no --url argument", () => {
    expect(evalScriptViolations(packageJson)).toEqual([]);
  });

  it("checks out without persisting credentials", () => {
    expect(checkoutViolations(workflow)).toEqual([]);
  });

  it("cancels superseded runs of the same ref", () => {
    expect(concurrencyViolations(workflow)).toEqual([]);
  });

  it("pins every action in every workflow to a commit SHA", () => {
    const dir = new URL("../.github/workflows/", import.meta.url);
    const files = readdirSync(dir).filter((name) => /\.ya?ml$/.test(name));
    expect(files.length).toBeGreaterThanOrEqual(4);
    for (const file of files) {
      expect({ file, problems: pinViolations(readFileSync(new URL(file, dir), "utf8")) }).toEqual({
        file,
        problems: [],
      });
    }
  });

  it("pins every composite action under action/ to a commit SHA", () => {
    const dir = new URL("../action/", import.meta.url);
    const files = readdirSync(dir, { recursive: true })
      .map(String)
      .filter((name) => /(^|\/)action\.ya?ml$/.test(name));
    expect(files.length).toBeGreaterThanOrEqual(1);
    for (const file of files) {
      expect({ file, problems: pinViolations(readFileSync(new URL(file, dir), "utf8")) }).toEqual({
        file,
        problems: [],
      });
    }
  });
});

describe("Evals workflow helpers reject regressions", () => {
  it("rejects the key under with: of another action", () => {
    const mutated = mutate(
      workflow,
      `          node-version: "26.x"`,
      `          token: \${{ secrets.AI_GATEWAY_API_KEY }}\n          node-version: "26.x"`,
    );
    expect(secretViolations(mutated).join("\n")).toMatch(/"token" holds a secrets reference/);
  });

  it("rejects the key in a run: of a step other than the eval step", () => {
    const mutated = mutate(
      workflow,
      `        run: npm ci`,
      `        run: \${{ secrets.AI_GATEWAY_API_KEY }}`,
    );
    expect(secretViolations(mutated).join("\n")).toMatch(/"run" holds a secrets reference/);
  });

  it("rejects toJSON(secrets)", () => {
    const mutated = mutate(
      workflow,
      `        run: npm ci`,
      `        run: echo \${{ toJSON(secrets) }}`,
    );
    expect(secretViolations(mutated).join("\n")).toMatch(
      /not exactly secrets\.AI_GATEWAY_API_KEY/,
    );
  });

  it("rejects secrets['AI_GATEWAY_API_KEY'] in the eval step env", () => {
    const mutated = mutate(
      workflow,
      `AI_GATEWAY_API_KEY: \${{ secrets.AI_GATEWAY_API_KEY }}`,
      `AI_GATEWAY_API_KEY: \${{ secrets['AI_GATEWAY_API_KEY'] }}`,
    );
    expect(secretViolations(mutated).join("\n")).toMatch(/not exactly/);
    expect(evalEnvViolations(mutated)).not.toEqual([]);
  });

  it("rejects the key in the job env when it is not the job-level flag", () => {
    const mutated = mutate(
      workflow,
      `      AI_GATEWAY_KEY_PRESENT: \${{ secrets.AI_GATEWAY_API_KEY != '' }}`,
      `      AI_GATEWAY_KEY_PRESENT: \${{ secrets.AI_GATEWAY_API_KEY != '' }}\n      AI_GATEWAY_API_KEY: \${{ secrets.AI_GATEWAY_API_KEY }}`,
    );
    expect(secretViolations(mutated).join("\n")).toMatch(
      /"AI_GATEWAY_API_KEY" holds a secrets reference/,
    );
  });

  it("rejects a job-level permissions: write-all that overrides the top-level block", () => {
    const mutated = mutate(
      workflow,
      `    name: Evals`,
      `    name: Evals\n    permissions: write-all`,
    );
    expect(permissionViolations(mutated)).toEqual([
      "expected one permissions key, found 2",
    ]);
  });

  it("rejects persist-credentials: true on actions/checkout", () => {
    expect(checkoutViolations(workflow)).toEqual([]);
    const mutated = mutate(workflow, `persist-credentials: false`, `persist-credentials: true`);
    expect(checkoutViolations(mutated)).not.toEqual([]);
  });

  it("rejects a tag-pinned action, a short SHA and a pin without its tag comment", () => {
    const sha = "0123456789abcdef0123456789abcdef01234567";
    expect(pinViolations(`      - uses: actions/checkout@v4`)).toHaveLength(1);
    expect(pinViolations(`      - uses: actions/checkout@${sha.slice(0, 7)}  # v4.0.0`)).toHaveLength(1);
    expect(pinViolations(`      - uses: actions/checkout@${sha}`)).toHaveLength(1);
    expect(pinViolations(`        uses: actions/checkout@${sha}  # v4.0.0`)).toEqual([]);
    expect(pinViolations(`        uses: ./action/select-tests`)).toEqual([]);
  });

  it("rejects a missing or non-cancelling concurrency block", () => {
    expect(concurrencyViolations(mutate(workflow, `cancel-in-progress: true`, `cancel-in-progress: false`))).not.toEqual([]);
    expect(concurrencyViolations(mutate(workflow, `group: evals-\${{ github.ref }}`, `group: evals`))).not.toEqual([]);
    expect(concurrencyViolations(mutate(workflow, `concurrency:`, `concurrencyx:`))).not.toEqual([]);
  });

  it("rejects a --url argument in the eval script", () => {
    const mutated = mutate(
      packageJson,
      `"eval": "eve eval"`,
      `"eval": "eve eval --url https://example.test"`,
    );
    expect(evalScriptViolations(mutated)).toEqual([
      "the eval script passes --url: eve eval --url https://example.test",
    ]);
  });
});
