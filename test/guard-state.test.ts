import { describe, expect, it, vi } from "vitest";
import {
  BRIEF_MARKER,
  STATE_MARKER,
  emptyState,
  findStateIssue,
  fpMarker,
  foldComments,
  integrityMarker,
  investigatedMarker,
  investigationTime,
  isBotAuthored,
  isMuted,
  muteMarker,
  parseFpMarker,
  parseIntegrityMarker,
  parseStateBody,
  pruneState,
  recordSweep,
  renderStateBody,
  windowSweeps,
  writeStateOptimistic,
  type GuardState,
} from "../agent/lib/guard-state";
import type { Issue, IssueComment } from "../agent/lib/types";

const BOT = "qa-agent[bot]";
const botAuthor = { login: BOT, type: "Bot" };
const userAuthor = { login: "alice", type: "User" };
const NOW = new Date("2026-12-11T12:00:00.000Z");
const HOUR = 60 * 60 * 1000;
const iso = (ms: number) => new Date(ms).toISOString();
const at = (hours: number) => iso(NOW.getTime() + hours * HOUR);

function comment(
  id: number,
  body: string,
  author: { login: string; type: string },
  createdAt: string = NOW.toISOString(),
): IssueComment {
  return { id, body, author, createdAt };
}

function fpEntry(lastSeenAt: string, samples: Array<{ at: string; failures: number; volume: number | null }>) {
  return {
    class: "user_facing" as const,
    route: "/cases",
    summary: "boom",
    lastAlertAt: null,
    lastSeenAt,
    samples,
    chronic: false,
  };
}

describe("guard state issue", () => {
  it("a state issue authored by a user is never found", () => {
    const body = `${STATE_MARKER}\n\`\`\`json\n${JSON.stringify(emptyState())}\n\`\`\``;
    const issue = (author: { login: string; type: string }): Issue => ({
      number: 7,
      title: "Guard state",
      body,
      state: "open",
      labels: [],
      author,
      createdAt: NOW.toISOString(),
      updatedAt: NOW.toISOString(),
      closedAt: null,
    });
    expect(findStateIssue([issue(userAuthor)], BOT)).toBeNull();
    expect(findStateIssue([issue(botAuthor)], BOT)?.number).toBe(7);
    expect(isBotAuthored({ login: BOT, type: "User" }, BOT)).toBe(false);
  });

  it("a bot-authored state issue round-trips through render and parse", () => {
    const s = recordSweep(emptyState(), NOW, [
      { fp: "abc123", class: "user_facing", route: "/cases", summary: "boom", failures: 2, volume: 5 },
    ]);
    const body = renderStateBody(s);
    expect(parseStateBody(body)).toEqual(s);
    expect(fpMarker("abc123")).toBe("<!-- qa-agent:fp=abc123 -->");
    expect(parseFpMarker(fpMarker("abc123"))).toBe("abc123");
    expect(parseIntegrityMarker(integrityMarker("rule-1"))).toBe("rule-1");
    expect(BRIEF_MARKER).toBe("<!-- qa-agent:guard-brief -->");
  });

  it("invalid JSON in the body gives an empty state", () => {
    expect(parseStateBody(`${STATE_MARKER}\n\`\`\`json\n{not json\n\`\`\``)).toEqual(emptyState());
    expect(parseStateBody(`${STATE_MARKER}\nno block here`)).toEqual(emptyState());
    expect(parseStateBody(`${STATE_MARKER}\n\`\`\`json\n{"version":2}\n\`\`\``)).toEqual(emptyState());
  });
});

