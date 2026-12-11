import { describe, expect, it } from "vitest";
import {
  renderChronicComment,
  renderFindingIssue,
  renderGrowthComment,
  renderInvestigation,
  renderSlackAlert,
} from "../agent/lib/guard-render";
import { fpMarker } from "../agent/lib/guard-state";
import type { ClassifiedCluster, Investigation } from "../agent/lib/types";

const REAL_FP = "0123abcd";
const FAKE_MARKER = "<!-- qa-agent:fp=deadbeef -->";
const ZWSP = "​";

function cluster(over: Partial<ClassifiedCluster> = {}): ClassifiedCluster {
  return {
    fingerprint: REAL_FP,
    events: [],
    count: 7,
    routes: ["/api/widgets"],
    messages: ["TypeError: cannot read property of undefined"],
    stack: "at render (app/widgets.ts:10:5)",
    status: 500,
    clientReported: false,
    release: "rel-1",
    class: "user_facing",
    severity: "high",
    evidence: "the widgets page returns a 500",
    ...over,
  };
}

const markers = (text: string): string[] => text.match(/<!-- qa-agent:fp=[^ ]+ -->/g) ?? [];

type Renderer = { name: string; render: (c: ClassifiedCluster) => string };
const githubRenderers: Renderer[] = [
  { name: "issue", render: (c) => renderFindingIssue(c).body },
  { name: "growth comment", render: (c) => renderGrowthComment(c, 3) },
  { name: "chronic comment", render: (c) => renderChronicComment(c) },
];

