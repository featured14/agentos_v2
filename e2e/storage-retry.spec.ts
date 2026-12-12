import { _electron as electron, expect, test } from "@playwright/test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { Worker } from "node:worker_threads";
import type { Shell } from "../src/shared/shell";

const coverage = { tag: ["@storage", "@renderer", "@main", "@core"] };

test(
  "shows Storage unavailable once the restart budget is spent and Retry recovers",
  coverage,
  async () => {
    const directory = await mkdtemp(join(tmpdir(), "agentos-storage-retry-"));
    const app = await electron.launch({
      args: [resolve(".test-build/e2e.js"), "--agentos-e2e"],
      env: {
        ...process.env,
        AGENTOS_E2E_USER_DATA: directory,
        AGENTOS_E2E_FAKE_CHAT: "1",
      },
    });
    try {
      const page = await app.firstWindow();
      await expect(
        page.getByRole("heading", { name: "Control Center" }),
      ).toBeVisible();
      await app.evaluate(() => {
        const threads = process.getBuiltinModule("node:worker_threads");
        const state = globalThis as typeof globalThis & {
          storageWorker?: Worker;
        };
        const original = threads.Worker.prototype.postMessage;
        threads.Worker.prototype.postMessage = function (
          this: Worker,
          message: unknown,
          ...rest: never[]
        ) {
          if (
            message &&
            typeof message === "object" &&
            "data" in message &&
            (message.data as { type?: string } | undefined)?.type ===
              "notifications.inbox"
          )
            state.storageWorker = this;
          return (original as (...a: unknown[]) => void).call(
            this,
            message,
            ...rest,
          );
        } as typeof original;
      });
      const list = () =>
        page.evaluate(() =>
          (window as unknown as { shell: Shell }).shell
            .inbox({ kind: "list" })
            .then(
              () => "ok",
              () => "error",
            ),
        );
      const kill = () =>
        app.evaluate(async () => {
          const state = globalThis as typeof globalThis & {
            storageWorker?: Worker;
          };
          const worker = state.storageWorker;
          if (!worker) throw new Error("Storage worker was not captured");
          state.storageWorker = undefined;
          await worker.terminate();
        });
      // The module restarts the worker twice; the third exit exhausts the budget.
      for (let i = 0; i < 3; i++) {
        await expect.poll(list, { timeout: 15_000 }).toBe("ok");
        await kill();
      }
      const banner = page.getByRole("status").filter({
        hasText: "Storage unavailable",
      });
      await page
        .getByRole("complementary", { name: "AgentOS sidebar" })
        .getByRole("button", { name: /^Notifications/ })
        .click();
      await expect(banner).toBeVisible();
      await expect.poll(list).toBe("error");
      // The rest of the app stays up while storage is down.
      await expect(
        page.getByRole("complementary", { name: "AgentOS sidebar" }),
      ).toBeVisible();
      await banner.getByRole("button", { name: "Retry storage" }).click();
      const recovered = page.getByRole("status").filter({
        hasText: "Storage recovered. Saved data is available again.",
      });
      await expect(recovered).toBeVisible();
      await expect.poll(list).toBe("ok");
      await recovered.getByRole("button", { name: "Dismiss" }).click();
      await expect(recovered).toHaveCount(0);
    } finally {
      await app.close();
      await rm(directory, { recursive: true, force: true });
    }
  },
);
