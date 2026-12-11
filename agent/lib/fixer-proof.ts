// Signed proof that a spec passed against a specific patch. The fixer never holds the secret:
// the proof is produced by the tool layer and checked by propose_fix before it trusts a patch.
import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { FixProofSchema, type FixProof } from "./types";

export type VerifyResult = { ok: true } | { ok: false; error: string };

export function sha256Hex(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

function mac(spec: string, exitCode: number, diffHash: string, secret: string): string {
  return createHmac("sha256", secret).update(`${spec}\0${exitCode}\0${diffHash}`).digest("hex");
}

export function signProof(
  i: { spec: string; exitCode: number; diffHash: string },
  secret: string,
): FixProof {
  return { spec: i.spec, exitCode: i.exitCode, diffHash: i.diffHash, mac: mac(i.spec, i.exitCode, i.diffHash, secret) };
}

/** Fails closed: every check must pass, and the mac is compared in constant time. */
export function verifyProof(proof: FixProof | null, patch: string, secret: string | null): VerifyResult {
  if (secret === null || secret === "") return { ok: false, error: "no proof secret" };
  const parsed = FixProofSchema.safeParse(proof);
  if (!parsed.success) return { ok: false, error: "missing or malformed proof" };
  const p = parsed.data;
  if (p.exitCode !== 0) return { ok: false, error: "spec did not pass" };
  if (p.diffHash !== sha256Hex(patch)) return { ok: false, error: "patch does not match the proof" };

  const expected = Buffer.from(mac(p.spec, p.exitCode, p.diffHash, secret), "hex");
  const actual = Buffer.from(p.mac, "hex");
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
    return { ok: false, error: "proof signature is invalid" };
  }
  return { ok: true };
}
