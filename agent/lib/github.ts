import { connectGitHubCredentials } from "@vercel/connect/eve";
import { GitHubApiError, callGitHubApi } from "eve/channels/github";
import { getConfig } from "./config";
import { GitHubPortError } from "./types";

const API_ORIGIN = "https://api.github.com";
const MAX_PAGES = 20;

type Call = typeof callGitHubApi;
type CallInput = Parameters<Call>[0];

export type GitHubRequest = {
  method: "GET" | "POST" | "PATCH";
  /** Relative to `/repos/{owner}/{repo}`, starting with `/`; may carry a query string. */
  path: string;
  body?: unknown;
  /** Overrides the Accept header, for example to follow an artifact redirect. */
  accept?: string;
};

export type GitHubRequestDeps = {
  call?: Call;
  credentials?: unknown;
  fetch?: typeof fetch;
};

function nextPath(link: string | null): string | null {
  if (!link) return null;
  for (const part of link.split(",")) {
    const m = /<([^>]+)>\s*;\s*rel="next"/.exec(part);
    if (!m) continue;
    const url = new URL(m[1]);
    if (url.origin !== API_ORIGIN) throw new GitHubPortError(502, "next page link leaves the GitHub API");
    return url.pathname + url.search;
  }
  return null;
}

/**
 * One GitHub REST call on the Connect installation token (`connectGitHubCredentials`), never a
 * token or App key from the environment. A GET that returns an array follows `Link: rel="next"`
 * and returns every page concatenated; a response that is not JSON or text comes back as bytes.
 */
export async function githubRequest<T>(
  repo: { owner: string; repo: string },
  req: GitHubRequest,
  deps: GitHubRequestDeps = {},
): Promise<T> {
  const call = deps.call ?? callGitHubApi;
  const credentials = (deps.credentials ??
    connectGitHubCredentials(getConfig().githubConnector)) as CallInput["credentials"];
  const baseFetch = deps.fetch ?? fetch;
  const seen: { link: string | null; bytes: Uint8Array | null } = { link: null, bytes: null };
  const capturing = async (url: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const headers = req.accept
      ? { ...(init?.headers as Record<string, string> | undefined), accept: req.accept }
      : init?.headers;
    const res = await baseFetch(url, { ...init, headers });
    seen.link = res.headers.get("link");
    const type = res.headers.get("content-type") ?? "";
    if (res.ok && type && !/json|text/i.test(type)) {
      seen.bytes = new Uint8Array(await res.arrayBuffer());
      return new Response(null, { status: res.status, headers: res.headers });
    }
    return res;
  };

  let path = `/repos/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.repo)}${req.path}`;
  let pages: unknown[] | null = null;
  for (let page = 0; page < MAX_PAGES; page++) {
    seen.link = null;
    seen.bytes = null;
    let res: Awaited<ReturnType<Call>>;
    try {
      res = await call({
        api: { fetch: capturing as typeof fetch },
        credentials,
        method: req.method,
        path,
        body: req.body as CallInput["body"],
      });
    } catch (e) {
      if (e instanceof GitHubApiError) throw new GitHubPortError(e.status, e.message);
      throw e;
    }
    if (seen.bytes) return seen.bytes as T;
    if (req.method !== "GET" || !Array.isArray(res.body)) return res.body as T;
    pages = [...(pages ?? []), ...res.body];
    const next = nextPath(seen.link);
    if (!next) return pages as T;
    path = next;
  }
  throw new GitHubPortError(502, "too many pages");
}
