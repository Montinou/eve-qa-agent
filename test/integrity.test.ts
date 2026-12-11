import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  evaluate,
  integrityFingerprint,
  parseRules,
  planIntegrity,
  selectPath,
  type IntegrityRule,
} from "../agent/lib/integrity";
import { integrityMarker } from "../agent/lib/guard-state";
import type { Issue } from "../agent/lib/types";

const BOT = "qa-agent[bot]";
const botAuthor = { login: BOT, type: "Bot" };
const userAuthor = { login: "alice", type: "User" };
const NOW = new Date("2026-12-11T12:00:00.000Z");
const MIN = 60 * 1000;
const HOUR = 60 * MIN;
const iso = (ms: number) => new Date(ms).toISOString();
const at = (hours: number) => iso(NOW.getTime() + hours * HOUR);
const CFG = { guardCooldownMinutes: 60 };

function rule(over: Partial<IntegrityRule> = {}): IntegrityRule {
  return {
    id: "orders-without-items",
    description: "Synthetic: orders without items",
    path: "/api/health/integrity",
    auth: "none",
    select: "orders.withoutItems",
    op: "gt",
    threshold: 0,
    severity: "high",
    ...over,
  };
}

function issue(over: Partial<Issue> = {}): Issue {
  return {
    number: 7,
    title: "Integrity rule violated",
    body: "",
    state: "open",
    labels: [],
    author: botAuthor,
    createdAt: at(-2),
    updatedAt: at(-2),
    closedAt: null,
    ...over,
  };
}

const RULES_DIR = fileURLToPath(new URL("../guard/rules", import.meta.url));

describe("selectPath", () => {
  it("reads a.b[1].c", () => {
    const json = { a: { b: [{ c: 0 }, { c: 42 }] } };
    expect(selectPath(json, "a.b[1].c")).toEqual({ ok: true, value: 42 });
  });

  it("a missing path gives missing path and a malformed selector gives bad selector", () => {
    const json = { a: { b: [1] } };
    expect(selectPath(json, "a.x")).toEqual({ ok: false, error: "missing path" });
    expect(selectPath(json, "a.b[3]")).toEqual({ ok: false, error: "missing path" });
    expect(selectPath(json, "a..b")).toEqual({ ok: false, error: "bad selector" });
    expect(selectPath(json, "a[x]")).toEqual({ ok: false, error: "bad selector" });
  });
});

describe("evaluate", () => {
  it("every op compares as written at, below and above the threshold", () => {
    const table: Array<[IntegrityRule["op"], boolean, boolean, boolean]> = [
      // [op, violated at 5, violated at 4 (below), violated at 6 (above)] with threshold 5
      ["gt", false, false, true],
      ["gte", true, false, true],
      ["lt", false, true, false],
      ["lte", true, true, false],
      ["eq", true, false, false],
      ["neq", false, true, true],
    ];
    for (const [op, atT, below, above] of table) {
      const r = rule({ op, threshold: 5, select: "n" });
      expect(evaluate(r, { n: 5 }).violated, `${op} at threshold`).toBe(atT);
      expect(evaluate(r, { n: 4 }).violated, `${op} below`).toBe(below);
      expect(evaluate(r, { n: 6 }).violated, `${op} above`).toBe(above);
    }
  });

  it("a string value is an error, not a violation", () => {
    const result = evaluate(rule({ select: "n" }), { n: "7" });
    expect(result.violated).toBe(false);
    expect(result.value).toBeNull();
    expect(result.error).not.toBeNull();
    expect(result.id).toBe("orders-without-items");
  });
});