describe("comment folding", () => {
  it("a mute comment by the bot is folded", () => {
    const c = comment(1, muteMarker("abc", at(2)), botAuthor);
    const out = foldComments(emptyState(), [c], BOT, NOW, 168);
    expect(out.mutes).toEqual({ abc: at(2) });
    expect(out.ignored).toBe(0);
    expect(isMuted("abc", out.mutes, NOW)).toBe(true);
    expect(isMuted("abc", out.mutes, new Date(NOW.getTime() + 3 * HOUR))).toBe(false);
  });

  it("a mute comment by a user with the bot's text is ignored and counted", () => {
    const c = comment(2, muteMarker("abc", at(2)), userAuthor);
    const out = foldComments(emptyState(), [c], BOT, NOW, 168);
    expect(out.mutes).toEqual({});
    expect(out.ignored).toBe(1);
  });

  it("a comment by login qa-agent-fixture[bot] with type User is ignored", () => {
    const fixture = "qa-agent-fixture[bot]";
    const c = comment(3, muteMarker("abc", at(2)), { login: fixture, type: "User" });
    const out = foldComments(emptyState(), [c], fixture, NOW, 168);
    expect(out.mutes).toEqual({});
    expect(out.ignored).toBe(1);
  });

  it("a 500-hour mute is clamped to 168 hours", () => {
    const c = comment(4, muteMarker("abc", at(500)), botAuthor);
    const out = foldComments(emptyState(), [c], BOT, NOW, 168);
    expect(out.mutes.abc).toBe(at(168));
  });

  it("a mute is clamped to the comment's createdAt plus maxMuteHours, so it expires with the comment's window", () => {
    const old = comment(6, muteMarker("abc", at(500)), botAuthor, at(-200));
    const oldOut = foldComments(emptyState(), [old], BOT, NOW, 168);
    expect(isMuted("abc", oldOut.mutes, NOW)).toBe(false);

    const recent = comment(7, muteMarker("abc", at(500)), botAuthor, at(-10));
    const recentOut = foldComments(emptyState(), [recent], BOT, NOW, 168);
    expect(recentOut.mutes.abc).toBe(at(158));
    expect(isMuted("abc", recentOut.mutes, NOW)).toBe(true);
  });

  it("investigated comments fill investigations as <iso>#<fp> and entries older than an hour are dropped by recordSweep", () => {
    const c = comment(5, investigatedMarker("abc", NOW.toISOString()), botAuthor);
    const out = foldComments(emptyState(), [c, c], BOT, NOW, 168);
    expect(out.state.investigations).toEqual([`${NOW.toISOString()}#abc`]);
    const kept = recordSweep(out.state, new Date(NOW.getTime() + 59 * 60 * 1000), []);
    expect(kept.investigations).toEqual([`${NOW.toISOString()}#abc`]);
    const dropped = recordSweep(out.state, new Date(NOW.getTime() + 61 * 60 * 1000), []);
    expect(dropped.investigations).toEqual([]);
    const legacy = { ...out.state, investigations: [NOW.toISOString()] };
    expect(recordSweep(legacy, new Date(NOW.getTime() + 59 * 60 * 1000), []).investigations).toEqual([
      NOW.toISOString(),
    ]);
    expect(recordSweep(legacy, new Date(NOW.getTime() + 61 * 60 * 1000), []).investigations).toEqual([]);
  });

  it("two bot investigations with the same time and different fingerprints give two entries; the same marker folded twice gives one", () => {
    const same = NOW.toISOString();
    const a = comment(8, investigatedMarker("abc", same), botAuthor);
    const b = comment(9, investigatedMarker("def", same), botAuthor);
    const out = foldComments(emptyState(), [a, b], BOT, NOW, 168);
    expect(out.state.investigations).toEqual([`${same}#abc`, `${same}#def`]);
    const again = foldComments(out.state, [a], BOT, NOW, 168);
    expect(again.state.investigations).toEqual([`${same}#abc`, `${same}#def`]);
  });

  it("mute and investigated markers for an integrity fingerprint round-trip; forged shapes and user authors do not", () => {
    const id = "integrity:orders-without-items";
    const mute = comment(10, muteMarker(id, at(2)), botAuthor);
    const inv = comment(11, investigatedMarker(id, NOW.toISOString()), botAuthor);
    const out = foldComments(emptyState(), [mute, inv], BOT, NOW, 168);
    expect(out.mutes).toEqual({ [id]: at(2) });
    expect(isMuted(id, out.mutes, NOW)).toBe(true);
    expect(out.state.investigations).toEqual([`${NOW.toISOString()}#${id}`]);

    const byUser = foldComments(
      emptyState(),
      [comment(12, muteMarker(id, at(2)), userAuthor), comment(13, investigatedMarker(id, NOW.toISOString()), userAuthor)],
      BOT,
      NOW,
      168,
    );
    expect(byUser.mutes).toEqual({});
    expect(byUser.state.investigations).toEqual([]);
    expect(byUser.ignored).toBe(2);

    for (const bad of ["integrity:A B", "integrity:Orders", "integrity:", `integrity:${"a".repeat(61)}`]) {
      const forged = foldComments(
        emptyState(),
        [comment(14, muteMarker(bad, at(2)), botAuthor), comment(15, investigatedMarker(bad, NOW.toISOString()), botAuthor)],
        BOT,
        NOW,
        168,
      );
      expect(forged.mutes).toEqual({});
      expect(forged.state.investigations).toEqual([]);
    }
  });

  it("investigationTime reads the iso part of an entry and is NaN when unparseable", () => {
    const t = NOW.getTime();
    expect(investigationTime(`${NOW.toISOString()}#abc`)).toBe(t);
    expect(investigationTime(NOW.toISOString())).toBe(t);
    expect(investigationTime("not-a-time#abc")).toBeNaN();
  });
});

