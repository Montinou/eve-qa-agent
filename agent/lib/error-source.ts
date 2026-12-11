import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { redact } from "./secrets";
import { type ErrorEvent, ErrorEventSchema, type ErrorSource } from "./types";

export const MAX_EVENTS = 500;
const MAX_COUNT = 1_000_000;
const DEFAULT_TIMEOUT_MS = 10_000;

// Counts come from an external feed: anything that is not a finite number becomes 1.
function clampCount(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return 1;
  return Math.min(MAX_COUNT, Math.max(1, Math.trunc(value)));
}

function timeOf(event: ErrorEvent): number {
  const t = Date.parse(event.at);
  return Number.isNaN(t) ? Number.NEGATIVE_INFINITY : t;
}

/** Parses an untrusted feed: invalid and duplicate items are dropped, the newest MAX_EVENTS kept. */
export function sanitizeEvents(raw: unknown): ErrorEvent[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const events: ErrorEvent[] = [];
  for (const item of raw) {
    if (item === null || typeof item !== "object" || Array.isArray(item)) continue;
    const candidate: Record<string, unknown> = { ...item };
    if (Object.hasOwn(candidate, "count")) candidate.count = clampCount(candidate.count);
    const parsed = ErrorEventSchema.safeParse(candidate);
    if (!parsed.success || seen.has(parsed.data.id)) continue;
    seen.add(parsed.data.id);
    events.push(parsed.data);
  }
  if (events.length <= MAX_EVENTS) return events;
  const keep = new Set(
    events
      .map((event, index) => ({ index, at: timeOf(event) }))
      .sort((a, b) => b.at - a.at || b.index - a.index)
      .slice(0, MAX_EVENTS)
      .map((entry) => entry.index),
  );
  return events.filter((_, index) => keep.has(index));
}

/** Non-negative finite integers only; Object.fromEntries keeps a `__proto__` key an own property. */
export function sanitizeVolume(raw: unknown): Record<string, number> {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return {};
  return Object.fromEntries(
    Object.entries(raw).filter(
      (entry): entry is [string, number] =>
        typeof entry[1] === "number" && Number.isInteger(entry[1]) && entry[1] >= 0,
    ),
  );
}

// A feed is either an array of events or { events, volume? }.
function splitBody(body: unknown): { events: ErrorEvent[]; volume: Record<string, number> } {
  if (Array.isArray(body)) return { events: sanitizeEvents(body), volume: {} };
  if (body !== null && typeof body === "object") {
    const { events, volume } = body as { events?: unknown; volume?: unknown };
    return { events: sanitizeEvents(events), volume: sanitizeVolume(volume) };
  }
  return { events: [], volume: {} };
}

// Error messages never echo file content or the path.
function readFixture(file: string): unknown {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    throw new Error("error source fixture is not valid JSON");
  }
}

/**
 * Reads `errors/events.json` and, when present, `errors/volume.json` under `dir`. `since` is not
 * applied: a fixture holds exactly the events a scenario wants the guard to see.
 */
export function fixtureSource(dir: string): ErrorSource {
  return {
    async fetchSince() {
      return splitBody(readFixture(join(dir, "errors", "events.json"))).events;
    },
    async volumeSince() {
      const file = join(dir, "errors", "volume.json");
      return existsSync(file) ? sanitizeVolume(readFixture(file)) : {};
    },
  };
}

type HttpDeps = { fetch?: typeof fetch; timeoutMs?: number };

/**
 * `GET <url>?since=<iso>` with a Connect bearer. Errors carry a status or a fixed phrase, never a
 * response body, header, url or the token, and pass through `redact` as a last line of defence.
 */
export function httpJsonSource(
  url: string,
  bearer: () => Promise<string>,
  deps: HttpDeps = {},
): ErrorSource {
  const doFetch = deps.fetch ?? fetch;
  const timeoutMs = deps.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  async function request(since: string): Promise<unknown> {
    let target: URL;
    try {
      target = new URL(url);
    } catch {
      throw new Error("error source url is invalid");
    }
    target.searchParams.set("since", since);

    let token: string;
    try {
      token = await bearer();
    } catch {
      throw new Error("error source token unavailable");
    }

    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(new Error("error source request timed out"));
      }, timeoutMs);
    });
    try {
      const work = (async () => {
        let res: Response;
        try {
          res = await doFetch(target.toString(), {
            method: "GET",
            headers: { authorization: `Bearer ${token}`, accept: "application/json" },
            redirect: "error",
            signal: controller.signal,
          });
        } catch {
          throw new Error("error source request failed");
        }
        if (!res.ok) throw new Error(`error source returned status ${res.status}`);
        try {
          return (await res.json()) as unknown;
        } catch {
          throw new Error("error source returned invalid JSON");
        }
      })();
      work.catch(() => {}); // a request that loses the race must not become an unhandled rejection
      return await Promise.race([work, timeout]);
    } catch (error) {
      throw new Error(redact(error instanceof Error ? error.message : "error source request failed"));
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    async fetchSince(iso) {
      return splitBody(await request(iso)).events;
    },
    async volumeSince(iso) {
      return splitBody(await request(iso)).volume;
    },
  };
}
