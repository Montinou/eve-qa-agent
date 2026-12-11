// Network policy and the read-only GitHub checkout lease for the fixer sandbox. The token is minted
// by Vercel Connect, checked as read-only, and applied at the network boundary only: it never
// enters a command, a return value or an error.
import type { Config } from "./config";
import { withToken } from "./connect-token";
import { REPO_ROOT } from "./fixer-guard";
import type { SandboxLike } from "./fixer-tools";
import { redact } from "./secrets";
import { toErrorMessage, type Failed } from "./result";
import type { TokenRequest, TokenSource } from "./types";

export const ALLOWED_HOSTS: readonly string[] = [
  "github.com",
  "registry.npmjs.org",
  "cdn.playwright.dev",
  "playwright.download.prss.microsoft.com",
];

// Confirmed by eve's own checkout capability, which requests ["contents:read", "metadata:read"].
export const READ_ONLY_SCOPE: string | null = "contents:read";

// Chromium system libraries for the environment's prepare. No --with-deps: that also downloads browsers.
export const PREPARE_COMMANDS: string[] = ["npx playwright install-deps chromium"];

export type NetworkRule = { transform?: { headers: Record<string, string> }[] };
export type NetworkPolicy = { allow: Record<string, NetworkRule[]> };

export type CheckoutDeps = {
  isPublic(repoUrl: string): Promise<boolean>;
  isLocalSandbox: boolean;
  tokens: TokenSource;
  tokenPermissions(token: string): Promise<Record<string, string> | null>;
  setLease(policy: unknown, options: { persist: false }): Promise<void>;
  cfg: Pick<Config, "githubConnector">;
  // Test seam: defaults to READ_ONLY_SCOPE when absent.
  readOnlyScope?: string | null;
};

const REPO_URL = /^https:\/\/github\.com\/([A-Za-z0-9_][A-Za-z0-9_.-]*)\/([A-Za-z0-9_][A-Za-z0-9_.-]*)$/;
const SHA = /^[0-9a-f]{7,40}$/i;

function parseRepoUrl(repoUrl: string): { owner: string; repo: string } | null {
  const match = REPO_URL.exec(repoUrl);
  if (match === null || match[2].endsWith(".git")) return null;
  return { owner: match[1], repo: match[2] };
}

export function openPolicy(): NetworkPolicy {
  const allow = Object.fromEntries(ALLOWED_HOSTS.map((host): [string, NetworkRule[]] => [host, []]));
  return { allow };
}

export function checkoutLease(token: string): NetworkPolicy {
  const policy = openPolicy();
  const basic = Buffer.from(`x-access-token:${token}`).toString("base64");
  policy.allow["github.com"] = [{ transform: [{ headers: { authorization: `Basic ${basic}` } }] }];
  return policy;
}

export function checkoutTokenRequest(
  cfg: Pick<Config, "githubConnector">,
  repo: string,
  scope: string | null = READ_ONLY_SCOPE,
): TokenRequest | null {
  if (scope === null || scope.includes("write")) return null;
  return { connector: cfg.githubConnector, scopes: [scope], resources: [repo] };
}

export function assertReadOnly(
  perms: Record<string, string> | null,
): { ok: true } | { ok: false; error: string } {
  if (perms === null || Object.keys(perms).length === 0) return { ok: false, error: "token permissions unknown" };
  if (perms.contents !== "read") return { ok: false, error: "token contents permission is not read" };
  const writable = Object.keys(perms).find((name) => perms[name] === "write" || perms[name] === "admin");
  return writable === undefined ? { ok: true } : { ok: false, error: `token holds ${writable} write access` };
}

export function checkoutCommands(repoUrl: string, sha: string): string[] {
  return [
    `git clone ${repoUrl} ${REPO_ROOT}`,
    `cd ${REPO_ROOT} && git checkout ${sha}`,
    `cd ${REPO_ROOT} && npm ci --ignore-scripts`,
    `cd ${REPO_ROOT} && npx playwright install chromium`,
  ];
}

