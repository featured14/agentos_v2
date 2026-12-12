import {
  _electron as electron,
  expect,
  test,
  type Page,
} from "@playwright/test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const shots = process.env.QA_SHOTS;

test(
  "Runtimes shows up to date, update available, waiting for a turn and a failed update",
  { tag: ["@renderer"] },
  async () => {
    const directory = await mkdtemp(join(tmpdir(), "agentos-runtime-states-"));
    if (shots) await mkdir(shots, { recursive: true });
    const shot = async (page: Page, name: string) => {
      if (shots) await page.screenshot({ path: join(shots, `${name}.png`) });
    };
    try {
      await writeFile(join(directory, "fixture-codex-release"), "1.0.0");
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
        await shot(page, "10-setup-installed");
        await page
          .getByRole("button", { name: "Continue", exact: true })
          .click();
        await page.getByRole("button", { name: "System", exact: true }).click();
        await expect(
          page.getByRole("heading", { name: "Runtimes", exact: true }),
        ).toBeVisible();
        const claude = page
          .getByRole("listitem")
          .filter({ has: page.getByRole("heading", { name: "Claude Code" }) });
        await expect(claude.getByText("Installed 1.0.0")).toBeVisible();
        await shot(page, "11-runtimes-up-to-date");

        await writeFile(join(directory, "fixture-claude-release"), "1.1.0");
        await page.getByRole("button", { name: "Check now" }).first().click();
        await expect(claude.getByText("1.1.0 ready to install")).toBeVisible();
        await shot(page, "12-runtimes-update-available");

        await claude.getByRole("button", { name: "Details" }).click();
        await shot(page, "13-runtimes-details");
        await claude.getByRole("button", { name: "Details" }).click();

        // An active turn holds the old version: the update waits for it.
        await app.evaluate(() => {
          const g = globalThis as unknown as {
            qaManaged: { resolve(id: string): { release(): void } };
            qaLease?: { release(): void };
          };
          g.qaLease = g.qaManaged.resolve("claude");
        });
        await writeFile(join(directory, "fixture-hold"), "1");
        await claude
          .getByRole("button", { name: "Update", exact: true })
          .click();
        await expect(
          claude.getByText(/Switching to 1\.1\.0 · 1 active turn/),
        ).toBeVisible();
        await shot(page, "14-runtimes-waiting-for-turn");
        await rm(join(directory, "fixture-hold"));
        await expect(claude.getByText("Installed 1.1.0")).toBeVisible();
        // The old turn keeps running; releasing it changes nothing.
        await app.evaluate(() =>
          (
            globalThis as unknown as { qaLease: { release(): void } }
          ).qaLease.release(),
        );
        await expect(claude.getByText("Installed 1.1.0")).toBeVisible();
        await shot(page, "15-runtimes-switched-after-turn");

        // A failed update keeps the working version.
        await writeFile(join(directory, "fixture-claude-release"), "1.2.0");
        await writeFile(join(directory, "fixture-tamper"), "1");
        await page.getByRole("button", { name: "Check now" }).first().click();
        await expect(
          claude
            .getByText("1.2.0 ready to install")
            .or(claude.getByText("Installation failed")),
        ).toBeVisible();
        await expect(claude.getByText("Installation failed")).toBeVisible();
        await expect(
          claude.getByText("Version 1.1.0 is still available."),
        ).toBeVisible();
        await shot(page, "16-runtimes-failed");
      } finally {
        await app.close();
      }
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  },
);
