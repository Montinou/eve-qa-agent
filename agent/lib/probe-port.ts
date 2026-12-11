import { redact } from "./secrets";
import type { ProbePort } from "./types";

const DEFAULT_TIMEOUT_MS = 10_000;

type HttpDeps = { fetch?: typeof fetch; timeoutMs?: number };

// A probe path is joined onto the configured base, so it must stay a plain absolute path:
// no scheme, no authority (`//`), no traversal, no backslash or control character, and no
// percent-encoded dot, slash or backslash that a server could decode into one of those.
const UNSAFE_CHARS = /[\\\u0000- \u007f]|%(2e|2f|5c)/i;

export function isSafeProbePath(path: string): boolean {
  return (
    path.startsWith("/") &&
    !path.includes("//") &&
    !path.includes("..") &&
    !path.includes("://") &&
    !UNSAFE_CHARS.test(path)
  );
}

/**
 * `GET baseUrl + path`. `auth: "connect"` resolves the Connect bearer just before the request,
 * after the path is validated; `"none"` never calls the bearer callback. Errors carry a status or
 * a fixed phrase, never a response body, header, url or the token, and pass through `redact` as a
 * last line of defence.
 */
export function httpProbePort(
  baseUrl: string,
  bearer: () => Promise<string>,
  deps: HttpDeps = {},
): ProbePort {
  const doFetch = deps.fetch ?? fetch;
  const timeoutMs = deps.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  return {
    async getJson(path, auth) {
      if (!isSafeProbePath(path)) throw new Error("invalid probe path");

      let base: URL;
      try {
        base = new URL(baseUrl);
      } catch {
        throw new Error("invalid probe base url");
      }
      const target = new URL(baseUrl + path);
      if (target.origin !== base.origin) throw new Error("invalid probe path");

      const headers: Record<string, string> = { accept: "application/json" };
      if (auth === "connect") {
        try {
          headers.authorization = `Bearer ${await bearer()}`;
        } catch {
          throw new Error("probe token unavailable");
        }
      }

      const controller = new AbortController();
      let timer: ReturnType<typeof setTimeout> | undefined;
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          controller.abort();
          reject(new Error("probe request timed out"));
        }, timeoutMs);
      });
      try {
        const work = (async () => {
          let res: Response;
          try {
            res = await doFetch(target.toString(), {
              method: "GET",
              headers,
              redirect: "error",
              signal: controller.signal,
            });
          } catch {
            throw new Error("probe request failed");
          }
          if (!res.ok) throw new Error(`probe returned status ${res.status}`);
          try {
            return (await res.json()) as unknown;
          } catch {
            throw new Error("probe returned invalid JSON");
          }
        })();
        work.catch(() => {}); // a request that loses the race must not become an unhandled rejection
        return await Promise.race([work, timeout]);
      } catch (error) {
        throw new Error(redact(error instanceof Error ? error.message : "probe request failed"));
      } finally {
        clearTimeout(timer);
      }
    },
  };
}
