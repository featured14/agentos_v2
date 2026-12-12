import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { Bus } from "../src/core/bus";
import { ProcessModule } from "../src/core/process-module";
import * as processGroup from "../src/core/process-group";

const entry = resolve("tests/fixtures/process-child.mjs");
const modules: ProcessModule<unknown, unknown, unknown, unknown, unknown>[] =
  [];
afterEach(async () => {
  await Promise.all(modules.splice(0).map((module) => module.stop()));
});

function open(
  options: {
    maxRestarts?: number;
    stableMs?: number;
    liveness?: { intervalMs: number; misses: number };
  } = {},
) {
  const served: unknown[] = [];
  const module = new ProcessModule<unknown, unknown, unknown, unknown, unknown>(
    {
      entry,
      bus: (send) =>
        new Bus(send, z.unknown(), z.unknown(), z.unknown(), z.unknown()),
      hello: { type: "start" },
      ready: (reply) => (reply as { type?: string }).type === "ready",
      serve: (request) => {
        served.push(request);
        return { ok: true };
      },
      restartDelayMs: 50,
      termGraceMs: 500,
      ...options,
    },
  );
  modules.push(module);
  return { module, served };
}

async function until(check: () => boolean, ms = 5000) {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error("Timed out");
    await delay(20);
  }
}

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

describe("process-backed modules", () => {
  it("starts a child in its own group and serves requests both ways", async () => {
    const { module, served } = open();
    expect(module.health()).toBe("degraded");
    module.start();
    await until(() => module.status.state === "running");
    expect(module.health()).toBe("healthy");
    const { pid } = (await module.request({ type: "pid" })) as { pid: number };
    expect(pid).toBe(module.status.pid);
    await module.request({ type: "ask" });
    await until(() => served.length === 1);
    expect(served).toEqual([{ type: "question" }]);
  });

  it("restarts after a crash, within its budget, then stays down until retried", async () => {
    const { module } = open({ maxRestarts: 1 });
    module.start();
    await until(() => module.status.state === "running");
    const first = module.status.pid!;
    process.kill(first, "SIGKILL");
    await until(() => module.status.state !== "running");
    expect(module.health()).toBe("degraded");
    await until(
      () => module.status.state === "running" && module.status.pid !== first,
    );
    // The second crash spends the budget.
    process.kill(module.status.pid!, "SIGKILL");
    await until(
      () =>
        module.status.state === "offline" &&
        !module.status.restarting &&
        module.status.pid === null,
    );
    expect(module.status.lastFailure).toMatch(/Exited|Disconnected/);
    await expect(module.request({ type: "pid" })).rejects.toThrow();
    expect(module.restart()).toBe(true);
    await until(() => module.status.state === "running");
  });

  it("reaps its whole group when stopped", async () => {
    const { module } = open();
    module.start();
    await until(() => module.status.state === "running");
    const { pid } = (await module.request({ type: "grandchild" })) as {
      pid: number;
    };
    expect(alive(pid)).toBe(true);
    await module.stop();
    expect(module.status).toMatchObject({ state: "offline", pid: null });
    await until(() => !alive(pid));
    await expect(module.stop()).resolves.toBeUndefined();
  });

  it.each(["false", "reject"] as const)(
    "keeps repeated stops failed after reaping returns %s and the child reference is cleared",
    async (result) => {
      const { module } = open();
      module.start();
      await until(() => module.status.state === "running");
      const pid = module.status.pid!;
      const pending = expect(
        module.request({ type: "hold" }, null),
      ).rejects.toThrow("Peer disconnected");
      const reaper = vi.spyOn(processGroup, "reapGroup");
      if (result === "false") reaper.mockResolvedValue(false);
      else reaper.mockRejectedValue(new Error("Inspection unavailable"));
      try {
        await expect(module.stop()).rejects.toThrow(
          "Process group could not be stopped",
        );
        await pending;
        expect(alive(pid)).toBe(true);
        expect(module.status).toMatchObject({
          state: "offline",
          pid,
          restarting: false,
          lastFailure: "Group could not be stopped",
        });
        await expect(module.stop()).rejects.toThrow(
          "Process group could not be stopped",
        );
        // The retry has no child handle; the retained PID makes it try the
        // group again, and it stays failed while the reap keeps failing.
        expect(reaper).toHaveBeenCalledTimes(2);
        expect(module.health()).toBe("degraded");
        expect(module.restart()).toBe(false);
        module.start();
        expect(module.status.pid).toBe(pid);
      } finally {
        reaper.mockRestore();
        // Failed supervision deliberately retains the PID. Reap the real
        // fixture independently instead of asking the failed module to stop.
        modules.splice(modules.indexOf(module), 1);
        expect(await processGroup.reapGroup(pid, 500)).toBe(true);
      }
    },
  );
});

describe("the scheduler's state", () => {
  it("is stopped only once no restart follows", async () => {
    const { schedulerState } = await import("../src/scheduler/module");
    const base = { pid: null, lastFailure: null, restarting: false };
    expect(schedulerState({ ...base, state: "stopping", pid: 5 }).state).toBe(
      "restarting",
    );
    expect(
      schedulerState({ ...base, state: "offline", restarting: true }).state,
    ).toBe("restarting");
    expect(schedulerState({ ...base, state: "offline" }).state).toBe("stopped");
    expect(schedulerState({ ...base, state: "running", pid: 5 }).state).toBe(
      "running",
    );
  });
});

it("detects a hung event loop, rejects pending RPC and restarts only after group cleanup", async () => {
  const { module } = open({ liveness: { intervalMs: 30, misses: 3 } });
  module.start();
  await until(() => module.status.state === "running");
  const first = module.status.pid!;
  const pending = expect(
    module.request({ type: "hold" }, null),
  ).rejects.toThrow("Peer disconnected");
  process.kill(first, "SIGSTOP");
  const started = performance.now();
  await pending;
  await until(
    () => module.status.state === "running" && module.status.pid !== first,
  );
  expect(alive(first)).toBe(false);
  console.info(
    `hung process recovery ${Math.round(performance.now() - started)} ms (30 ms heartbeat, 3 misses, 500 ms TERM grace)`,
  );
});

it("recovers on disconnect and cancels restarts on stop", async () => {
  const { module } = open();
  module.start();
  await until(() => module.status.state === "running");
  const first = module.status.pid;
  const pending = expect(
    module.request({ type: "hold" }, null),
  ).rejects.toThrow();
  const started = performance.now();
  await module.request({ type: "disconnect" }).catch(() => {});
  await pending;
  await until(
    () => module.status.state === "running" && module.status.pid !== first,
  );
  console.info(
    `disconnected process recovery ${Math.round(performance.now() - started)} ms`,
  );
  process.kill(module.status.pid!, "SIGKILL");
  await until(() => module.status.state !== "running");
  await module.stop();
  await delay(100);
  expect(module.status.state).toBe("offline");
  expect(module.status.restarting).toBe(false);
});
