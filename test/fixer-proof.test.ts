import { describe, expect, it } from "vitest";
import { createHmac } from "node:crypto";
import { sha256Hex, signProof, verifyProof } from "../agent/lib/fixer-proof";

const SECRET = "proof-secret";
const HEAD = "7c1e0a9d4b2f85e6a1c3d7f09b2e4a6d8c5f1b30";
const OTHER_HEAD = "0123456789abcdef0123456789abcdef01234567";
const PATCH = "diff --git a/tests/a.spec.ts b/tests/a.spec.ts\n+expect(1).toBe(1);";

function signed(exitCode = 0, secret = SECRET) {
  return signProof({ spec: "tests/a.spec.ts", exitCode, diffHash: sha256Hex(PATCH), headSha: HEAD }, secret);
}

describe("fixer proof", () => {
  it("a signed proof verifies against its patch", () => {
    expect(verifyProof(signed(), PATCH, SECRET, HEAD)).toEqual({ ok: true });
  });

  it("a null proof, a null secret and an empty secret are rejected", () => {
    expect(verifyProof(null, PATCH, SECRET, HEAD).ok).toBe(false);
    expect(verifyProof(signed(), PATCH, null, HEAD).ok).toBe(false);
    expect(verifyProof(signed(), PATCH, "", HEAD).ok).toBe(false);
  });

  it("a changed exit code, spec, diffHash or mac is rejected by the signature check", () => {
    const proof = signed();
    // exitCode 2 is rejected by the exit-code rule before the mac; the mac is covered by the next test.
    expect(verifyProof({ ...proof, exitCode: 2 }, PATCH, SECRET, HEAD).ok).toBe(false);
    expect(verifyProof({ ...proof, spec: "tests/b.spec.ts" }, PATCH, SECRET, HEAD)).toEqual({
      ok: false,
      error: "proof signature is invalid",
    });
    // diffHash and patch both changed together: only the mac can catch it.
    const other = "a different patch";
    expect(verifyProof({ ...proof, diffHash: sha256Hex(other) }, other, SECRET, HEAD)).toEqual({
      ok: false,
      error: "proof signature is invalid",
    });
    expect(verifyProof({ ...proof, mac: "00".repeat(32) }, PATCH, SECRET, HEAD)).toEqual({
      ok: false,
      error: "proof signature is invalid",
    });
  });

  it("the mac covers the exit code", () => {
    // A mac signed for exit code 3, presented with exit code 0: only the mac can reject it.
    const tampered = verifyProof({ ...signed(0), mac: signed(3).mac }, PATCH, SECRET, HEAD);
    expect(tampered).toEqual({ ok: false, error: "proof signature is invalid" });
  });

  it("the mac is HMAC-SHA256 over spec, exitCode, diffHash and headSha joined by NUL", () => {
    const proof = signed();
    const expected = createHmac("sha256", SECRET)
      .update(`tests/a.spec.ts\0${0}\0${sha256Hex(PATCH)}\0${HEAD}`)
      .digest("hex");
    expect(proof.mac).toBe(expected);
  });

  it("a patch edited after signing is rejected", () => {
    expect(verifyProof(signed(), `${PATCH}\n+extra`, SECRET, HEAD).ok).toBe(false);
  });

  it("a proof signed with another secret is rejected", () => {
    expect(verifyProof(signed(0, "other-secret"), PATCH, SECRET, HEAD).ok).toBe(false);
  });

  it("exit code 1 is rejected even with a valid mac", () => {
    expect(verifyProof(signed(1), PATCH, SECRET, HEAD).ok).toBe(false);
  });

  it("a proof signed for a different commit is rejected, and it names the commit", () => {
    const forOther = signProof(
      { spec: "tests/a.spec.ts", exitCode: 0, diffHash: sha256Hex(PATCH), headSha: OTHER_HEAD },
      SECRET,
    );
    expect(verifyProof(forOther, PATCH, SECRET, HEAD)).toEqual({ ok: false, error: "proof is for a different commit" });
    expect(verifyProof(forOther, PATCH, SECRET, OTHER_HEAD)).toEqual({ ok: true });
  });

  it("the mac covers the commit: rewriting headSha without re-signing is rejected", () => {
    const rewritten = { ...signed(), headSha: OTHER_HEAD };
    expect(verifyProof(rewritten, PATCH, SECRET, OTHER_HEAD)).toEqual({
      ok: false,
      error: "proof signature is invalid",
    });
  });

  it("an empty expected commit never matches a proof", () => {
    const empty = signProof({ spec: "tests/a.spec.ts", exitCode: 0, diffHash: sha256Hex(PATCH), headSha: "" }, SECRET);
    expect(verifyProof(empty, PATCH, SECRET, "").ok).toBe(false);
  });
});