// Reads the repository role flags GitHub reports for the installation repositories the token reaches.
// Those flags say only whether the token can write contents, so every other permission is unseen here.
export async function tokenPermissions(
  token: string,
  fetchFn: typeof fetch = fetch,
): Promise<Record<string, string> | null> {
  const response = await fetchFn("https://api.github.com/installation/repositories", {
    headers: { authorization: `Bearer ${token}`, accept: "application/vnd.github+json" },
  });
  if (!response.ok) return null;
  const body = (await response.json()) as { repositories?: { permissions?: Record<string, unknown> }[] };
  const repos = body.repositories ?? [];
  if (repos.length === 0) return null;
  let writable = false;
  for (const repo of repos) {
    const perms = repo.permissions;
    if (perms === undefined || perms.pull !== true) return null;
    if (perms.push === true || perms.admin === true || perms.maintain === true) writable = true;
  }
  return { contents: writable ? "write" : "read" };
}

// Unauthenticated: a 200 with private false is public; anything else counts as private.
export async function isPublicRepo(repoUrl: string, fetchFn: typeof fetch): Promise<boolean> {
  const repo = parseRepoUrl(repoUrl);
  if (repo === null) return false;
  try {
    const response = await fetchFn(`https://api.github.com/repos/${repo.owner}/${repo.repo}`, {
      headers: { accept: "application/vnd.github+json" },
    });
    if (response.status !== 200) return false;
    const body = (await response.json()) as { private?: unknown };
    return body.private === false;
  } catch {
    return false;
  }
}

async function leaseCheckout(repo: string, deps: CheckoutDeps): Promise<Failed | null> {
  if (deps.isLocalSandbox) return { ok: false, error: "private repositories need the Vercel sandbox" };
  const scope = deps.readOnlyScope === undefined ? READ_ONLY_SCOPE : deps.readOnlyScope;
  const req = checkoutTokenRequest(deps.cfg, repo, scope);
  if (req === null) {
    return { ok: false, error: "no read-only GitHub scope confirmed; private repositories are not supported" };
  }
  return withToken(deps.tokens, req, async (token): Promise<Failed | null> => {
    const check = assertReadOnly(await deps.tokenPermissions(token));
    if (!check.ok) return { ok: false, error: "checkout token is not read-only" };
    await deps.setLease(checkoutLease(token), { persist: false });
    return null;
  });
}

// The first failing command ends the run. Command output is redacted before it is returned.
async function runCheckoutCommands(
  input: { repoUrl: string; sha: string },
  sandbox: SandboxLike,
): Promise<{ ok: true } | Failed> {
  for (const command of checkoutCommands(input.repoUrl, input.sha)) {
    const run = await sandbox.run({ command });
    if (run.exitCode !== 0) {
      const output = (run.stderr || run.stdout).slice(0, 500);
      return { ok: false, error: redact(`${command} exited with ${run.exitCode}: ${output}`) };
    }
  }
  return { ok: true };
}

// Replaces the checkout lease with the open policy, so the github.com header does not outlive the checkout.
async function withdrawLease(deps: CheckoutDeps): Promise<Failed | null> {
  try {
    await deps.setLease(openPolicy(), { persist: false });
    return null;
  } catch (e) {
    return { ok: false, error: toErrorMessage(e) };
  }
}

/**
 * Checks out the repo in the sandbox: public repos need no token, private ones need the read-only lease.
 * A plain helper with no step marker: the caller's top-level step builds the sandbox and tokens, because
 * eve passes a step only serializable values.
 */
export async function runPrepareCheckout(
  input: { repoUrl: string; sha: string },
  sandbox: SandboxLike,
  deps: CheckoutDeps,
): Promise<{ ok: true } | Failed> {
  const repo = parseRepoUrl(input.repoUrl);
  if (repo === null) return { ok: false, error: "repoUrl must be https://github.com/<owner>/<repo>" };
  if (!SHA.test(input.sha)) return { ok: false, error: "sha must be 7 to 40 hex characters" };
  let leased = false;
  let outcome: { ok: true } | Failed;
  try {
    if (!(await deps.isPublic(input.repoUrl))) {
      const refused = await leaseCheckout(`${repo.owner}/${repo.repo}`, deps);
      if (refused !== null) return refused;
      leased = true;
    }
    outcome = await runCheckoutCommands(input, sandbox);
  } catch (e) {
    outcome = { ok: false, error: toErrorMessage(e) };
  }
  if (!leased) return outcome;
  // A withdrawal failure takes precedence: it leaves the read-only token live on the VM.
  return (await withdrawLease(deps)) ?? outcome;
}
