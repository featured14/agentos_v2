import { expect, it, vi } from "vitest";
import { StartupChecks } from "../src/core/startup";
import { runtimeCheck } from "../src/main/runtime-checks";

it("publishes pending results, isolates probe failures and replaces results on retry", async () => {
  const run = vi
    .fn()
    .mockRejectedValueOnce(new Error("details for internal use only"))
    .mockResolvedValueOnce({ state: "pass", detail: "Healthy" });
  const checks = new StartupChecks([
    { id: "storage", label: "Storage", run },
    {
      id: "optional",
      label: "Optional",
      run: () => ({ state: "warning", detail: "Not available" }),
    },
  ]);
  const first = checks.run();
  expect(checks.run()).toBe(first);
  expect(checks.ready).toBe(false);
  expect(checks.status[0]?.state).toBe("pending");
  await first;
  expect(checks.status.map(({ state }) => state)).toEqual(["fail", "warning"]);
  expect(checks.status[0]?.detail).not.toContain("internal");
  await checks.run();
  expect(checks.ready).toBe(true);
  expect(run).toHaveBeenCalledTimes(2);
});

it("reports an optional CLI as missing without trying to run it", async () => {
  const version = vi.fn();
  const result = await runtimeCheck(
    "claude",
    "Claude Code",
    async () => undefined,
    version,
  ).run();
  expect(result).toMatchObject({
    state: "warning",
    detail: expect.stringContaining("Install Claude Code"),
  });
  expect(version).not.toHaveBeenCalled();
});

it("reports detected CLI path and version and never guesses sign-in status", async () => {
  const find = async () => "/usr/local/bin/codex";
  const run = vi.fn().mockResolvedValue("5.1.0");
  expect(await runtimeCheck("codex", "Codex", find, run).run()).toEqual({
    state: "pass",
    detail: "/usr/local/bin/codex · v5.1.0 · Sign-in not checked",
  });
  expect(run).toHaveBeenCalledWith("/usr/local/bin/codex");
  const unavailable = vi.fn().mockRejectedValue(new Error("internal"));
  expect(
    await runtimeCheck("codex", "Codex", find, unavailable).run(),
  ).toMatchObject({
    state: "warning",
    detail: expect.stringContaining("codex --version"),
  });
});
