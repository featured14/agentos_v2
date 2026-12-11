import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { Bus } from "../src/core/bus";
import { ProcessModule } from "../src/core/process-module";

const entry = resolve("tests/fixtures/process-child.mjs");
const modules: ProcessModule<unknown, unknown, unknown, unknown, unknown>[] =
  [];
afterEach(async () => {
  await Promise.all(modules.splice(0).map((module) => module.stop()));
});

function open(options: { maxRestarts?: number } = {}) {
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
  });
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
