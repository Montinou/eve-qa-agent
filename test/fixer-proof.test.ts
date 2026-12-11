import { describe, expect, it } from "vitest";
import { createHmac } from "node:crypto";
import { sha256Hex, signProof, verifyProof } from "../agent/lib/fixer-proof";

const SECRET = "proof-secret";
const PATCH = "diff --git a/tests/a.spec.ts b/tests/a.spec.ts\n+expect(1).toBe(1);";

function signed(exitCode = 0, secret = SECRET) {
  return signProof({ spec: "tests/a.spec.ts", exitCode, diffHash: sha256Hex(PATCH) }, secret);
}

describe("fixer proof", () => {
  it("a signed proof verifies against its patch", () => {
    expect(verifyProof(signed(), PATCH, SECRET)).toEqual({ ok: true });
  });

  it("a null proof, a null secret and an empty secret are rejected", () => {
    expect(verifyProof(null, PATCH, SECRET).ok).toBe(false);
    expect(verifyProof(signed(), PATCH, null).ok).toBe(false);
    expect(verifyProof(signed(), PATCH, "").ok).toBe(false);
  });

  it("a changed exit code, spec, diffHash or mac is rejected by the signature check", () => {
    const proof = signed();
    // exitCode 2 is rejected by the exit-code rule before the mac; the mac is covered by the next test.
    expect(verifyProof({ ...proof, exitCode: 2 }, PATCH, SECRET).ok).toBe(false);
    expect(verifyProof({ ...proof, spec: "tests/b.spec.ts" }, PATCH, SECRET)).toEqual({
      ok: false,
      error: "proof signature is invalid",
    });
    // diffHash and patch both changed together: only the mac can catch it.
    const other = "a different patch";
    expect(verifyProof({ ...proof, diffHash: sha256Hex(other) }, other, SECRET)).toEqual({
      ok: false,
      error: "proof signature is invalid",
    });
    expect(verifyProof({ ...proof, mac: "00".repeat(32) }, PATCH, SECRET)).toEqual({
      ok: false,
      error: "proof signature is invalid",
    });
  });

  it("the mac covers the exit code", () => {
    // A mac signed for exit code 3, presented with exit code 0: only the mac can reject it.
    const tampered = verifyProof({ ...signed(0), mac: signed(3).mac }, PATCH, SECRET);
    expect(tampered).toEqual({ ok: false, error: "proof signature is invalid" });
  });

  it("the mac is HMAC-SHA256 over spec, exitCode and diffHash joined by NUL", () => {
    const proof = signed();
    const expected = createHmac("sha256", SECRET)
      .update(`tests/a.spec.ts\0${0}\0${sha256Hex(PATCH)}`)
      .digest("hex");
    expect(proof.mac).toBe(expected);
  });

  it("a patch edited after signing is rejected", () => {
    expect(verifyProof(signed(), `${PATCH}\n+extra`, SECRET).ok).toBe(false);
  });

  it("a proof signed with another secret is rejected", () => {
    expect(verifyProof(signed(0, "other-secret"), PATCH, SECRET).ok).toBe(false);
  });

  it("exit code 1 is rejected even with a valid mac", () => {
    expect(verifyProof(signed(1), PATCH, SECRET).ok).toBe(false);
  });
});
