import { createFixturePorts } from "./fixture-port";
import { createGitHubPort } from "./github-port";
import type { Ports, TokenSource } from "./types";

export type GetPortsOptions = {
  /** Accepted so tools can pass `tokenSourceFor(ctx)`; later phases hand it to the error source and probes. */
  tokens?: TokenSource;
  env?: NodeJS.ProcessEnv;
};

/**
 * With `QA_AGENT_FIXTURES` set, the fixture ports for that directory and nothing real is
 * constructed. Otherwise the real GitHub port; phases 7 and 10 fill `errors`, `probes`, `notify`.
 */
export function getPorts(opts: GetPortsOptions = {}): Ports {
  const dir = (opts.env ?? process.env).QA_AGENT_FIXTURES;
  if (dir) return createFixturePorts(dir);
  return { github: createGitHubPort(), errors: null, probes: null, notify: null };
}
