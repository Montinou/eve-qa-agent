import { afterEach, describe, expect, it } from "vitest";
import { loadCatalog, railsFor } from "../agent/tools/select_tests";
import { releaseScenarios, useScenario } from "../evals/lib/fixtures";

afterEach(async () => {
  await releaseScenarios();
});

describe("eval scenario env reaches the tool steps", () => {
  it("steps read QA_AGENT_FIXTURES live from process.env after useScenario", async () => {
    const scenario = await useScenario("selection", { SELECTION_MIN_CONFIDENCE: "1" });
    expect(process.env.QA_AGENT_FIXTURES).toBe(scenario.dir);
    const loaded = await loadCatalog(undefined);
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) return;
    const payments = await railsFor(loaded.catalog, ["examples/demo-app/src/payments/refund.ts"], undefined);
    expect(payments).toMatchObject({ ok: true, selection: { mode: "subset", specs: ["tests/checkout.spec.ts"] } });
    const docs = await railsFor(loaded.catalog, ["examples/demo-app/docs/guide.md"], undefined);
    expect(docs).toMatchObject({ ok: true, selection: { mode: "none" } });
    const low = await railsFor(
      loaded.catalog,
      ["examples/demo-app/src/telemetry/exporter.ts"],
      { specs: ["tests/auth.spec.ts"], reasons: ["x"], confidence: 0.9 },
    );
    expect(low).toMatchObject({ ok: true, selection: { mode: "all" } });
    expect(low.ok && low.selection.reasons[0]).toMatch(/^fallback: confidence/);
  });

  it("a second scenario replaces the first and release restores the env", async () => {
    await useScenario("selection");
    const first = process.env.QA_AGENT_FIXTURES;
    await useScenario("base");
    expect(process.env.QA_AGENT_FIXTURES).not.toBe(first);
    await releaseScenarios();
    expect(process.env.QA_AGENT_FIXTURES).toBeUndefined();
  });
});