describe("parseRules", () => {
  it("a rule file with bad JSON and one failing Zod are listed in invalid and the valid one is kept", () => {
    const good = JSON.stringify(rule());
    const badZod = JSON.stringify({ ...rule({ id: "bad-zod" }), path: "api/no-slash" });
    const out = parseRules([
      { name: "good.json", text: good },
      { name: "bad-json.json", text: "{ not json" },
      { name: "bad-zod.json", text: badZod },
    ]);
    expect(out.rules.map((r) => r.id)).toEqual(["orders-without-items"]);
    expect(out.invalid).toEqual(["bad-json.json", "bad-zod.json"]);
  });

  it("the three shipped rules parse", () => {
    const files = readdirSync(RULES_DIR)
      .filter((name) => name.endsWith(".json"))
      .sort()
      .map((name) => ({ name, text: readFileSync(join(RULES_DIR, name), "utf8") }));
    const out = parseRules(files);
    expect(out.invalid).toEqual([]);
    expect(out.rules.map((r) => [r.id, r.select, r.op, r.threshold, r.severity, r.auth, r.path])).toEqual([
      ["carts-negative-total", "carts.negativeTotal", "gt", 0, "high", "none", "/api/health/integrity"],
      ["orders-without-items", "orders.withoutItems", "gt", 0, "high", "none", "/api/health/integrity"],
      ["products-duplicate-sku", "products.duplicateSku", "gt", 0, "low", "none", "/api/health/integrity"],
    ]);
  });
});

describe("planIntegrity", () => {
  const violated = { id: "orders-without-items", violated: true, value: 3, error: null };
  const passing = { id: "orders-without-items", violated: false, value: 0, error: null };

  it("a violated rule with no issue is planned for open", () => {
    const r = rule();
    const plan = planIntegrity({
      results: [violated],
      rules: [r],
      open: [],
      closed: [],
      mutes: {},
      botLogin: BOT,
      now: NOW,
      cfg: CFG,
    });
    expect(plan.open).toEqual([r]);
    expect(plan.comment).toEqual([]);
    expect(plan.skipped).toEqual([]);
  });

  it("a violated rule whose bot issue was updated 10 minutes ago is skipped as cooldown with a 60-minute cooldown", () => {
    const plan = planIntegrity({
      results: [violated],
      rules: [rule()],
      open: [issue({ body: integrityMarker("orders-without-items"), updatedAt: at(-10 / 60) })],
      closed: [],
      mutes: {},
      botLogin: BOT,
      now: NOW,
      cfg: CFG,
    });
    expect(plan.open).toEqual([]);
    expect(plan.comment).toEqual([]);
    expect(plan.skipped).toEqual([{ id: "orders-without-items", reason: "cooldown" }]);
  });

  it("after the cooldown it is planned for one comment", () => {
    const r = rule();
    const plan = planIntegrity({
      results: [violated],
      rules: [r],
      open: [issue({ number: 7, body: integrityMarker("orders-without-items"), updatedAt: at(-61 / 60) })],
      closed: [],
      mutes: {},
      botLogin: BOT,
      now: NOW,
      cfg: CFG,
    });
    expect(plan.open).toEqual([]);
    expect(plan.comment).toEqual([{ rule: r, issue: 7 }]);
    expect(plan.skipped).toEqual([]);
  });

  it("a user-authored issue with the integrity marker does not count", () => {
    const r = rule();
    const plan = planIntegrity({
      results: [violated],
      rules: [r],
      open: [issue({ author: userAuthor, body: integrityMarker("orders-without-items"), updatedAt: at(-10 / 60) })],
      closed: [],
      mutes: {},
      botLogin: BOT,
      now: NOW,
      cfg: CFG,
    });
    expect(plan.open).toEqual([r]);
    expect(plan.comment).toEqual([]);
    expect(plan.skipped).toEqual([]);
  });

  it("a rule muted under integrity:<id> is skipped", () => {
    const plan = planIntegrity({
      results: [violated],
      rules: [rule()],
      open: [],
      closed: [],
      mutes: { [integrityFingerprint("orders-without-items")]: at(2) },
      botLogin: BOT,
      now: NOW,
      cfg: CFG,
    });
    expect(plan.open).toEqual([]);
    expect(plan.skipped).toEqual([{ id: "orders-without-items", reason: "muted" }]);
    expect(integrityFingerprint("orders-without-items")).toBe("integrity:orders-without-items");
  });

  it("a passing rule plans nothing", () => {
    const plan = planIntegrity({
      results: [passing],
      rules: [rule()],
      open: [],
      closed: [],
      mutes: {},
      botLogin: BOT,
      now: NOW,
      cfg: CFG,
    });
    expect(plan).toEqual({ open: [], comment: [], skipped: [] });
  });
});
