import { redact } from "./secrets";

export type Failed = { ok: false; error: string };

// The message is redacted: a token-shaped string in an error never leaves this function.
export function toErrorMessage(e: unknown): string {
  return redact(rawMessage(e));
}

function rawMessage(e: unknown): string {
  if (e instanceof Error) return e.message;
  if (typeof e === "string") return e;
  try {
    return JSON.stringify(e) ?? String(e);
  } catch {
    return String(e);
  }
}

// Never throws and never exposes a stack: the error text is the redacted message only.
export async function guard<T>(
  fn: () => Promise<T>,
): Promise<({ ok: true } & { value: T }) | Failed> {
  try {
    return { ok: true, value: await fn() };
  } catch (e) {
    return { ok: false, error: toErrorMessage(e) };
  }
}
