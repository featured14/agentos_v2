import { describe, expect, it } from "vitest";
import { buildGraph, selectAffected } from "../scripts/affected.mjs";

const graph = buildGraph([
  [
    "src/provider/index.ts",
    'export const manifest = { id: "service", dependencies: [] };',
  ],
  [
    "src/consumer/index.ts",
    'export const manifest = { id: "consumer", dependencies: ["service"] };',
  ],
  ["src/ui/index.ts", 'export { manifest } from "../consumer";'],
  ["tests/consumer.test.ts", 'import { manifest } from "../src/consumer";'],
  ["tests/ui.test.ts", 'import "../src/ui";'],
  ["tests/provider.test.ts", 'const worker = "out/provider/worker.js";'],
  ["tests/other.test.ts", 'import "../src/other";'],
]);

describe("affected test selection", () => {
  it("includes transitive import and manifest dependents, but not unrelated tests", () => {
    const changed = ["src/provider/deleted.ts"];
    const unit = selectAffected(changed, graph, "unit");
    expect(unit.files).toEqual([
      "tests/consumer.test.ts",
      "tests/provider.test.ts",
      "tests/ui.test.ts",
    ]);
    const e2e = selectAffected(changed, graph, "e2e");
    expect([...e2e.modules]).toEqual([
      ["provider", "src/provider/deleted.ts"],
      ["consumer", "depends on provider"],
      ["ui", "depends on consumer"],
    ]);
  });

  it.each([
    "src/core/bus.ts",
    "src/shared/contract.ts",
    "src/native/helper.c",
    "package.json",
    "scripts/build.mjs",
    "tsconfig.renderer.json",
  ])("runs both full suites for %s", (file) => {
    for (const mode of ["unit", "e2e"])
      expect(selectAffected([file], graph, mode)).toEqual({ all: file });
  });

  it("skips docs in both suites", () => {
    for (const mode of ["unit", "e2e"]) {
      expect(
        selectAffected(["README.md", "docs/architecture.md"], graph, mode),
      ).toEqual({ modules: new Map(), files: [] });
    }
  });

  it("includes edited test files directly and ignores edits for the other suite", () => {
    const changed = [
      "tests/other.test.ts",
      "tests/deleted.test.ts",
      "e2e/shell.spec.ts",
    ];
    expect(selectAffected(changed, graph, "unit").files).toEqual([
      "tests/other.test.ts",
    ]);
    expect(selectAffected(changed, graph, "e2e").files).toEqual([
      "e2e/shell.spec.ts",
    ]);
  });

  it("runs all e2e specs for harness edits without running unit tests", () => {
    expect(selectAffected(["e2e/main.ts"], graph, "e2e")).toEqual({
      all: "e2e/main.ts",
    });
    expect(selectAffected(["e2e/main.ts"], graph, "unit").files).toEqual([]);
  });

  it("includes a module that launches a built worker without importing it", () => {
    const graph = buildGraph([
      ["src/agent/host.ts", ""],
      ["src/main/app.ts", 'join(output, "agent/host.js");'],
    ]);
    const { modules } = selectAffected(["src/agent/host.ts"], graph, "e2e");
    expect([...modules]).toEqual([
      ["agent", "src/agent/host.ts"],
      ["main", "depends on agent"],
    ]);
  });
});
