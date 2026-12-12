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
  let releaseDetection!: () => void;
  let available = false;
  const detect = vi.fn(async () => {
    if (!available) return null;
    await new Promise<void>((resolve) => {
      releaseDetection = resolve;
    });
    return { path: "/managed/claude", version: "1.0.0" };
  });
  const detectCodex = vi.fn(async () => null);
  const storage = vi.fn(async () => {
    await new Promise<void>((resolve) => {
      releaseStorage = resolve;
    });
    return { state: "pass" as const, detail: "ready" };
  });
  const checks = new StartupChecks([
    runtimeCheck("claude", "Claude Code", detect),
    runtimeCheck("codex", "Codex", detectCodex),
    {
      id: "storage",
      label: "Storage",
      run: storage,
    },
  ]);
  const startup = checks.run();
  await vi.waitFor(() => expect(checks.status[0]!.state).toBe("warning"));
  const refreshed = vi.fn(() => checks.ready);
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
  const storageResult = checks.status[2];
  await vi.waitFor(() => expect(detect).toHaveBeenCalledTimes(2));
  expect(checks.ready).toBe(true);
  expect(checks.status[2]).toBe(storageResult);
  expect(storage).toHaveBeenCalledOnce();
  expect(detectCodex).toHaveBeenCalledTimes(2);
  releaseDetection();
  await vi.waitFor(() => expect(refreshed).toHaveBeenCalledOnce());
  expect(refreshed).toHaveReturnedWith(true);
  expect(checks.status[0]!.state).toBe("pass");
});

it("reruns for a publication during a refresh and stops after shutdown", async () => {
  let release!: () => void;
  const rerun = vi.fn(
    () =>
      new Promise<void>((done) => {
        release = done;
      }),
  );
  let stopping = false;
  const refresh = runtimeCheckRefresh(
    { refresh: rerun },
    () => undefined,
    () => {},
    () => stopping,
  );
  refresh();
  await vi.waitFor(() => expect(rerun).toHaveBeenCalledTimes(1));
  refresh();
  refresh();
  release();
  await vi.waitFor(() => expect(rerun).toHaveBeenCalledTimes(2));
  stopping = true;
  refresh();
  release();
  await Promise.resolve();
  expect(rerun).toHaveBeenCalledTimes(2);
});