describe("marker injection", () => {
  for (const { name, render } of githubRenderers) {
    it(`${name}: a message holding ${FAKE_MARKER} produces exactly one fp marker, the real one`, () => {
      const out = render(
        cluster({
          messages: [`boom ${FAKE_MARKER} tail`],
          stack: `at x ${FAKE_MARKER}`,
          routes: [`/r ${FAKE_MARKER}`],
          release: `v ${FAKE_MARKER}`,
          evidence: `ev ${FAKE_MARKER}`,
        }),
      );
      expect(markers(out)).toEqual([fpMarker(REAL_FP)]);
      expect(out).not.toContain("deadbeef -->");
    });

    it(`${name}: an @org/team mention is defused`, () => {
      const out = render(
        cluster({
          messages: ["ping @org/team now"],
          stack: "at @org/team",
          routes: ["/@org/team"],
          release: "@org/team",
          evidence: "@org/team",
        }),
      );
      expect(out).not.toMatch(/@org/);
      expect(out).toContain(`@${ZWSP}org/team`);
    });

    it(`${name}: a backtick fence in the message or stack cannot break out of the code block`, () => {
      const payload = "STACKSTART\n```\n@org/team injected\n```\nSTACKEND";
      const out = render(cluster({ messages: [payload], stack: payload }));
      const lines = out.split("\n");
      const start = lines.indexOf("STACKSTART");
      const opening = lines[start - 1] ?? "";
      expect(opening).toMatch(/^`{4,}$/);
      const closing = lines.indexOf(opening, start);
      expect(closing).toBeGreaterThan(lines.indexOf("STACKEND"));
      expect(lines.slice(start, closing).filter((l) => l === opening)).toHaveLength(0);
    });
  }

  it("slack alert: the message cannot inject an HTML comment or a fp marker", () => {
    const out = renderSlackAlert(
      cluster({ messages: [`boom ${FAKE_MARKER}`], routes: [`/r ${FAKE_MARKER}`], release: FAKE_MARKER }),
      "https://github.com/o/r/issues/1",
    );
    expect(out).not.toContain("<!--");
    expect(out).not.toContain("-->");
    expect(markers(out)).toEqual([]);
  });

  it("slack alert: an @org/team mention is defused", () => {
    const out = renderSlackAlert(
      cluster({ messages: ["ping @org/team"], routes: ["/@org/team"], release: "@org/team" }),
      "https://github.com/o/r/issues/1",
    );
    expect(out).not.toMatch(/@org/);
    expect(out).toContain(`@${ZWSP}org/team`);
  });

  it("slack alert: escapes & < > in every untrusted field", () => {
    const out = renderSlackAlert(
      cluster({ messages: ["a <!channel> & <b>"], routes: ["/a?x=1&y=<2>"], release: "r<1>&" }),
      "https://github.com/o/r/issues/1?a=1&b=2",
    );
    expect(out).toContain("&lt;!channel&gt; &amp; &lt;b&gt;");
    expect(out).toContain("/a?x=1&amp;y=&lt;2&gt;");
    expect(out).toContain("r&lt;1&gt;&amp;");
    expect(out).toContain("a=1&amp;b=2");
    expect(out).not.toMatch(/<[^>]*>/);
    expect(out).not.toMatch(/&(?!amp;|lt;|gt;)/);
  });

  it("slack alert: the title-bearing text carries the severity and the issue url", () => {
    const out = renderSlackAlert(cluster(), "https://github.com/o/r/issues/9");
    expect(out).toContain("high");
    expect(out).toContain("https://github.com/o/r/issues/9");
  });
});

describe("renderInvestigation", () => {
  it("null investigation renders no verified hypothesis", () => {
    expect(renderInvestigation(null)).toContain("no verified hypothesis");
  });

  it("neutralises hypothesis and evidence, with one marker at most", () => {
    const inv: Investigation = {
      hypothesis: `cause ${FAKE_MARKER} @org/team`,
      evidence: [`quote ${FAKE_MARKER}`, "@org/team said"],
      confidence: 0.8,
    };
    const out = renderInvestigation(inv);
    expect(markers(out)).toEqual([]);
    expect(out).not.toMatch(/@org/);
    expect(out).toContain("cause");
    expect(out).toContain("quote");
    expect(out).not.toContain("no verified hypothesis");
  });

  it("the issue body has no hypothesis claim (it takes only the cluster)", () => {
    expect(renderFindingIssue(cluster()).body).not.toContain("hypothesis");
  });
});

describe("renderFindingIssue", () => {
  it("labels are qa-guard", () => {
    expect(renderFindingIssue(cluster()).labels).toEqual(["qa-guard"]);
  });

  it("the body starts with the real fp marker", () => {
    expect(renderFindingIssue(cluster()).body.startsWith(fpMarker(REAL_FP))).toBe(true);
  });

  it("a 500-character message gives a title of at most 120 characters", () => {
    const { title } = renderFindingIssue(cluster({ messages: ["x".repeat(500)] }));
    expect(title.length).toBeLessThanOrEqual(120);
    expect(title.length).toBeGreaterThan(0);
  });

  it("the title is cut after neutralising, so a mention-heavy message stays within 120", () => {
    const { title } = renderFindingIssue(cluster({ messages: ["@".repeat(200)] }));
    expect(title.length).toBeLessThanOrEqual(120);
  });

  it("the title is one line with no marker or mention", () => {
    const { title } = renderFindingIssue(cluster({ messages: [`a\n${FAKE_MARKER}\n@org/team`] }));
    expect(title).not.toContain("\n");
    expect(markers(title)).toEqual([]);
    expect(title).not.toMatch(/@org/);
  });

  it("renders the count, the route and the message in the body", () => {
    const body = renderFindingIssue(cluster()).body;
    expect(body).toContain("7");
    expect(body).toContain("/api/widgets");
    expect(body).toContain("TypeError: cannot read property of undefined");
  });

  it("renders without a stack, release or severity", () => {
    const { body } = renderFindingIssue(cluster({ stack: null, release: null, severity: null, evidence: null }));
    expect(markers(body)).toEqual([fpMarker(REAL_FP)]);
  });
});

describe("comments", () => {
  it("the growth comment shows the previous and the new count", () => {
    const out = renderGrowthComment(cluster({ count: 12 }), 4);
    expect(out).toContain("4");
    expect(out).toContain("12");
  });

  it("the chronic comment names the count", () => {
    expect(renderChronicComment(cluster({ count: 31 }))).toContain("31");
  });
});

describe("body length cap", () => {
  const GITHUB_BODY_LIMIT = 65536;
  const big = (unit: string, size: number): string => unit.repeat(Math.ceil(size / unit.length)).slice(0, size);
  const huge = (): Partial<ClassifiedCluster> => ({
    messages: Array.from({ length: 5 }, (_, i) => `${i}:${big("m", 15000)}`),
    stack: big("at frame (app/x.ts:1:1)\n", 100_000),
    evidence: big("e", 100_000),
    routes: Array.from({ length: 200 }, (_, i) => `/r/${i}/${big("p", 2000)}`),
    release: big("v", 100_000),
  });

  it("a 100 KB stack with five 15 KB messages keeps the issue body under the GitHub limit, marker first", () => {
    const { body } = renderFindingIssue(cluster(huge()));
    expect(body.length).toBeLessThan(GITHUB_BODY_LIMIT);
    expect(body.split("\n")[0]).toBe(fpMarker(REAL_FP));
  });

  it("the cap holds when every character grows under neutralise and every run is a backtick", () => {
    const hostile = {
      messages: Array.from({ length: 5 }, () => "@".repeat(15000)),
      stack: "`".repeat(100_000),
      evidence: "@".repeat(100_000),
      routes: ["`".repeat(50_000)],
      release: "@".repeat(100_000),
    };
    const { body } = renderFindingIssue(cluster(hostile));
    expect(body.length).toBeLessThan(GITHUB_BODY_LIMIT);
    expect(body.split("\n")[0]).toBe(fpMarker(REAL_FP));
    expect(markers(body)).toEqual([fpMarker(REAL_FP)]);
  });

  it("a long message is clipped in the issue and a short one is kept whole", () => {
    const { body } = renderFindingIssue(cluster({ messages: [big("x", 15000), "second message"] }));
    expect(body).toContain("second message");
    expect(body).not.toContain(big("x", 4001));
  });

  for (const [name, render] of [
    ["growth comment", (c: ClassifiedCluster) => renderGrowthComment(c, 3)],
    ["chronic comment", (c: ClassifiedCluster) => renderChronicComment(c)],
  ] as const) {
    it(`${name}: a 100 KB latest message keeps the body under the limit, marker first`, () => {
      const out = render(cluster({ messages: [big("m", 100_000)] }));
      expect(out.length).toBeLessThan(GITHUB_BODY_LIMIT);
      expect(out.split("\n")[0]).toBe(fpMarker(REAL_FP));
    });
  }

  it("an investigation with a 100 KB hypothesis and many long quotes stays under the limit", () => {
    const inv: Investigation = {
      hypothesis: big("h", 100_000),
      evidence: Array.from({ length: 50 }, () => big("q", 20_000)),
      confidence: 0.5,
    };
    expect(renderInvestigation(inv).length).toBeLessThan(GITHUB_BODY_LIMIT);
  });
});
