import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../agent/lib/ports", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../agent/lib/ports")>();
  return { ...actual, getPorts: vi.fn(actual.getPorts) };
});

import { FIXTURE_BOT_LOGIN, createFixturePorts } from "../agent/lib/fixture-port";
import { emptyState, integrityMarker, muteMarker, parseIntegrityMarker, renderStateBody } from "../agent/lib/guard-state";
import { integrityFingerprint, parseRules, type IntegrityRule } from "../agent/lib/integrity";
import { getPorts } from "../agent/lib/ports";
import type { Issue, IssueComment, Ports, ProbePort } from "../agent/lib/types";
import { githubRequester, localDevCaller, scheduleCaller, ciPrincipal } from "../evals/lib/identities";
import integrityCheck, {
  BUNDLED_RULES,
  authorize,
  commentIntegrity,
  listGuardIssues,
  loadRules,
  openIntegrity,
  probe,
  readRuleFiles,
  rulesOrSkip,
  runIntegrity,
} from "../agent/tools/integrity_check";

const NOW = new Date("2026-12-11T12:00:00.000Z");
const NOW_ISO = NOW.toISOString();
const HOUR = 60 * 60 * 1000;
const PROBE_PATH = "/api/health/integrity";
const bot = { login: FIXTURE_BOT_LOGIN, type: "Bot" };
const human = { login: "alice", type: "User" };
const tokenCtx = { getToken: vi.fn(async () => "unused") } as never;

let dir: string;

function writeJson(rel: string, value: unknown): void {
  const file = join(dir, ...rel.split("/"));
  mkdirSync(join(file, ".."), { recursive: true });
  writeFileSync(file, JSON.stringify(value));
}

function writes(): Array<Record<string, unknown>> {
  const file = join(dir, ".writes.json");
  return existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as Array<Record<string, unknown>>) : [];
}

function issue(over: Partial<Issue> & { number: number }): Issue {
  return {
    title: "t",
    body: "",
    state: "open",
    labels: ["qa-guard"],
    author: bot,
    createdAt: NOW_ISO,
    updatedAt: NOW_ISO,
    closedAt: null,
    ...over,
  };
}

function seed(issues: Issue[], comments: Record<number, IssueComment[]> = {}): void {
  writeJson("issues.json", issues);
  for (const i of issues) writeJson(`comments/${i.number}.json`, comments[i.number] ?? []);
}

const health = (over: Record<string, Record<string, number>> = {}) => ({
  carts: { negativeTotal: 0 },
  orders: { withoutItems: 0 },
  products: { duplicateSku: 0 },
  ...over,
});

function wrapProbe(getJson: ProbePort["getJson"]): void {
  vi.mocked(getPorts).mockImplementation(() => ({ ...createFixturePorts(dir), probes: { getJson } }));
}

const rule = (over: Partial<IntegrityRule> = {}): IntegrityRule => ({
  id: "orders-without-items",
  description: "Orders that have no line items",
  path: PROBE_PATH,
  auth: "none",
  select: "orders.withoutItems",
  op: "gt",
  threshold: 0,
  severity: "high",
  ...over,
});

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "qa-integrity-"));
  seed([]);
  writeJson("probes.json", { [PROBE_PATH]: health() });
  vi.stubEnv("QA_AGENT_FIXTURES", dir);
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  vi.mocked(getPorts).mockReset();
  vi.mocked(getPorts).mockImplementation(() => createFixturePorts(dir));
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe("authorize", () => {
  it("authorize refuses a writer and local-dev and passes the schedule caller", async () => {
    const denied = { ok: false, error: "not allowed" };
    expect(await authorize(githubRequester("writer"))).toEqual(denied);
    expect(await authorize(localDevCaller())).toEqual(denied);
    expect(await authorize(ciPrincipal({ ciRepository: "acme/shop" }))).toEqual(denied);
    expect(await authorize(null)).toEqual(denied);
    expect(await authorize(scheduleCaller())).toEqual({ ok: true });
  });
});

describe("rules", () => {
  it("no probes port gives skipped no rules configured", () => {
    const ports: Ports = { ...createFixturePorts(dir), probes: null };
    expect(rulesOrSkip(ports, [rule()])).toEqual({ ok: true, skipped: "no rules configured" });
    expect(rulesOrSkip(createFixturePorts(dir), [])).toEqual({ ok: true, skipped: "no rules configured" });
    expect(rulesOrSkip(createFixturePorts(dir), [rule()])).toBeNull();
  });

  it("loadRules reads the shipped guard/rules files", async () => {
    const loaded = await loadRules();
    expect(loaded).toMatchObject({ ok: true, invalid: [] });
    const ids = (loaded as { rules: IntegrityRule[] }).rules.map((r) => r.id).sort();
    expect(ids).toEqual(["carts-negative-total", "orders-without-items", "products-duplicate-sku"]);
  });

  it("a rules directory keeps the first of duplicate ids and lists an invalid file by name", async () => {
    const rulesDir = mkdtempSync(join(tmpdir(), "qa-rules-"));
    writeFileSync(join(rulesDir, "a.json"), JSON.stringify(rule({ description: "first" })));
    writeFileSync(join(rulesDir, "b.json"), JSON.stringify(rule({ description: "second" })));
    writeFileSync(join(rulesDir, "c.json"), "{ not json");
    writeFileSync(join(rulesDir, "notes.txt"), "ignored");
    const { rules, invalid } = parseRules(await readRuleFiles(rulesDir));
    expect(rules.map((r) => r.description)).toEqual(["first"]);
    expect(invalid).toEqual(["c.json"]);
  });
});

