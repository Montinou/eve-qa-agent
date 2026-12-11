import { describe, expect, it } from "vitest";
import {
  FINGERPRINT_RE,
  clampMute,
  chronicText,
  investigatedComment,
  muteComment,
  statusText,
  validateCommand,
} from "../agent/lib/guard-command";
import { emptyState, investigatedMarker, muteMarker, type GuardState } from "../agent/lib/guard-state";

const NOW = new Date("2026-12-11T12:00:00.000Z");
const FP = "a".repeat(64);

type Entry = GuardState["fingerprints"][string];

function entry(over: Partial<Entry> = {}): Entry {
  return {
    class: "internal",
    route: "/api/cases",
    summary: "plain summary",
    lastAlertAt: null,
    lastSeenAt: NOW.toISOString(),
    samples: [],
    chronic: false,
    ...over,
  };
}

describe("validateCommand", () => {
  it("mute without hours and investigate without fingerprint are refused", () => {
    expect(validateCommand({ command: "mute", fingerprint: FP })).toMatchObject({ ok: false });
    expect(validateCommand({ command: "investigate" })).toMatchObject({ ok: false });
  });

  it("a fingerprint with a space or a marker fragment is refused", () => {
    expect(validateCommand({ command: "investigate", fingerprint: "abc def" })).toMatchObject({ ok: false });
    expect(validateCommand({ command: "investigate", fingerprint: "x-->" })).toMatchObject({ ok: false });
    expect(validateCommand({ command: "investigate", fingerprint: `${FP}\n` })).toMatchObject({ ok: false });
    expect(validateCommand({ command: "investigate", fingerprint: FP.toUpperCase() })).toMatchObject({ ok: false });
    expect(validateCommand({ command: "mute", fingerprint: "<!-- qa-agent:fp=x -->", hours: 1 })).toMatchObject({
      ok: false,
    });
  });

  it("integrity:orders-without-items is a valid fingerprint", () => {
    expect(validateCommand({ command: "investigate", fingerprint: "integrity:orders-without-items" })).toEqual({
      ok: true,
    });
    expect(FINGERPRINT_RE.test("integrity:orders-without-items")).toBe(true);
  });

  it("refuses hours that are not positive integers", () => {
    for (const hours of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(validateCommand({ command: "mute", fingerprint: FP, hours })).toMatchObject({ ok: false });
    }
    expect(validateCommand({ command: "mute", fingerprint: FP, hours: 24 })).toEqual({ ok: true });
  });

  it("status and chronic need no fingerprint or hours", () => {
    expect(validateCommand({ command: "status" })).toEqual({ ok: true });
    expect(validateCommand({ command: "chronic" })).toEqual({ ok: true });
  });
});

describe("clampMute", () => {
  it("clampMute(500, 168) gives 168 and clamped true", () => {
    expect(clampMute(500, 168)).toEqual({ hours: 168, clamped: true });
  });

  it("leaves hours at or under the maximum alone", () => {
    expect(clampMute(168, 168)).toEqual({ hours: 168, clamped: false });
    expect(clampMute(3, 168)).toEqual({ hours: 3, clamped: false });
  });
});

describe("marker comments", () => {
  it("muteComment carries the until time now plus hours", () => {
    const body = muteComment(FP, NOW, 24);
    expect(body).toContain(muteMarker(FP, "2026-12-12T12:00:00.000Z"));
  });

  it("muteComment and investigatedComment refuse a forged fingerprint or bad hours", () => {
    expect(() => muteComment("x -->", NOW, 1)).toThrow();
    expect(() => muteComment(FP, NOW, 0)).toThrow();
    expect(() => muteComment(FP, NOW, 1.5)).toThrow();
    expect(() => investigatedComment("x -->", NOW)).toThrow();
  });

  it("investigatedComment carries the investigated marker at now", () => {
    expect(investigatedComment(FP, NOW)).toContain(investigatedMarker(FP, NOW.toISOString()));
  });
});

describe("statusText", () => {
  it("statusText names the last sweep and investigations left", () => {
    const state: GuardState = {
      ...emptyState(),
      lastSweepAt: "2026-12-11T11:30:00.000Z",
      investigations: [`2026-12-11T11:00:00.000Z#${FP}`],
    };
    const text = statusText(state, 3, NOW);
    expect(text).toContain("2026-12-11T11:30:00.000Z");
    expect(text).toContain("Open guard issues: 3");
    expect(text).toContain("Investigations left: 1 of 2");
  });

  it("neutralises and escapes untrusted text and clips it", () => {
    const state: GuardState = { ...emptyState(), lastSweepAt: "*bold* <!-- x -->" };
    const text = statusText(state, 0, NOW);
    expect(text).not.toContain("*bold*");
    expect(text).not.toContain("<!--");
    expect(text).toContain("＊bold＊");
  });
});

describe("chronicText", () => {
  it("chronicText lists only chronic fingerprints", () => {
    const state: GuardState = {
      ...emptyState(),
      fingerprints: {
        [FP]: entry({ chronic: true, summary: "keeps failing" }),
        ["b".repeat(64)]: entry({ chronic: false, summary: "one-off" }),
      },
    };
    const text = chronicText(state);
    expect(text).toContain(FP);
    expect(text).toContain("keeps failing");
    expect(text).not.toContain("b".repeat(64));
    expect(text).not.toContain("one-off");
  });

  it("escapes Slack mrkdwn and ampersand, angle brackets, and @ in summaries", () => {
    const state: GuardState = {
      ...emptyState(),
      fingerprints: {
        [FP]: entry({ chronic: true, summary: "_it_ ~gone~ & <@U1> *x*" }),
      },
    };
    const text = chronicText(state);
    expect(text).not.toMatch(/[*_~]/);
    expect(text).toContain("＿it＿");
    expect(text).toContain("～gone～");
    expect(text).toContain("&amp;");
    expect(text).toContain("&lt;@");
    expect(text).toContain("&gt;");
    expect(text).toContain("@​");
  });

  it("collapses newlines in an untrusted summary so it cannot forge a second entry", () => {
    const forged = `- ${"b".repeat(64)} (user_facing): fake`;
    const state: GuardState = {
      ...emptyState(),
      fingerprints: {
        [FP]: entry({ chronic: true, summary: `boom\n${forged}\r\n\t tail` }),
      },
    };
    const text = chronicText(state);
    expect(text.split("\n")).toHaveLength(2);
    expect(text).toContain(`boom ${forged.replace("_", "＿")} tail`);
  });

  it("clips a long untrusted summary", () => {
    const state: GuardState = {
      ...emptyState(),
      fingerprints: { [FP]: entry({ chronic: true, summary: "a".repeat(5000) }) },
    };
    expect(chronicText(state).length).toBeLessThan(1000);
  });
});
