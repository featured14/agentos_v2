import { _electron as electron, expect, test } from "@playwright/test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Shell } from "../src/shared/shell";

// The e2e host injects a fixture runtime provider, so the real poller child is
// not on the read path. This spec checks the renderer contract only: when the
// main process reports `pollerDegraded`, Usage keeps showing the saved readings
// and tells the user that Codex polling is unavailable. The real child's kill,
// restart and cleanup behaviour is covered by tests/usage-process.test.ts.
test(
  "Usage shows an outage notice beside the saved readings when the poller is down",
  { tag: ["@renderer"] },
  async () => {
    const directory = await mkdtemp(join(tmpdir(), "agentos-usage-outage-"));
    const app = await electron.launch({
      args: [resolve(".test-build/e2e.js"), "--agentos-e2e"],
      env: {
        ...process.env,
        AGENTOS_E2E_USER_DATA: directory,
        AGENTOS_E2E_USAGE: "1",
      },
    });
    try {
      const page = await app.firstWindow();
      await expect(
        page.getByRole("heading", { name: "Control Center" }),
      ).toBeVisible();
      expect(
        await page.evaluate(() =>
          (window as unknown as { shell: Shell }).shell.runtimeAction({
            type: "add",
            runtime: "claude",
            label: "Saved Account",
          }),
        ),
      ).toEqual({});
      const connected = () =>
        page.evaluate(async () => {
          const { accounts, login } = await (
            window as unknown as { shell: Shell }
          ).shell.runtimes();
          return login
            ? undefined
            : accounts.find(
                (account) =>
                  account.label === "Saved Account" &&
                  account.status === "connected",
              )?.id;
        });
      await expect.poll(connected).toBeTruthy();
      const id = (await connected())!;
      const now = Date.now();
      const db = new DatabaseSync(join(directory, "agentos.db"), {
        timeout: 1500,
      });
      try {
        db.prepare(
          `INSERT INTO usage_quota (account, window, bucket, at, used, resets, rejected)
           VALUES (?, 'sevenDay', ?, ?, 0.6, ?, 0)`,
        ).run(id, Math.floor(now / 300_000), now, now + 3_600_000);
      } finally {
        db.close();
      }
      const usage = page.getByRole("region", { name: "Usage", exact: true });
      await page
        .getByRole("complementary", { name: "AgentOS sidebar" })
        .getByRole("button", { name: "System", exact: true })
        .click();
      await page
        .getByRole("navigation", { name: "System sections" })
        .getByRole("button", { name: "Usage" })
        .click();
      await usage.getByRole("button", { name: "Refresh", exact: true }).click();
      const row = usage.getByRole("button", {
        name: "Claude · Saved Account",
        exact: true,
      });
      await expect(row).toContainText("40%");
      await expect(usage.getByText("Codex polling is unavailable")).toHaveCount(
        0,
      );

      // Report the outage with the real stored snapshot underneath it.
      const snapshot = await page.evaluate(() =>
        (window as unknown as { shell: Shell }).shell.usage(),
      );
      await app.evaluate(({ ipcMain }, snapshot) => {
        ipcMain.removeHandler("shell:usage");
        ipcMain.handle("shell:usage", () => ({
          ...(snapshot as object),
          pollerDegraded: true,
        }));
      }, snapshot);
      await usage.getByRole("button", { name: "Refresh", exact: true }).click();
      await expect(
        usage.getByRole("status").filter({ hasText: "Showing saved usage." }),
      ).toContainText("Codex polling is unavailable");
      await expect(row).toContainText("40%");
    } finally {
      await app.close();
      await rm(directory, { recursive: true, force: true });
    }
  },
);
