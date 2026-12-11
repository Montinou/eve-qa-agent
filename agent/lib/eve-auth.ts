import { type AuthFn, localDev, oidc, vercelOidc } from "eve/channels/auth";
import type { EveAuthResult } from "eve/channels/eve";
import type { Config } from "./config";

export const GITHUB_ACTIONS_ISSUER = "https://token.actions.githubusercontent.com";

/**
 * Adds tool-stub permission to a result the wrapped entry admits. Only the localDev entry is
 * wrapped; the request cannot grant the permission, only the verified entry can.
 */
export function withToolStubs(auth: AuthFn<Request>): AuthFn<Request, EveAuthResult> {
  return async (request) => {
    const admitted = await auth(request);
    return admitted ? { ...admitted, allowToolStubs: true } : admitted;
  };
}

/**
 * The inbound auth walk for the eve channel. The GitHub Actions OIDC entry is pinned to one
 * audience, one repository and one workflow. It is omitted when either the audience or the
 * repository is unset, so CI callers are rejected instead of admitted by a loose match.
 */
export function buildEveAuth(cfg: Pick<Config, "ciAudience" | "ciRepository" | "ciWorkflow">): AuthFn<Request>[] {
  const entries: AuthFn<Request>[] = [vercelOidc()];
  if (cfg.ciAudience !== null && cfg.ciRepository !== null) {
    entries.push(
      oidc({
        issuer: GITHUB_ACTIONS_ISSUER,
        audiences: [cfg.ciAudience],
        claims: { repository: [cfg.ciRepository], workflow: [cfg.ciWorkflow] },
      }),
    );
  }
  entries.push(withToolStubs(localDev()));
  return entries;
}