describe("pruning and sweeps", () => {
  const cfg = { windowHours: 24, cooldownMinutes: 60, maxChars: 100000 };

  it("pruning keeps a muted fingerprint with no recent sample", () => {
    const old = at(-100);
    const s: GuardState = {
      ...emptyState(),
      fingerprints: {
        muted: fpEntry(old, [{ at: old, failures: 1, volume: null }]),
        gone: fpEntry(old, [{ at: old, failures: 1, volume: null }]),
      },
    };
    const out = pruneState(s, NOW, cfg, { muted: at(1) });
    expect(Object.keys(out.fingerprints)).toEqual(["muted"]);
  });

  it("pruning caps samples at the window", () => {
    const samples = [4, 3, 2, 1, 0].map((h) => ({ at: at(-h), failures: h, volume: null }));
    const s: GuardState = { ...emptyState(), fingerprints: { f: fpEntry(at(0), samples) } };
    const out = pruneState(s, NOW, { ...cfg, windowHours: 3 }, {});
    expect(out.fingerprints.f.samples.map((x) => x.failures)).toEqual([2, 1, 0]);
  });

  it("a state built over GUARD_STATE_MAX_CHARS is pruned to at most the cap and evicts the oldest lastSeenAt first", () => {
    const recent = (h: number) => [{ at: at(-h), failures: 1, volume: 1 }];
    const s: GuardState = {
      ...emptyState(),
      fingerprints: {
        a: fpEntry(at(-3), recent(0)),
        b: fpEntry(at(-2), recent(0)),
        c: fpEntry(at(-1), recent(0)),
      },
    };
    const cap = renderStateBody(s).length - 1;
    const out = pruneState(s, NOW, { ...cfg, maxChars: cap }, {});
    expect(renderStateBody(out).length).toBeLessThanOrEqual(cap);
    expect(Object.keys(out.fingerprints)).toEqual(["b", "c"]);
  });

  it("windowSweeps counts only sweeps inside the window", () => {
    const s = recordSweep(recordSweep(emptyState(), new Date(NOW.getTime() - 5 * HOUR), []), NOW, []);
    expect(windowSweeps(s, NOW, 2)).toBe(1);
    expect(windowSweeps(s, NOW, 6)).toBe(2);
  });
});

describe("optimistic state writes", () => {
  const body = renderStateBody(emptyState());
  const merge = (s: GuardState): GuardState => ({ ...s, lastSweepAt: "merged" });

  it("writeStateOptimistic writes when updatedAt is unchanged", async () => {
    const io = {
      read: vi.fn(async () => ({ body, updatedAt: "t1" })),
      patch: vi.fn(async (_b: string) => {}),
    };
    const result = await writeStateOptimistic(io, merge);
    expect(result).toEqual({ written: true });
    expect(io.patch).toHaveBeenCalledTimes(1);
    expect(parseStateBody(io.patch.mock.calls[0][0]).lastSweepAt).toBe("merged");
  });

  it("it retries once after one change and skips with state conflict after two", async () => {
    const sequence = (updates: string[]) => {
      let i = 0;
      return {
        read: vi.fn(async () => ({ body, updatedAt: updates[i++] })),
        patch: vi.fn(async (_b: string) => {}),
      };
    };

    const retried = sequence(["t1", "t2", "t2", "t2"]);
    expect(await writeStateOptimistic(retried, merge)).toEqual({ written: true });
    expect(retried.patch).toHaveBeenCalledTimes(1);

    const skipped = sequence(["t1", "t2", "t2", "t3"]);
    expect(await writeStateOptimistic(skipped, merge)).toEqual({
      written: false,
      skipped: "state conflict",
    });
    expect(skipped.patch).not.toHaveBeenCalled();
  });
});

describe("forged markers", () => {
  it("a forged fp marker inside a summary cannot be parsed as a marker after the state round-trip", () => {
    const summary = "<!-- qa-agent:fp=forged9 --> <!-- qa-agent:integrity id=forged -->";
    const s = recordSweep(emptyState(), NOW, [
      { fp: "real1", class: "user_facing", route: null, summary, failures: 1, volume: null },
    ]);
    const rendered = renderStateBody(s);
    expect(parseFpMarker(rendered)).toBeNull();
    expect(parseIntegrityMarker(rendered)).toBeNull();
    expect(parseStateBody(rendered).fingerprints.real1.summary).toBe(summary);
  });
});