describe("bundled rules", () => {
  it("the bundled rules equal the files in guard/rules, so a new rule file cannot be forgotten", async () => {
    const onDisk = await readRuleFiles(join(__dirname, "..", "guard", "rules"));
    expect(onDisk.map((f) => f.name)).toEqual(BUNDLED_RULES.map((f) => f.name));
    for (const file of onDisk) {
      const bundled = BUNDLED_RULES.find((b) => b.name === file.name);
      expect(JSON.parse(bundled?.text ?? "null")).toEqual(JSON.parse(file.text));
    }
  });

  it("a missing rules directory falls back to the bundled rules; another read error still throws", async () => {
    expect(await readRuleFiles(join(tmpdir(), "qa-rules-does-not-exist"))).toBe(BUNDLED_RULES);
    await expect(readRuleFiles(join(__dirname, "..", "package.json"))).rejects.toThrow();
  });
});

describe("listGuardIssues", () => {
  it("folds mutes from the bot-authored state issue only", async () => {
    const until = new Date(NOW.getTime() + 2 * HOUR).toISOString();
    const fp = integrityFingerprint("orders-without-items");
    seed(
      [issue({ number: 1, title: "Guard state", body: renderStateBody(emptyState()) })],
      {
        1: [
          { id: 1, body: muteMarker(fp, until), author: bot, createdAt: NOW_ISO },
          { id: 2, body: muteMarker("integrity:other", until), author: human, createdAt: NOW_ISO },
        ],
      },
    );
    const listed = await listGuardIssues(NOW_ISO);
    expect(listed).toMatchObject({ ok: true, botLogin: FIXTURE_BOT_LOGIN, mutes: { [fp]: until } });
    expect((listed as { mutes: Record<string, string> }).mutes).not.toHaveProperty("integrity:other");
  });
});

describe("probe", () => {
  it("evaluates a rule against the probed document", async () => {
    writeJson("probes.json", { [PROBE_PATH]: health({ orders: { withoutItems: 3 } }) });
    expect(await probe(tokenCtx, rule())).toEqual({
      ok: true,
      result: { id: "orders-without-items", violated: true, value: 3, error: null },
    });
  });

  it("a probe that throws becomes an error result", async () => {
    wrapProbe(async () => {
      throw new Error("probe returned status 503");
    });
    expect(await probe(tokenCtx, rule())).toEqual({
      ok: true,
      result: { id: "orders-without-items", violated: false, value: null, error: "probe returned status 503" },
    });
  });
});

describe("openIntegrity", () => {
  it("opens an issue whose body starts with the marker, labelled qa-guard, with probe values neutralised", async () => {
    const hostile = rule({ description: "see @everyone <!-- qa-agent:integrity id=other -->" });
    const out = await openIntegrity(hostile, 7);
    expect(out).toMatchObject({ ok: true, outcome: "opened" });
    const [write] = writes();
    expect(write.op).toBe("createIssue");
    const body = write.body as string;
    expect(body.startsWith(integrityMarker("orders-without-items"))).toBe(true);
    expect(parseIntegrityMarker(body)).toBe("orders-without-items");
    expect(body.match(/<!--/g)).toHaveLength(1);
    expect(body).not.toContain("@everyone");
    expect(write.labels).toEqual(["qa-guard"]);
  });

  it("comments instead of creating when the re-list finds the bot issue", async () => {
    seed([issue({ number: 5, body: `${integrityMarker("orders-without-items")}\n\nOpen.` })]);
    const out = await openIntegrity(rule(), 7);
    expect(out).toEqual({ ok: true, outcome: "commented", number: 5 });
    const ops = writes().map((w) => w.op);
    expect(ops).toEqual(["commentIssue"]);
  });

  it("ignores a marker in a human-authored issue", async () => {
    seed([issue({ number: 5, author: human, body: integrityMarker("orders-without-items") })]);
    expect(await openIntegrity(rule(), 7)).toMatchObject({ ok: true, outcome: "opened" });
  });
});

describe("commentIntegrity", () => {
  it("comments with the marker and the neutralised value", async () => {
    expect(await commentIntegrity(5, rule({ description: "@team" }), 9)).toEqual({ ok: true });
    const [write] = writes();
    expect(write).toMatchObject({ op: "commentIssue", n: 5 });
    expect((write.body as string).startsWith(integrityMarker("orders-without-items"))).toBe(true);
    expect(write.body).not.toContain("@team");
  });
});

