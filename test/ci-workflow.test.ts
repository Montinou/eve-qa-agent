import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const workflow = readFileSync(
  new URL("../.github/workflows/ci.yml", import.meta.url),
  "utf8",
);

describe("CI workflow", () => {
  it("is named CI", () => {
    expect(workflow).toMatch(/^name: CI\s*$/m);
  });

  it("triggers on push to main and on pull_request", () => {
    expect(workflow).toMatch(/^on:[\s\S]*^\s+push:[\s\S]*^\s+branches:\s*\[?\s*main/m);
    expect(workflow).toMatch(/^\s+pull_request:/m);
  });

  it("grants only contents: read", () => {
    const block = workflow.match(/^permissions:\s*\n((?:[ \t]+.*\n?)*)/m);
    expect(block).not.toBeNull();
    const entries = block![1]
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line.length > 0);
    expect(entries).toEqual(["contents: read"]);
  });

  it("runs typecheck, test and build in that order", () => {
    const typecheck = workflow.indexOf("npm run typecheck");
    const test = workflow.indexOf("npm test");
    const build = workflow.indexOf("npm run build");
    expect(typecheck).toBeGreaterThan(-1);
    expect(test).toBeGreaterThan(typecheck);
    expect(build).toBeGreaterThan(test);
  });

  it("uses node-version 24", () => {
    expect(workflow).toMatch(/node-version:\s*['"]?24['"]?\s*$/m);
  });

  it("contains no secrets context", () => {
    expect(workflow).not.toMatch(/\$\{\{\s*secrets\./);
    expect(workflow).not.toMatch(/\bsecrets\b/);
  });
});
