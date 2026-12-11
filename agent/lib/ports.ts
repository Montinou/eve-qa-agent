import { type Config, getConfig } from "./config";
import { fixtureSource, httpJsonSource } from "./error-source";
import { createFixturePorts } from "./fixture-port";
import { createGitHubPort } from "./github-port";
import { slackNotifyPort } from "./notify-port";
import { httpProbePort } from "./probe-port";
import type { ErrorSource, Ports, ProbePort, TokenSource } from "./types";

export type GetPortsOptions = {
  /** Accepted so tools can pass `tokenSourceFor(ctx)`; the http error source asks it for a Connect bearer per request. */
  tokens?: TokenSource;
  env?: NodeJS.ProcessEnv;
  config?: Config;
};

function errorSourceFor(config: Config, tokens: TokenSource | undefined): ErrorSource | null {
  const source = config.errorSource;
  if (source === null) return null;
  if (source.kind === "fixture") return fixtureSource(source.path);
  if (tokens === undefined) return null;
  const { connector, scopes, audience } = source;
  return httpJsonSource(source.url, () =>
    tokens({ connector, scopes, ...(audience === null ? {} : { audience }) }),
  );
}

function probesFor(config: Config, tokens: TokenSource | undefined): ProbePort | null {
  if (config.integrityBaseUrl === null) return null;
  const connector = config.integrityConnector;
  // Rules with auth "none" never ask for a bearer, so the port exists without a token source;
  // a "connect" rule then fails visibly instead of the whole probe port disappearing.
  const bearer =
    tokens === undefined
      ? async (): Promise<string> => {
          throw new Error("probe token unavailable");
        }
      : () => tokens({ connector });
  return httpProbePort(config.integrityBaseUrl, bearer);
}

/**
 * With `QA_AGENT_FIXTURES` set, the fixture ports for that directory and nothing real is
 * constructed. Otherwise the real GitHub port, the configured error source, the integrity probe
 * port (when `GUARD_INTEGRITY_BASE_URL` is set; without a token source only `auth: "none"` probes work) and the Slack notify
 * port (when `GUARD_SLACK_CHANNEL` is set).
 */
export function getPorts(opts: GetPortsOptions = {}): Ports {
  const env = opts.env ?? process.env;
  const dir = env.QA_AGENT_FIXTURES;
  if (dir) return createFixturePorts(dir);
  const config = opts.config ?? getConfig(env);
  return {
    github: createGitHubPort(),
    errors: errorSourceFor(config, opts.tokens),
    probes: probesFor(config, opts.tokens),
    notify: config.guardSlackChannel === null ? null : slackNotifyPort(config.guardSlackChannel),
  };
}