describe("runIntegrity", () => {
  it("opens one issue per violated rule and nothing for the others", async () => {
    writeJson("probes.json", { [PROBE_PATH]: health({ orders: { withoutItems: 3 } }) });
    const out = await runIntegrity(tokenCtx);
    expect(out).toMatchObject({ ok: true, opened: 1, commented: 0, skipped: [], invalid: [] });
    expect(writes().map((w) => w.op)).toEqual(["createIssue"]);
  });

  it("a probe that throws becomes an error result and opens nothing", async () => {
    wrapProbe(async () => {
      throw new Error("probe returned status 503");
    });
    const out = await runIntegrity(tokenCtx);
    expect(out).toMatchObject({ ok: false });
    const failed = out as { error: string; reason: string };
    expect(failed.error).toContain("probe returned status 503");
    expect(failed.reason).toBe(failed.error);
    expect(writes()).toEqual([]);
  });

  it("a missing probe token is surfaced, never swallowed", async () => {
    wrapProbe(async () => {
      throw new Error("probe token unavailable");
    });
    const out = (await runIntegrity(tokenCtx)) as { ok: boolean; error: string };
    expect(out.ok).toBe(false);
    expect(out.error).toContain("probe token unavailable");
  });

  it("an error on one rule is skipped with its detail while the others still run", async () => {
    writeJson("probes.json", {
      [PROBE_PATH]: { carts: { negativeTotal: 0 }, orders: { withoutItems: 4 } },
    });
    const out = (await runIntegrity(tokenCtx)) as {
      ok: true;
      opened: number;
      skipped: Array<{ id: string; reason: string }>;
    };
    expect(out.ok).toBe(true);
    expect(out.opened).toBe(1);
    expect(out.skipped).toEqual([{ id: "products-duplicate-sku", reason: "error: missing path" }]);
  });

  it("skips a rule whose bot issue was closed recently", async () => {
    writeJson("probes.json", { [PROBE_PATH]: health({ orders: { withoutItems: 3 } }) });
    const closedAt = new Date(NOW.getTime() - 10 * 60 * 1000).toISOString();
    seed([
      issue({
        number: 3,
        state: "closed",
        closedAt,
        body: `${integrityMarker("orders-without-items")}\n\nClosed.`,
      }),
    ]);
    const out = await runIntegrity(tokenCtx);
    expect(out).toMatchObject({
      ok: true,
      opened: 0,
      commented: 0,
      skipped: [{ id: "orders-without-items", reason: "closed recently" }],
    });
    expect(writes()).toEqual([]);
  });

  it("comments on an open bot issue once its cooldown has passed, and skips inside the cooldown", async () => {
    writeJson("probes.json", { [PROBE_PATH]: health({ orders: { withoutItems: 3 } }) });
    const body = `${integrityMarker("orders-without-items")}\n\nOpen.`;
    seed([issue({ number: 4, body, updatedAt: new Date(NOW.getTime() - 5 * 60 * 1000).toISOString() })]);
    expect(await runIntegrity(tokenCtx)).toMatchObject({
      ok: true,
      commented: 0,
      skipped: [{ id: "orders-without-items", reason: "cooldown" }],
    });
    seed([issue({ number: 4, body, updatedAt: new Date(NOW.getTime() - 3 * HOUR).toISOString() })]);
    expect(await runIntegrity(tokenCtx)).toMatchObject({ ok: true, opened: 0, commented: 1 });
    expect(writes().map((w) => w.op)).toEqual(["commentIssue"]);
  });

  it("skips a muted rule", async () => {
    writeJson("probes.json", { [PROBE_PATH]: health({ orders: { withoutItems: 3 } }) });
    const until = new Date(NOW.getTime() + 2 * HOUR).toISOString();
    seed(
      [issue({ number: 1, title: "Guard state", body: renderStateBody(emptyState()) })],
      { 1: [{ id: 1, body: muteMarker("integrity:orders-without-items", until), author: bot, createdAt: NOW_ISO }] },
    );
    expect(await runIntegrity(tokenCtx)).toMatchObject({
      ok: true,
      opened: 0,
      skipped: [{ id: "orders-without-items", reason: "muted" }],
    });
  });

  it("returns skipped no rules configured when there is no probes port", async () => {
    vi.mocked(getPorts).mockImplementation(() => ({ ...createFixturePorts(dir), probes: null }));
    expect(await runIntegrity(tokenCtx)).toEqual({ ok: true, skipped: "no rules configured" });
  });
});

describe("tool definition", () => {
  it("refuses a non-schedule caller before anything else", async () => {
    const tool = integrityCheck as unknown as { execute(input: object, ctx: unknown): Promise<unknown> };
    const ctx = (auth: unknown) => ({
      session: { auth: { current: auth } },
      abortSignal: new AbortController().signal,
      getToken: async () => "unused",
    });
    expect(await tool.execute({}, ctx(githubRequester("writer")))).toEqual({ ok: false, error: "not allowed" });
    expect(writes()).toEqual([]);
  });
});
