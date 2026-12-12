import { expect, it, vi } from "vitest";
import { runtimeCheck, runtimeCheckRefresh } from "../src/main/runtime-checks";
import { StartupChecks } from "../src/core/startup";

it("reports an absent managed runtime as a warning with the in-app recovery location", async () => {
  const detect = vi.fn().mockResolvedValue(null);
  expect(await runtimeCheck("claude", "Claude Code", detect).run()).toEqual({
    state: "warning",
    detail: "Claude Code is unavailable. Check System > Updates.",
  });
  expect(detect).toHaveBeenCalledWith("claude");
});

it("coalesces late first publication while startup checks remain in flight", async () => {
  let releaseStorage!: () => void;
  let available = false;
  const detect = vi.fn(async () =>
    available ? { path: "/managed/claude", version: "1.0.0" } : null,
  );
  const checks = new StartupChecks([
    runtimeCheck("claude", "Claude Code", detect),
    {
      id: "storage",
      label: "Storage",
      run: async () => {
        await new Promise<void>((resolve) => {
          releaseStorage = resolve;
        });
        return { state: "pass", detail: "ready" };
      },
    },
  ]);
  const startup = checks.run();
  await vi.waitFor(() => expect(checks.status[0]!.state).toBe("warning"));
  const refreshed = vi.fn();
  const refresh = runtimeCheckRefresh(
    checks,
    () => startup,
    refreshed,
    () => false,
  );
  // Detection's startup deadline expired, but storage has not finished yet.
  available = true;
  refresh();
  refresh();
  releaseStorage();
  await startup;
  await vi.waitFor(() => expect(detect).toHaveBeenCalledTimes(2));
  releaseStorage();
  await vi.waitFor(() => expect(refreshed).toHaveBeenCalledOnce());
  expect(checks.status[0]!.state).toBe("pass");
});

it("reruns for a publication during a refresh and stops after shutdown", async () => {
  let release!: () => void;
  const run = vi.fn(
    () =>
      new Promise<void>((done) => {
        release = done;
      }),
  );
  let stopping = false;
  const refresh = runtimeCheckRefresh(
    { run },
    () => undefined,
    () => {},
    () => stopping,
  );
  refresh();
  await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(1));
  refresh();
  refresh();
  release();
  await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(2));
  stopping = true;
  refresh();
  release();
  await Promise.resolve();
  expect(run).toHaveBeenCalledTimes(2);
});
