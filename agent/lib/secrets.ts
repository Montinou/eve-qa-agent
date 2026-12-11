// Token-shaped strings that must never reach a log, an issue, a comment or a Slack message.
// Patterns are non-global so `test()` is stateless; `redact()` clones them with the `g` flag.

const REDACTED = "[redacted]";

export const TOKEN_PATTERNS: RegExp[] = [
  /\bghp_[A-Za-z0-9]+/,
  /\bgho_[A-Za-z0-9]+/,
  /\bghs_[A-Za-z0-9]+/,
  /\bghu_[A-Za-z0-9]+/,
  /\bgithub_pat_[A-Za-z0-9_]+/,
  /\bxox[abpr]-[A-Za-z0-9-]+/,
  // Length floor keeps package names such as `sk-learn` out of the redaction.
  /\bsk-[A-Za-z0-9_-]{20,}/,
  /\bBearer\s+[A-Za-z0-9._~+/=-]{20,}/,
  /\bBasic\s+[A-Za-z0-9+/]{20,}={0,2}/,
  /\beyJ[A-Za-z0-9_-]+\.eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*/,
];

export function containsToken(text: string): boolean {
  return TOKEN_PATTERNS.some((pattern) => pattern.test(text));
}

export function redact(text: string): string {
  let out = text;
  for (const pattern of TOKEN_PATTERNS) {
    out = out.replace(new RegExp(pattern.source, "g"), REDACTED);
  }
  return out;
}
