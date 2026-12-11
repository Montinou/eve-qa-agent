import { describe, expect, it } from "vitest";
import {
  chronicFingerprints,
  closedRecently,
  grew,
  inCooldown,
  investigationsLeft,
  openIssueFor,
} from "../agent/lib/guard-decide";
import { emptyState, fpMarker, integrityMarker, type GuardState } from "../agent/lib/guard-state";
import type { Issue } from "../agent/lib/types";

const BOT = "qa-agent[bot]";
const botAuthor = { login: BOT, type: "Bot" };
const userAuthor = { login: "alice", type: "User" };
const NOW = new Date("2026-12-11T12:00:00.000Z");
const MIN = 60 * 1000;
const HOUR = 60 * MIN;
const iso = (ms: number) => new Date(ms).toISOString();
const at = (hours: number) => iso(NOW.getTime() + hours * HOUR);

function issue(over: Partial<Issue> = {}): Issue {
  return {
    number: 1,
    title: "Production error",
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

type Entry = GuardState["fingerprints"][string];

function entry(route: string | null, samples: Array<[number, number]>): Entry {
  return {
    class: "user_facing",
    route,
    summary: "summary",
    lastAlertAt: null,
    lastSeenAt: at(0),
    samples: samples.map(([h, failures]) => ({ at: at(h), failures, volume: null })),
    chronic: false,
  };
}

function stateWith(sweepHours: number[], fingerprints: Record<string, Entry>, investigations: string[] = []): GuardState {
  return {
    ...emptyState(),
    lastSweepAt: at(0),
    sweepTimes: sweepHours.map(at),
    investigations,
    fingerprints,
  };
}

const CFG = { windowHours: 24, ratio: 0.9, errorRate: 0.05, minSweeps: 3 };

describe("guard-decide", () => {
  it("no re-alert inside the cooldown and alert after it", () => {
    expect(inCooldown(at(-10 / 60), NOW, 60)).toBe(true);
    expect(inCooldown(at(-61 / 60), NOW, 60)).toBe(false);
    expect(inCooldown(null, NOW, 60)).toBe(false);
  });

  it("a user-authored closed issue does not block", () => {
    const closed = [issue({ author: userAuthor, body: fpMarker("abc"), state: "closed", closedAt: at(-5 / 60) })];
    expect(closedRecently({ fp: "abc" }, closed, BOT, NOW, 60)).toBe(false);
  });

  it("a bot-authored issue closed by a human 30 minutes ago blocks with a 60-minute cooldown", () => {
    const closed = [
      issue({ body: fpMarker("abc"), state: "closed", closedAt: at(-30 / 60) }),
      issue({ number: 2, body: integrityMarker("rule-7"), state: "closed", closedAt: at(-30 / 60) }),
    ];
    expect(closedRecently({ fp: "abc" }, closed, BOT, NOW, 60)).toBe(true);
    expect(closedRecently({ integrityId: "rule-7" }, closed, BOT, NOW, 60)).toBe(true);
    expect(closedRecently({ fp: "abc" }, closed, BOT, NOW, 20)).toBe(false);
  });

  it("openIssueFor ignores a user issue carrying the marker", () => {
    const userOpen = issue({ author: userAuthor, body: fpMarker("abc") });
    expect(openIssueFor({ fp: "abc" }, [userOpen], BOT)).toBeNull();
    const botOpen = issue({ number: 9, body: fpMarker("abc") });
    expect(openIssueFor({ fp: "abc" }, [userOpen, botOpen], BOT)?.number).toBe(9);
  });

  it("grew is true at exactly the factor", () => {
    expect(grew(10, 20, 2)).toBe(true);
    expect(grew(10, 19, 2)).toBe(false);
    expect(grew(null, 50, 2)).toBe(false);
  });

  it("grew is false when there was no previous occurrence, so a first sighting is not growth", () => {
    expect(grew(0, 0, 2)).toBe(false);
    expect(grew(0, 5, 2)).toBe(false);
  });

  it("route ratio below 0.05 is not chronic and at 0.05 is", () => {
    const sweeps = [-5, -4, -3, -2, -1, 0];
    const volume = { "/api/x": 100 };
    const below = stateWith(sweeps, { fp1: entry("/api/x", [[-1, 4]]) });
    const atRate = stateWith(sweeps, { fp1: entry("/api/x", [[-1, 5]]) });
    expect(chronicFingerprints(below, NOW, volume, CFG).has("fp1")).toBe(false);
    expect(chronicFingerprints(atRate, NOW, volume, CFG).has("fp1")).toBe(true);
  });

  it("sweep share at 0.5 with 5 sweeps is not chronic and with 6 is", () => {
    const cfg = { windowHours: 24, ratio: 0.5, errorRate: 0.05, minSweeps: 6 };
    const samples: Array<[number, number]> = [
      [-5, 1],
      [-3, 1],
      [-1, 1],
    ];
    const five = stateWith([-4, -3, -2, -1, 0], { fp2: entry(null, samples) });
    const six = stateWith([-5, -4, -3, -2, -1, 0], { fp2: entry(null, samples) });
    expect(chronicFingerprints(five, NOW, {}, cfg).has("fp2")).toBe(false);
    expect(chronicFingerprints(six, NOW, {}, cfg).has("fp2")).toBe(true);
  });

  it("a long window past the retained sweep cap scores the share over the retained sweeps only", () => {
    // 1440 hourly sweeps, but only the newest 1000 are retained. The fingerprint appears in 5 of every 12
    // sweeps (600 of 1440, 41.7%): below the 0.5 ratio. Counting all its 600 samples against the 1000
    // retained sweeps would score 0.6 and mark it chronic.
    const cfg = { windowHours: 1440, ratio: 0.5, errorRate: 0.05, minSweeps: 6 };
    const retained = Array.from({ length: 1000 }, (_, n) => -n);
    const samples: Array<[number, number]> = Array.from({ length: 1440 }, (_, n) => n)
      .filter((n) => n % 12 < 5)
      .map((n) => [-n, 1]);
    expect(samples).toHaveLength(600);
    const s = stateWith(retained, { fpSlow: entry(null, samples) });
    expect(chronicFingerprints(s, NOW, {}, cfg).has("fpSlow")).toBe(false);

    const often: Array<[number, number]> = retained.filter((h) => h % 12 > -7).map((h) => [h, 1]);
    const chronic = stateWith(retained, { fpOften: entry(null, often) });
    expect(chronicFingerprints(chronic, NOW, {}, cfg).has("fpOften")).toBe(true);
  });

  it("with empty volume only the sweep share applies", () => {
    const cfg = { windowHours: 24, ratio: 0.5, errorRate: 0.05, minSweeps: 3 };
    const s = stateWith([-5, -4, -3, -2, -1, 0], {
      byShare: entry("/r", [
        [-5, 1],
        [-4, 1],
        [-3, 1],
        [-2, 1],
      ]),
      byRoute: entry("/r", [[-1, 50]]),
    });
    const chronic = chronicFingerprints(s, NOW, {}, cfg);
    expect(chronic.has("byShare")).toBe(true);
    expect(chronic.has("byRoute")).toBe(false);
  });

  it("budget 2 with two investigations in the last hour leaves 0 and one older than an hour does not count", () => {
    const recent = stateWith([0], {}, [`${at(-10 / 60)}#fp1`, `${at(-30 / 60)}#fp2`]);
    expect(investigationsLeft(recent, NOW, 2)).toBe(0);
    const old = stateWith([0], {}, [`${at(-61 / 60)}#fp1`]);
    expect(investigationsLeft(old, NOW, 2)).toBe(2);
  });

  it("investigationsLeft reads the <iso>#<fp> format and ignores unparseable entries", () => {
    const s = stateWith([0], {}, [`${at(-5 / 60)}#fp1`, "not-a-date#fp2", at(-2)]);
    expect(investigationsLeft(s, NOW, 5)).toBe(4);
  });
});
