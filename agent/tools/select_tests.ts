import { defineWorkflowTool } from "eve/tools";
import { z } from "zod";
import { type Caller, type Via, authorizeCaller } from "../lib/authorize";
import { getConfig } from "../lib/config";
import { getPorts } from "../lib/ports";
import { type Failed, guard } from "../lib/result";
import { applyGuardRails, matchFiles } from "../lib/selection";
import {
  type Catalog,
  CatalogSchema,
  type Selection,
  type SelectionProposal,
  SelectionProposalSchema,
} from "../lib/types";

export type AuthorizeResult = { ok: true; via: Via } | { ok: false; error: string };
export type LoadResult = { ok: true; catalog: Catalog } | { ok: false; error: string };
export type SelectResult = { ok: true; selection: Selection } | Failed;

const fail = (error: string) => ({ ok: false as const, error });

/** First step of every run: a refused caller never reaches loadCatalog or the selector. */
export async function authorize(caller: Caller): Promise<AuthorizeResult> {
  "use step";
  const result = await guard(async () => {
    const cfg = getConfig();
    const ports = getPorts();
    return authorizeCaller("select_tests", caller, {
      cfg,
      getPermission: (login) => ports.github.getPermission(login),
    });
  });
  return result.ok ? result.value : result;
}

/** Reads the catalog at the requested ref (default branch when none) and checks it against CatalogSchema. */
export async function loadCatalog(ref: string | undefined): Promise<LoadResult> {
  "use step";
  const result = await guard(async (): Promise<LoadResult> => {
    const cfg = getConfig();
    const text = await getPorts().github.getFile(cfg.catalogPath, ref ?? cfg.defaultBranch);
    if (text === null) return fail("catalog not found");
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      return fail("catalog is not valid JSON");
    }
    const checked = CatalogSchema.safeParse(json);
    return checked.success ? { ok: true, catalog: checked.data } : fail("catalog does not match CatalogSchema");
  });
  return result.ok ? result.value : result;
}

/** Changed files under the app root that no catalog spec covers. */
export async function uncoveredFiles(catalog: Catalog, files: string[]): Promise<{ ok: true; uncovered: string[] } | Failed> {
  "use step";
  const result = await guard(async () => matchFiles(catalog, files, getConfig().appRoot).uncovered);
  return result.ok ? { ok: true, uncovered: result.value } : result;
}

/** Applies the guard rails; the selector proposal is undefined when the selector was not asked or failed. */
export async function railsFor(
  catalog: Catalog,
  files: string[],
  proposal: SelectionProposal | undefined,
): Promise<SelectResult> {
  "use step";
  const result = await guard(async () => {
    const cfg = getConfig();
    return applyGuardRails(catalog, files, proposal, {
      appRoot: cfg.appRoot,
      minConfidence: cfg.selectionMinConfidence,
    });
  });
  return result.ok ? { ok: true, selection: result.value } : result;
}

function selectorMessage(catalog: Catalog, uncovered: string[]): string {
  return JSON.stringify({ entries: catalog.entries, uncovered });
}

export default defineWorkflowTool({
  description:
    "Select which Playwright specs to run for a set of changed files. Returns the specs to run and the reasons. " +
    "Files no spec covers go to the test-selector subagent; any failure falls back to running every spec.",
  inputSchema: z.object({ files: z.array(z.string()), ref: z.string().optional() }),
  async execute({ files, ref }, ctx) {
    "use workflow";
    const auth = await authorize(ctx.session.auth.current);
    if (!auth.ok) return auth;

    const loaded = await loadCatalog(ref);
    if (!loaded.ok) return loaded;
    const { catalog } = loaded;

    const scan = await uncoveredFiles(catalog, files);
    if (!scan.ok) return scan;
    if (scan.uncovered.length === 0) return railsFor(catalog, files, undefined);

    let proposal: SelectionProposal | undefined;
    try {
      const response = await ctx.agent("test-selector").send(selectorMessage(catalog, scan.uncovered), {
        outputSchema: SelectionProposalSchema,
        signal: ctx.abortSignal,
      });
      const turn = await response.result();
      const checked = SelectionProposalSchema.safeParse(turn.data);
      if (turn.status === "completed" && checked.success) proposal = checked.data;
    } catch {
      proposal = undefined;
    }
    return railsFor(catalog, files, proposal);
  },
});
