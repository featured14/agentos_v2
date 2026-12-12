import { _electron as electron, expect, test } from "@playwright/test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Worker } from "node:worker_threads";
import { agentRegistrySchema } from "../src/agent-registry/migrations";
import { runtimeSchema } from "../src/runtimes/migrations";
import { scheduleSchema } from "../src/scheduler/migrations";
import { notificationsSchema } from "../src/notifications/storage";
import { projectsSchema, tasksSchema } from "../src/tasks/migrations";
import { migrate, transaction } from "../src/storage/migrations";
import type { Shell } from "../src/shared/shell";

const coverage = {
  tag: ["@notifications", "@storage", "@renderer", "@main", "@core"],
};
async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), "agentos-inbox-bounds-"));
  const db = new DatabaseSync(join(directory, "agentos.db"));
  try {
    migrate(
      db,
      [
        agentRegistrySchema,
        projectsSchema,
        tasksSchema,
        runtimeSchema,
        scheduleSchema,
        notificationsSchema,
      ],
      join(directory, "storage-backups"),
    );
    const insert = db.prepare(
      `INSERT INTO notifications_inbox(event_key, source, title, preview, at) VALUES (?, '{"kind":"update"}', 'New version available', ?, ?)`,
    );
    transaction(db, () => {
      for (let i = 0; i < 130; i++)
        insert.run(
          `fixture:${i}`,
          `${i}: ${"Long notification body. ".repeat(500)}`,
          Date.now(),
        );
    });
  } finally {
    db.close();
  }
  const app = await electron.launch({
    args: [resolve(".test-build/e2e.js"), "--agentos-e2e"],
    env: {
      ...process.env,
      AGENTOS_E2E_USER_DATA: directory,
      AGENTOS_E2E_FAKE_CHAT: "1",
    },
  });
  return { app, directory, page: await app.firstWindow() };
}

test(
  "pages the inbox and keeps the newest 100 read items after a bulk-read snapshot",
  coverage,
  async () => {
    const { app, directory, page } = await fixture();
    try {
      const bell = page
        .getByRole("complementary", { name: "AgentOS sidebar" })
        .getByRole("button", { name: /^Notifications/ });
      await expect(bell).toHaveAccessibleName("Notifications, 130 unread");
      await bell.click();
      const inbox = page.getByRole("region", { name: "Notifications inbox" });
      await expect(inbox.getByRole("listitem")).toHaveCount(50);
      const text = await page.evaluate(async () => {
        const shell = (window as unknown as { shell: Shell }).shell;
        const page = await shell.inbox({ kind: "list" });
        const detail = await shell.inbox({
          kind: "detail",
          id: page.items[0]!.id,
        });
        return {
          preview: page.items[0]!.preview.length,
          full: detail!.preview.length,
        };
      });
      expect(text.preview).toBeLessThanOrEqual(280);
      expect(text.full).toBeGreaterThan(280);
      await inbox
        .getByRole("button", { name: "Load older notifications" })
        .click();
      await expect(inbox.getByRole("listitem")).toHaveCount(100);
      await inbox.getByRole("button", { name: "Mark all as read" }).click();
      // Publish an arrival after the confirmation snapshot.
      await app.evaluate(async (_electron, version) => {
        const post = (
          globalThis as typeof globalThis & {
            postFixtureNotice?: (notice: {
              kind: "update";
              version: string;
            }) => Promise<void>;
          }
        ).postFixtureNotice;
        if (!post) throw new Error("Missing fixture notice hook");
        await post({ kind: "update", version });
      }, "new-after-confirmation");
      await expect(bell).toHaveAccessibleName("Notifications, 131 unread");
      await page
        .getByRole("dialog", { name: "Mark all notifications as read?" })
        .getByRole("button", { name: "Mark all as read" })
        .click();
      await expect(bell).toHaveAccessibleName("Notifications, 1 unread");
      const readHistory = await page.evaluate(async () => {
        const shell = (window as unknown as { shell: Shell }).shell;
        const first = await shell.inbox({ kind: "list" });
        const second = await shell.inbox({
          kind: "list",
          before: first.before!,
        });
        const last = await shell.inbox({
          kind: "list",
          before: second.before!,
        });
        const items = [...first.items, ...second.items, ...last.items];
        const read = items.filter((item) => item.read);
        return {
          count: read.length,
          oldest: read.at(-1)?.preview.split(":")[0],
          before: last.before,
        };
      });
      expect(readHistory).toEqual({ count: 100, oldest: "30", before: null });
      await inbox.getByRole("tab", { name: "Unread" }).click();
      await expect(inbox.getByRole("listitem")).toHaveCount(1);
      await expect(inbox.getByRole("listitem")).toContainText(
        "new-after-confirmation",
      );
    } finally {
      await app.close();
      await rm(directory, { recursive: true, force: true });
    }
  },
);

test(
  "shows storage unavailable and recovered after a real worker exit",
  coverage,
  async () => {
    const { app, directory, page } = await fixture();
    try {
      await expect(
        page.getByRole("heading", { name: "Control Center" }),
      ).toBeVisible();
      await page.evaluate(() => {
        const state = window as unknown as { sawStorageUnavailable?: boolean };
        const observer = new MutationObserver(() => {
          if (
            document.body.textContent?.includes(
              "Storage unavailable. Saved data",
            )
          )
            state.sawStorageUnavailable = true;
        });
        observer.observe(document.body, {
          childList: true,
          subtree: true,
          characterData: true,
        });
      });
      // Capture the existing worker through its notification RPC, without production hooks.
      await app.evaluate(() => {
        const threads = process.getBuiltinModule("node:worker_threads");
        const state = globalThis as typeof globalThis & {
          inboxStorageWorker?: Worker;
          restoreStoragePost?: () => void;
        };
        const original = threads.Worker.prototype.postMessage;
        threads.Worker.prototype.postMessage = function (
          message: unknown,
          ...args: Parameters<Worker["postMessage"]> extends [
            unknown,
            ...infer Rest,
          ]
            ? Rest
            : never
        ) {
          if (
            message &&
            typeof message === "object" &&
            "data" in message &&
            (message.data as { type?: string })?.type === "notifications.inbox"
          )
            state.inboxStorageWorker = this;
          return original.call(this, message, ...args);
        };
        state.restoreStoragePost = () => {
          threads.Worker.prototype.postMessage = original;
        };
      });
      await page.evaluate(() =>
        (window as unknown as { shell: Shell }).shell.inbox({ kind: "list" }),
      );
      await app.evaluate(async () => {
        const state = globalThis as typeof globalThis & {
          inboxStorageWorker?: Worker;
          restoreStoragePost?: () => void;
        };
        state.restoreStoragePost?.();
        if (!state.inboxStorageWorker)
          throw new Error("Storage worker was not captured");
        await state.inboxStorageWorker.terminate();
      });
      await expect
        .poll(() =>
          page.evaluate(
            () =>
              (window as unknown as { sawStorageUnavailable?: boolean })
                .sawStorageUnavailable,
          ),
        )
        .toBe(true);
      await expect(
        page.getByRole("status").filter({
          hasText: "Storage recovered. Saved data is available again.",
        }),
      ).toBeVisible();
      const result = await page.evaluate(() =>
        (window as unknown as { shell: Shell }).shell.inbox({ kind: "list" }),
      );
      expect(result.unread).toBe(130);
    } finally {
      await app.close();
      await rm(directory, { recursive: true, force: true });
    }
  },
);
