// The fixer's own sandbox, and the helpers every fixer tool shares to reach it. The repository is
// cloned by prepare_checkout at run time, not at image build, so the build needs no credential.
import { DefaultSandbox, defineSandbox, type SandboxNetworkPolicy, type SandboxSession } from "eve/sandbox";
import { openPolicy, PREPARE_COMMANDS } from "../../../lib/fixer-network";
import type { FixerDeps, SandboxLike } from "../../../lib/fixer-tools";
import { redact } from "../../../lib/secrets";
import { neutralise } from "../../../lib/untrusted";

// required: `eve build` prepares this export before any session exists
export const environment = DefaultSandbox.environment({
  prepare: async (sandbox) => {
    for (const command of PREPARE_COMMANDS) {
      const result = await sandbox.run({ command });
      if (result.exitCode !== 0) throw new Error(`${command} exited with ${result.exitCode}`);
    }
  },
});

// The open policy lists the allowed hosts and nothing else. A Docker or just-bash sandbox cannot
// enforce a domain policy, so opening one there fails instead of running with open egress.
export default defineSandbox(() => environment.open({ networkPolicy: openPolicy() as unknown as SandboxNetworkPolicy }));

export const FIXER_TOKEN_SHAPE_ERROR = "the diff contains a token-shaped string";
export const FIXER_FILE_TOKEN_SHAPE_ERROR = "the file contains a token-shaped string, so it is not returned";

/** For the tools that never run a spec: the logic takes deps, but read and diff use none of them, and write uses only appRoot (its path check). */
export const NO_SPEC_RUNS: FixerDeps = { appRoot: "", proofSecret: null, runLimiter: { take: () => false } };

/** What a tool needs from eve's context: the session's own sandbox. */
export type SandboxSource = { getSandbox(): Promise<SandboxSession> };

/** Adapts an eve session to the narrow interface the guarded logic takes. A missing file throws, as SandboxLike expects. */
export function toSandboxLike(session: SandboxSession): SandboxLike {
  return {
    async readTextFile({ path }) {
      const text = await session.readTextFile({ path });
      if (text === null) throw new Error(`file not found: ${path}`);
      return text;
    },
    async writeTextFile({ path, content }) {
      await session.writeTextFile({ path, content });
    },
    async run({ command }) {
      const result = await session.run({ command });
      return { exitCode: result.exitCode, stdout: result.stdout, stderr: result.stderr };
    },
  };
}

export async function fixerSandbox(ctx: SandboxSource): Promise<SandboxLike> {
  return toSandboxLike(await ctx.getSandbox());
}

/** Text that came out of the sandbox and may later reach a comment: secrets redacted, mentions and comment delimiters defused. */
export function sanitiseOutput(text: string): string {
  return neutralise(redact(text), "github");
}
