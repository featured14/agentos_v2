import { _electron as electron, expect, test } from "@playwright/test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { Shell } from "../src/shared/shell";

// External account actions deliberately bypass RuntimeSettings.action/load:
// the visible state must follow the kernel's events.
test(
  "Settings follows account events and preserves an in-progress input",
  { tag: ["@renderer", "@main", "@runtimes"] },
  async () => {
    const directory = await mkdtemp(join(tmpdir(), "agentos-account-events-"));
    const app = await electron.launch({
      args: [resolve(".test-build/e2e.js"), "--agentos-e2e"],
      env: { ...process.env, AGENTOS_E2E_USER_DATA: directory },
    });
    try {
      const page = await app.firstWindow();
      await expect(
        page.getByRole("heading", { name: "Control Center" }),
      ).toBeVisible();
      await page
        .getByRole("complementary", { name: "AgentOS sidebar" })
        .getByRole("button", { name: "Settings", exact: true })
        .click();
      const claude = page.getByRole("region", {
        name: "Claude Code",
        exact: true,
      });
      await expect(
        claude.getByRole("button", { name: "Add account" }),
      ).toBeEnabled();
      expect(
        await page.evaluate(() =>
          (window as unknown as { shell: Shell }).shell.runtimeAction({
            type: "add",
            runtime: "claude",
            label: "Event profile",
          }),
        ),
      ).toEqual({});
      await expect(
        claude.getByText("Event profile", { exact: true }),
      ).toBeVisible();
      await expect(
        claude.getByText("Connected", { exact: true }),
      ).toBeVisible();
      const accountId = await page.evaluate(
        async () =>
          (
            await (window as unknown as { shell: Shell }).shell.runtimes()
          ).accounts.find((a) => a.label === "Event profile")!.id,
      );
      await claude.getByRole("button", { name: "Add account" }).click();
      const input = claude.getByRole("textbox", { name: "Account label" });
      await input.fill("Unsaved label");
      expect(
        await page.evaluate(
          (id) =>
            (window as unknown as { shell: Shell }).shell.runtimeAction({
              type: "rename",
              id,
              label: "Renamed externally",
            }),
          accountId,
        ),
      ).toEqual({});
      await expect(
        claude.getByText("Renamed externally", { exact: true }),
      ).toBeVisible();
      await expect(input).toHaveValue("Unsaved label");
      expect(
        await page.evaluate(
          (id) =>
            (window as unknown as { shell: Shell }).shell.runtimeAction({
              type: "sign-out",
              id,
            }),
          accountId,
        ),
      ).toEqual({});
      await expect(
        claude.getByText("Needs sign-in", { exact: true }),
      ).toBeVisible();
      await expect(input).toHaveValue("Unsaved label");
    } finally {
      await app.close();
      await rm(directory, { recursive: true, force: true });
    }
  },
);
