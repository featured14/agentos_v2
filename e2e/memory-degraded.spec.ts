import { _electron as electron, expect, test } from "@playwright/test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { Worker } from "node:worker_threads";
import type { Shell } from "../src/shared/shell";

const coverage = { tag: ["@memory", "@renderer", "@main"] };

test(
  "shows memory degraded after repeated worker exits and Retry recovers it",
  coverage,
  async () => {
    const directory = await mkdtemp(join(tmpdir(), "agentos-memory-degraded-"));
    const app = await electron.launch({
      args: [resolve(".test-build/e2e.js"), "--agentos-e2e"],
      env: { ...process.env, AGENTOS_E2E_USER_DATA: directory },
    });
    try {
      const page = await app.firstWindow();
      await expect(
        page.getByRole("heading", { name: "Control Center" }),
      ).toBeVisible();
      // Remember every memory worker (their requests carry an `op`).
      await app.evaluate(() => {
        const threads = process.getBuiltinModule("node:worker_threads");
        const state = globalThis as typeof globalThis & {
          memoryWorkers?: Set<Worker>;
        };
        state.memoryWorkers = new Set();
        const original = threads.Worker.prototype.postMessage;
        threads.Worker.prototype.postMessage = function (
          this: Worker,
          message: unknown,
          ...rest: never[]
        ) {
          if (message && typeof message === "object" && "op" in message)
            state.memoryWorkers!.add(this);
          return (original as (...a: unknown[]) => void).call(
            this,
            message,
            ...rest,
          );
        } as typeof original;
      });
      const view = () =>
        page.evaluate(() =>
          (window as unknown as { shell: Shell }).shell
            .memoryView({ kind: "health" })
            .then(
              () => "ok",
              () => "error",
            ),
        );
      const kill = () =>
        app.evaluate(async () => {
          const state = globalThis as typeof globalThis & {
            memoryWorkers?: Set<Worker>;
          };
          const workers = [...state.memoryWorkers!];
          state.memoryWorkers!.clear();
          await Promise.all(workers.map((worker) => worker.terminate()));
          return workers.length;
        });
      const degraded = () =>
        page.evaluate(() =>
          (window as unknown as { shell: Shell }).shell.memoryDegraded(),
        );
      for (let i = 0; i < 3; i++) {
        await expect.poll(view).toBe("ok");
        expect(await kill()).toBeGreaterThan(0);
      }
      await expect.poll(degraded).toBe(true);
      const banner = page.getByRole("status").filter({
        hasText: "Memory is degraded",
      });
      await expect(banner).toBeVisible();
      await expect.poll(view).toBe("error");
      await banner.getByRole("button", { name: "Retry memory" }).click();
      await expect(banner).toHaveCount(0);
      await expect.poll(degraded).toBe(false);
      await expect.poll(view).toBe("ok");
    } finally {
      await app.close();
      await rm(directory, { recursive: true, force: true });
    }
  },
);
