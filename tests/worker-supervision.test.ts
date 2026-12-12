import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { afterEach, beforeEach, expect, it } from "vitest";
import { memoryLane } from "../src/memory/service";
import { loadStorage } from "../src/storage/module";

let root: string;
const entry = resolve("tests/fixtures/supervision-worker.mjs");
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "agentos-worker-supervision-"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));
async function until(check: () => boolean) {
  const deadline = Date.now() + 5000;
  while (!check()) {
    if (Date.now() > deadline) throw new Error("Timed out");
    await delay(10);
  }
}

it("automatically recovers storage crashes/hangs, rejects pending RPC and stops at its budget", async () => {
  const state = join(root, "storage");
  const storage = loadStorage(entry, state, {
    restartDelayMs: 20,
    liveness: { intervalMs: 30, misses: 3 },
  });
  const health: boolean[] = [];
  storage.onHealth((available) => health.push(available));
  try {
    await storage.start();
    expect(await storage.snapshot()).toEqual({ path: "512" });
    for (const [index, action] of ["crash", "hang", "crash"].entries()) {
      writeFileSync(state + ".action", action);
      const started = performance.now();
      await expect(storage.snapshot()).rejects.toThrow();
      expect(storage.health()).toBe("degraded");
      if (index < 2) {
        await until(() => storage.health() === "healthy");
        console.info(
          `storage ${action} recovery ${Math.round(performance.now() - started)} ms (30 ms heartbeat, 3 misses)`,
        );
      }
    }
    await delay(100);
    expect(readFileSync(state + ".starts", "utf8")).toBe("3");
    expect(storage.health()).toBe("degraded");
    await storage.retry();
    expect(storage.health()).toBe("healthy");
    expect(health).toEqual([true, false, true, false, true, false, true]);
  } finally {
    await storage.stop();
  }
});

it("bounds memory queue deadlines, clears pending calls and never opens two writers", async () => {
  const state = join(root, "memory");
  const lane = memoryLane("", state, "write", { entry, timeoutMs: 80 });
  try {
    expect(await lane.send({ kind: "engine" }, 2000)).toBe(512);
    for (let i = 0; i < 3; i++) {
      writeFileSync(state + ".action", "hang");
      const started = performance.now();
      const pending = [
        lane.send({ kind: "engine" }),
        lane.send({ kind: "engine" }),
      ];
      const result = await Promise.allSettled(pending);
      expect(result.every((item) => item.status === "rejected")).toBe(true);
      console.info(
        `memory timeout ${Math.round(performance.now() - started)} ms (80 ms deadline)`,
      );
      await lane.released();
      if (i < 2) expect(await lane.send({ kind: "engine" }, 2000)).toBe(512);
    }
    await expect(lane.send({ kind: "engine" })).rejects.toThrow("budget");
    expect(readFileSync(state + ".starts", "utf8")).toBe("3");
  } finally {
    await lane.stop();
  }
  await expect(lane.send({ kind: "engine" })).rejects.toThrow();
});

it("caps the reader heap and leaves an exhausted zero-restart budget offline", async () => {
  const state = join(root, "memory");
  const lane = memoryLane("", state, "read", {
    entry,
    timeoutMs: 100,
    stableMs: 30,
    maxRestarts: 0,
  });
  try {
    expect(await lane.send({ kind: "engine" }, 2000)).toBe(256);
    await delay(40);
    expect(await lane.send({ kind: "engine" }, 2000)).toBe(256);
    writeFileSync(state + ".action", "crash");
    await expect(lane.send({ kind: "engine" })).rejects.toThrow();
    await lane.released();
    await expect(lane.send({ kind: "engine" })).rejects.toThrow("budget");
  } finally {
    await lane.stop();
  }
});

it("reopens real SQLite after a worker crash and publishes insert/read/recovery catch-up", async () => {
  const state = join(root, "actual.db");
  const storage = loadStorage(
    resolve("tests/fixtures/storage-fault.mjs"),
    state,
  );
  let changes = 0;
  const health: boolean[] = [];
  storage.notifications.onChanged(() => {
    changes++;
  });
  storage.onHealth((available) => health.push(available));
  try {
    await storage.start();
    const item = await storage.notifications.notice(
      { kind: "update", version: "test" },
      Date.now(),
    );
    await until(() => changes > 1);
    let prior = changes;
    await storage.notifications.write({ kind: "read", id: item!.id });
    await until(() => changes > prior);
    writeFileSync(state + ".action", "crash");
    const started = performance.now();
    await expect(storage.snapshot()).rejects.toThrow();
    expect(storage.health()).toBe("degraded");
    prior = changes;
    await until(() => storage.health() === "healthy");
    expect(changes).toBeGreaterThan(prior);
    expect((await storage.notifications.list()).items).toMatchObject([
      { id: item!.id, read: true },
    ]);
    console.info(
      `real SQLite storage crash recovery ${Math.round(performance.now() - started)} ms (production 500 ms retry)`,
    );
    expect(health).toEqual([true, false, true]);
  } finally {
    await storage.stop();
  }
});

it("renews memory's replacement budget after a successful stable period", async () => {
  const state = join(root, "memory");
  const lane = memoryLane("", state, "read", {
    entry,
    timeoutMs: 2000,
    stableMs: 50,
    maxRestarts: 1,
  });
  try {
    await lane.send({ kind: "engine" });
    writeFileSync(state + ".action", "crash");
    await expect(lane.send({ kind: "engine" })).rejects.toThrow();
    await lane.released();
    expect(await lane.send({ kind: "engine" }, 2000)).toBe(256);
    await delay(60);
    await lane.send({ kind: "engine" });
    writeFileSync(state + ".action", "crash");
    await expect(lane.send({ kind: "engine" })).rejects.toThrow();
    await lane.released();
    expect(await lane.send({ kind: "engine" }, 2000)).toBe(256);
  } finally {
    await lane.stop();
  }
});

it("caps memory backlog and stops a hung lane without waiting for its normal deadline", async () => {
  const state = join(root, "memory");
  const lane = memoryLane("", state, "read", { entry, timeoutMs: 30_000 });
  await lane.send({ kind: "engine" });
  writeFileSync(state + ".action", "hang");
  const backlog = Promise.allSettled(
    Array.from({ length: 64 }, () => lane.send({ kind: "engine" })),
  );
  await expect(lane.send({ kind: "engine" })).rejects.toThrow("unavailable");
  const started = performance.now();
  await lane.stop();
  expect(performance.now() - started).toBeLessThan(2000);
  expect((await backlog).every((item) => item.status === "rejected")).toBe(
    true,
  );
});

it("charges synchronous memory startup failures against its restart budget", async () => {
  const health: boolean[] = [];
  const options = {
    entry: "invalid-relative-worker-path",
    maxRestarts: 0,
    onHealthChanged: () => health.push(lane.degraded()),
  };
  const lane = memoryLane("", join(root, "memory"), "write", options);
  try {
    await expect(lane.send({ kind: "engine" })).rejects.toThrow();
    expect(health).toEqual([true]);
    await expect(lane.retry()).rejects.toThrow();
    expect(lane.degraded()).toBe(true);
    options.entry = entry;
    await expect(lane.send({ kind: "engine" })).rejects.toThrow("budget");
    const retry = lane.retry();
    expect(lane.retry()).toBe(retry);
    await retry;
    expect(health).toEqual([true, false]);
    expect(await lane.send({ kind: "engine" })).toBe(512);
  } finally {
    await lane.stop();
  }
});
