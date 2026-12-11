import { describe, expect, it } from "vitest";
import { TOKEN_PATTERNS, containsToken, redact } from "../agent/lib/secrets";

// Synthetic token shapes only. None of these values is a real credential.
const SAMPLES: Array<{ name: string; value: string }> = [
  { name: "ghp_", value: `ghp_${"a1".repeat(18)}` },
  { name: "gho_", value: `gho_${"b2".repeat(18)}` },
  { name: "ghs_", value: `ghs_${"c3".repeat(18)}` },
  { name: "ghu_", value: `ghu_${"d4".repeat(18)}` },
  { name: "github_pat_", value: `github_pat_${"E5f_".repeat(6)}` },
  { name: "xoxb-", value: `xoxb-${"1234567890".repeat(2)}-abcdefgh` },
  { name: "sk-", value: "sk-Q7w8E9r0T1y2U3i4O5p6" },
  { name: "Bearer", value: "Bearer Z9y8X7w6V5u4T3s2R1q0P" },
  { name: "Basic", value: "Basic dXNlcjpwYXNzd29yZDEyMzQ1Ng==" },
  {
    name: "JWT",
    value: `eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ0ZXN0In0.signaturePart_01`,
  },
];

describe("secrets", () => {
  it("each token pattern is detected", () => {
    expect(TOKEN_PATTERNS.length).toBeGreaterThanOrEqual(SAMPLES.length);
    for (const { name, value } of SAMPLES) {
      expect(containsToken(value), name).toBe(true);
    }
  });

  it("redact replaces a token in the middle of a sentence and keeps the rest", () => {
    const token = `ghp_${"x".repeat(36)}`;
    const out = redact(`push failed with ${token} for branch main`);
    expect(out).toBe("push failed with [redacted] for branch main");
    expect(out).not.toContain(token);
  });

  it("a 40-char hex sha is not a token", () => {
    const sha = "0123456789abcdef0123456789abcdef01234567";
    expect(containsToken(sha)).toBe(false);
    expect(redact(`commit ${sha} landed`)).toBe(`commit ${sha} landed`);
  });
});
