import { connect } from "@vercel/connect/eve";
import type { TokenRequest, TokenSource } from "./types";

type TokenParams = { scopes?: string[]; resources?: string[]; audience?: string[] };

// Only the request fields that are set reach tokenParams; audience is a string
// in TokenRequest and a string[] in @vercel/connect.
export function connectProvider(req: TokenRequest): ReturnType<typeof connect> {
  const tokenParams: TokenParams = {};
  if (req.scopes !== undefined) tokenParams.scopes = req.scopes;
  if (req.resources !== undefined) tokenParams.resources = req.resources;
  if (req.audience !== undefined) tokenParams.audience = [req.audience];
  return connect({ connector: req.connector, principalType: "app", tokenParams });
}

export function tokenSourceFor(ctx: { getToken(provider: unknown): Promise<unknown> }): TokenSource {
  return async (req) => {
    const result = await ctx.getToken(connectProvider(req));
    const token =
      typeof result === "string"
        ? result
        : result && typeof result === "object"
          ? (result as { token?: unknown }).token
          : undefined;
    if (typeof token !== "string" || token.length === 0) {
      throw new Error("connect token unavailable");
    }
    return token;
  };
}

export async function withToken<T>(
  source: TokenSource,
  req: TokenRequest,
  use: (token: string) => Promise<T>,
): Promise<T> {
  const token = await source(req);
  try {
    return await use(token);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const safe = new Error(redactLocal(message, token));
    if (error instanceof Error) safe.name = error.name;
    throw safe;
  }
}

// swap for redact() from ./secrets.ts once both are merged
const TOKEN_SHAPES: RegExp[] = [
  /\bgh[posu]_[A-Za-z0-9]{20,}/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}/g,
  /\bxox[abpr]-[A-Za-z0-9-]{8,}/g,
  /\bsk-[A-Za-z0-9_-]{20,}/g,
  /\bBearer\s+[A-Za-z0-9._~+/=-]{20,}/g,
];

function redactLocal(text: string, token: string): string {
  let out = token.length > 0 ? text.split(token).join("[redacted]") : text;
  for (const shape of TOKEN_SHAPES) out = out.replace(shape, "[redacted]");
  return out;
}
