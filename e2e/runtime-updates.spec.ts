import { _electron as electron, expect, test } from "@playwright/test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

test(
  "continues setup with one runtime, retries the other, updates on click and rolls back",
  { tag: ["@renderer"] },
  async () => {
    const directory = await mkdtemp(join(tmpdir(), "agentos-runtime-setup-"));
    try {
      const app = await electron.launch({
        args: [resolve(".test-build/e2e.js"), "--agentos-e2e"],
        env: {
          ...process.env,
          AGENTOS_E2E_USER_DATA: directory,
          AGENTOS_E2E_MANAGED_RUNTIMES: "1",
        },
      });
      try {
        const page = await app.firstWindow();
        await expect(
          page.getByRole("heading", { name: "Set up runtimes" }),
        ).toBeVisible();
        await expect(
          page.getByText("Could not reach the stable release catalog."),
        ).toBeVisible();
        await page
          .getByRole("button", { name: "Continue with Claude Code" })
          .click();
        await page.getByRole("button", { name: "System", exact: true }).click();
        await expect(
          page.getByRole("heading", { name: "Runtimes", exact: true }),
        ).toBeVisible();
        const claude = page
          .getByRole("listitem")
          .filter({ has: page.getByRole("heading", { name: "Claude Code" }) });
        const codex = page
          .getByRole("listitem")
          .filter({ has: page.getByRole("heading", { name: "Codex" }) });

        await writeFile(join(directory, "fixture-codex-release"), "1.0.0");
        await codex.getByRole("button", { name: "Retry" }).click();
        await expect(codex.getByText("Installed 1.0.0")).toBeVisible();
        await expect(codex.getByText("Latest available 1.0.0")).toBeVisible();
        await expect(codex.getByText(/^Last checked (?!—)/)).toBeVisible();
        await writeFile(join(directory, "fixture-claude-release"), "1.1.0");
        await claude.getByRole("button", { name: "Check now" }).click();
        await expect(claude.getByText("1.1.0 ready to install")).toBeVisible();
        await expect(claude.getByText("Installed 1.0.0")).toBeVisible();
        await claude
          .getByRole("button", { name: "Update", exact: true })
          .click();
        await expect(claude.getByText("Installed 1.1.0")).toBeVisible();
        await claude.getByRole("button", { name: "Details" }).click();
        await expect(claude.getByText("Source", { exact: true })).toBeVisible();
        await claude
          .getByRole("button", { name: "Roll back to 1.0.0" })
          .click();
        const dialog = page.getByRole("dialog", {
          name: "Roll back Claude Code?",
        });
        await expect(
          dialog.getByText(/Switch from 1.1.0 to 1.0.0/),
        ).toBeVisible();
        await dialog
          .getByRole("button", { name: "Roll back", exact: true })
          .click();
        await expect(claude.getByText("Installed 1.0.0")).toBeVisible();
        await expect(claude.getByText("1.1.0 ready to install")).toBeVisible();
      } finally {
        await app.close();
      }
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  },
);
