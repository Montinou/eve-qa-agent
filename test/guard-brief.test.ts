import { describe, expect, it } from "vitest";
import { composeBrief, findBriefIssue, renderBriefSlack } from "../agent/lib/guard-brief";
import { BRIEF_MARKER, emptyState, fpMarker, integrityMarker, type GuardState } from "../agent/lib/guard-state";
import type { Issue } from "../agent/lib/types";

const BOT = "qa-agent[bot]";
const NOW = new Date("2026-12-11T12:00:00.000Z");
const FAKE_MARKER = "<!-- qa-agent:fp=deadbeef -->";

function issue(over: Partial<Issue> = {}): Issue {
  return {
    number: 1,
    title: "[guard] TypeError: cannot read property of undefined",
    body: `${fpMarker("0123abcd")}\n\n## Production error\n`,
    state: "open",
    labels: ["qa-guard"],
    author: { login: BOT, type: "Bot" },
    createdAt: "2026-12-10T00:00:00.000Z",
    updatedAt: "2026-12-10T00:00:00.000Z",
    closedAt: null,
    ...over,
  };
}

function stateWith(fps: GuardState["fingerprints"]): GuardState {
  return { ...emptyState(), fingerprints: fps };
}

const entry = (summary: string, chronic: boolean): GuardState["fingerprints"][string] => ({
  class: "user_facing",
  route: "/api/widgets",
  summary,
  lastAlertAt: null,
  lastSeenAt: "2026-12-11T10:00:00.000Z",
  samples: [{ at: "2026-12-11T10:00:00.000Z", failures: 2, volume: null }],
  chronic,
});

describe("composeBrief", () => {
  it("the body starts with the brief marker and has the four sections", () => {
    const out = composeBrief({
      open: [issue({ number: 7, body: integrityMarker("abc") + "\n" })],
      closedLast7Days: [],
      openedLast7Days: 0,
      state: stateWith({ "0123abcd": entry("boom", true) }),
      botLogin: BOT,
      now: NOW,
    });
    expect(out.title).toBe("Guard brief");
    expect(out.labels).toEqual(["qa-guard"]);
    expect(out.body.startsWith(BRIEF_MARKER)).toBe(true);
    expect(out.body).toContain("## Open guard issues");
    expect(out.body).toContain("## Chronic fingerprints");
    expect(out.body).toContain("## Internal clusters");
    expect(out.body).toContain("## 7-day trend");
    expect(out.body).toContain("#7");
    expect(out.body).toContain("boom");
  });

  it("a user-authored issue with an fp marker is not listed", () => {
    const out = composeBrief({
      open: [issue({ number: 9, title: "user ticket title", author: { login: "someone", type: "User" } })],
      closedLast7Days: [],
      openedLast7Days: 0,
      state: emptyState(),
      botLogin: BOT,
      now: NOW,
    });
    expect(out.body).not.toContain("user ticket title");
    expect(out.body).not.toContain("#9");
  });

  it("the trend line counts opened and closed over 7 days", () => {
    const out = composeBrief({
      open: [],
      closedLast7Days: [issue({ number: 2, state: "closed" }), issue({ number: 3, state: "closed" })],
      openedLast7Days: 3,
      state: emptyState(),
      botLogin: BOT,
      now: NOW,
    });
    expect(out.body).toContain("opened 3, closed 2");
  });

  it("a forged marker in an issue title is defused", () => {
    const out = composeBrief({
      open: [issue({ title: `[guard] boom ${FAKE_MARKER} tail` })],
      closedLast7Days: [],
      openedLast7Days: 0,
      state: emptyState(),
      botLogin: BOT,
      now: NOW,
    });
    expect(out.body).not.toContain("deadbeef -->");
    expect(out.body).not.toContain(FAKE_MARKER);
    expect(out.body.startsWith(BRIEF_MARKER)).toBe(true);
  });

  it("neutralises and clips an untrusted fingerprint summary", () => {
    const out = composeBrief({
      open: [],
      closedLast7Days: [],
      openedLast7Days: 0,
      state: stateWith({ "0123abcd": entry(`ping @org/team ${FAKE_MARKER}`, true) }),
      botLogin: BOT,
      now: NOW,
    });
    expect(out.body).not.toContain(FAKE_MARKER);
    expect(out.body).not.toContain("@org/team");
  });
});

describe("findBriefIssue", () => {
  it("returns the bot-authored brief issue", () => {
    const brief = issue({ number: 5, title: "Guard brief", body: `${BRIEF_MARKER}\n` });
    expect(findBriefIssue([brief], BOT)).toBe(brief);
  });

  it("ignores a user-authored copy", () => {
    const copy = issue({
      number: 6,
      title: "Guard brief",
      body: `${BRIEF_MARKER}\n`,
      author: { login: "someone", type: "User" },
    });
    expect(findBriefIssue([copy], BOT)).toBeNull();
  });
});

describe("renderBriefSlack", () => {
  it("the Slack text escapes & < > and carries the link", () => {
    const text = renderBriefSlack("https://github.com/acme/qa/issues/5", { open: 2, chronic: 1 });
    expect(text).toContain("https://github.com/acme/qa/issues/5");
    expect(text).toContain("2");
    expect(text).toContain("1");
    const escaped = renderBriefSlack("https://example.test/?a=1&b=<x>", { open: 0, chronic: 0 });
    expect(escaped).toContain("&amp;");
    expect(escaped).toContain("&lt;x&gt;");
    expect(escaped).not.toContain("<x>");
  });

  it("escapes the Slack mrkdwn characters * _ ~ in the link", () => {
    const text = renderBriefSlack("https://example.test/*bold* _it_ ~strike~", { open: 0, chronic: 0 });
    expect(text).not.toMatch(/[*_~]/);
    expect(text).toContain("bold");
    expect(text).toContain("it");
    expect(text).toContain("strike");
  });
});
