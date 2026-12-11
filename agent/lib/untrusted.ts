// Neutralises text that came from a test report, an error event, a probe, the
// investigator or a model before it enters a GitHub issue, comment or Slack message.

export type NeutraliseTarget = "github" | "slack";

const ZERO_WIDTH_SPACE = "​";
const COMMENT_DELIMITER = /<!--|-->/g;

/**
 * Removes HTML comment delimiters (repeatedly, so nested forms like `<!-<!---->-`
 * cannot re-form one), defuses @mentions with a zero-width space, and for Slack
 * escapes the characters Slack's mrkdwn parser reads as markup.
 */
export function neutralise(text: string, target: NeutraliseTarget): string {
  let out = text;
  let previous: string;
  do {
    previous = out;
    out = out.replace(COMMENT_DELIMITER, "");
  } while (out !== previous);

  out = out.replace(/@/g, `@${ZERO_WIDTH_SPACE}`);

  if (target === "slack") {
    out = out.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  }
  return out;
}
