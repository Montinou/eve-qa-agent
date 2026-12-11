import { describe, expect, it } from "vitest";
import type { ErrorEvent, GuardCluster, WatcherVerdicts } from "../agent/lib/types";
import {
  NOISE_PATTERNS,
  applyWatcherVerdicts,
  classifyByRules,
  isEvidence,
  severityOf,
} from "../agent/lib/guard-classify";

const APP_STACK = "Error: boom\n    at handler (/app/src/cart.ts:10:20)";
const cfg = { userRoutes: ["/api/**"] };

const cluster = (over: Partial<GuardCluster> = {}): GuardCluster => ({
  fingerprint: "fp1",
  events: [] as ErrorEvent[],
  count: 1,
  routes: [],
  messages: ["boom"],
  stack: APP_STACK,
  status: null,
  clientReported: false,
  release: null,
  ...over,
});

describe("classifyByRules", () => {
  it("a 503 on /api/cart with GUARD_USER_ROUTES /api/** is user_facing", () => {
    expect(classifyByRules(cluster({ status: 503, routes: ["/api/cart"] }), cfg)).toBe("user_facing");
  });

  it("a 503 on /internal/job is not user_facing by that rule", () => {
    expect(classifyByRules(cluster({ status: 503, routes: ["/internal/job"] }), cfg)).toBeNull();
  });

  it("a client-reported error is user_facing", () => {
    expect(classifyByRules(cluster({ clientReported: true }), cfg)).toBe("user_facing");
  });

  it("a noise message is noise", () => {
    expect(NOISE_PATTERNS.length).toBeGreaterThan(0);
    expect(classifyByRules(cluster({ messages: ["ResizeObserver loop limit exceeded"], routes: ["/x"] }), cfg)).toBe(
      "noise",
    );
  });

  it("no route, no client report and no app frame is internal", () => {
    expect(classifyByRules(cluster({ stack: null }), cfg)).toBe("internal");
    expect(classifyByRules(cluster({ stack: "Error\n    at a (/x/node_modules/y.js:1:1)" }), cfg)).toBe("internal");
  });

  it("anything else is undecided (null)", () => {
    expect(classifyByRules(cluster({ routes: ["/pages/about"] }), cfg)).toBeNull();
  });
});

describe("isEvidence", () => {
  it("needs a non-empty substring of a haystack", () => {
    expect(isEvidence("cart.ts", ["x", APP_STACK])).toBe(true);
    expect(isEvidence("", ["x"])).toBe(false);
    expect(isEvidence("nope", ["x"])).toBe(false);
  });
});

describe("applyWatcherVerdicts", () => {
  const verdicts = (v: WatcherVerdicts["verdicts"]): WatcherVerdicts => ({ verdicts: v });

  it("a watcher verdict with a quote from the stack keeps its class", () => {
    const out = applyWatcherVerdicts(
      [cluster()],
      verdicts([{ fingerprint: "fp1", class: "user_facing", evidence: "cart.ts:10:20" }]),
    );
    expect(out.get("fp1")).toEqual({ class: "user_facing", evidence: "cart.ts:10:20" });
  });

  it("a watcher verdict whose quote is not in the cluster becomes internal", () => {
    const out = applyWatcherVerdicts(
      [cluster()],
      verdicts([{ fingerprint: "fp1", class: "user_facing", evidence: "invented quote" }]),
    );
    expect(out.get("fp1")).toEqual({ class: "internal", evidence: null });
  });

  it("a missing verdict becomes internal", () => {
    const out = applyWatcherVerdicts([cluster()], verdicts([]));
    expect(out.get("fp1")).toEqual({ class: "internal", evidence: null });
  });
});

describe("severityOf", () => {
  const sev = { criticalCount: 20, growthFactor: 2 };

  it("a lone 5xx below GUARD_CRITICAL_COUNT is high", () => {
    expect(severityOf("user_facing", 1, null, sev)).toBe("high");
  });

  it("count 20 at the default threshold is critical", () => {
    expect(severityOf("user_facing", 20, null, sev)).toBe("critical");
  });

  it("growth from 4 to 8 with factor 2 is critical", () => {
    expect(severityOf("user_facing", 8, 4, sev)).toBe("critical");
    expect(severityOf("user_facing", 7, 4, sev)).toBe("high");
    expect(severityOf("user_facing", 8, 0, sev)).toBe("high");
  });

  it("internal is low and noise is null", () => {
    expect(severityOf("internal", 500, 1, sev)).toBe("low");
    expect(severityOf("noise", 500, 1, sev)).toBeNull();
  });
});
