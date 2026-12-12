import {
  _electron as electron,
  expect,
  test,
  type ElectronApplication,
  type Page,
} from "@playwright/test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Shell } from "../src/shared/shell";
import type { RuntimeId } from "../src/shared/runtimes";

type Win = { shell: Shell };

async function connect(page: Page, runtime: RuntimeId, label: string) {
  const result = await page.evaluate(
    ({ runtime, label }) =>
      (window as unknown as Win).shell.runtimeAction({
        type: "add",
        runtime,
        label,
      }),
    { runtime, label },
  );
  expect(result).toEqual({});
  const id = () =>
    page.evaluate(async (label) => {
      const { accounts, login } = await (
        window as unknown as Win
      ).shell.runtimes();
      return login
        ? undefined
        : accounts.find((a) => a.label === label && a.status === "connected")
            ?.id;
    }, label);
  await expect.poll(id).toBeTruthy();
  return (await id())!;
}

test(
  "five accounts each show once with their runtime; rename persists; a failed read shows a short safe error",
  { tag: ["@renderer", "@storage"] },
  async ({}, info) => {
    test.setTimeout(120_000);
    const directory = await mkdtemp(join(tmpdir(), "agentos-usage-five-"));
    const launch = () =>
      electron.launch({
        args: [resolve(".test-build/e2e.js"), "--agentos-e2e"],
        env: {
          ...process.env,
          AGENTOS_E2E_USER_DATA: directory,
          AGENTOS_E2E_USAGE: "five",
        },
      });
    let app: ElectronApplication = await launch();
    async function capture(name: string) {
      const output =
        process.env.AGENTOS_SCREENSHOT_DIR ??
        (process.env.AGENTOS_E2E_ARTIFACT_DIR
          ? join(process.env.AGENTOS_E2E_ARTIFACT_DIR, "screenshots")
          : info.outputDir);
      await mkdir(output, { recursive: true });
      const png = await app.evaluate(async ({ BrowserWindow }) => [
        ...(
          await BrowserWindow.getAllWindows()[0]!.webContents.capturePage()
        ).toPNG(),
      ]);
      await writeFile(join(output, `usage-diag-${name}.png`), Buffer.from(png));
    }
    try {
      let page = await app.firstWindow();
      await expect(
        page.getByRole("heading", { name: "Control Center" }),
      ).toBeVisible();
      const claudeId = await connect(page, "claude", "Personal");
      await connect(page, "codex", "Personal");
      await connect(page, "claude", "SponsorUnited");
      await connect(page, "codex", "SponsorUnited");

      const db = new DatabaseSync(join(directory, "agentos.db"), {
        timeout: 1500,
      });
      const now = Date.now();
      try {
        const insert = db.prepare(`
          INSERT INTO usage_quota (account, window, bucket, at, used, resets, rejected)
          VALUES (?, 'sevenDay', ?, ?, ?, ?, 0)
        `);
        const at = now - 60_000;
        for (const account of [claudeId, "gemini"])
          insert.run(
            account,
            Math.floor(at / 300_000),
            at,
            0.4,
            now + 3_600_000,
          );
      } finally {
        db.close();
      }

      const sidebar = page.getByRole("complementary", {
        name: "AgentOS sidebar",
      });
      const names = [
        "Claude · Personal",
        "Codex · Personal",
        "Gemini",
        "Claude · SponsorUnited",
        "Codex · SponsorUnited",
      ];
      async function openUsage() {
        await sidebar
          .getByRole("button", { name: "System", exact: true })
          .click();
        await page
          .getByRole("navigation", { name: "System sections" })
          .getByRole("button", { name: "Usage" })
          .click();
        const usage = page.getByRole("region", { name: "Usage", exact: true });
        await usage
          .getByRole("button", { name: "Refresh", exact: true })
          .click();
        return usage;
      }
      let usage = await openUsage();
      for (const name of names)
        await expect(
          usage.getByRole("button", { name, exact: true }),
        ).toHaveCount(1);
      await expect(usage.getByRole("button", { expanded: false })).toHaveCount(
        5,
      );

      // A failed Codex read: short error, no secret.
      const codex = usage.getByRole("button", {
        name: "Codex · Personal",
        exact: true,
      });
      await codex.click();
      const history = page.getByRole("region", {
        name: "Codex · Personal history",
      });
      await expect(history).toContainText("Codex quota request failed.");
      await expect(history).toContainText("Last read attempt");
      await expect(history).not.toContainText(
        /SECRET|sk-|fixture-1234|HTTP 401/,
      );
      await capture("failed-read");

      // Rename in Settings.
      await sidebar
        .getByRole("button", { name: "Settings", exact: true })
        .click();
      const settings = page.getByRole("region", { name: "Claude Code" });
      await settings
        .getByRole("button", { name: "Actions for Personal" })
        .click();
      await page.getByRole("menuitem", { name: "Rename", exact: true }).click();
      const label = settings.getByRole("textbox", {
        name: "New account label",
      });
      await label.fill("Home");
      await expect(
        page.getByRole("menuitem", { name: "Rename", exact: true }),
      ).toBeHidden();
      await capture("rename-dialog");
      await settings
        .getByRole("button", { name: "Save name", exact: true })
        .click();
      await expect(
        settings.getByRole("button", { name: "Actions for Home" }),
      ).toBeVisible();

      usage = await openUsage();
      await expect(
        usage.getByRole("button", { name: "Claude · Home", exact: true }),
      ).toHaveCount(1);
      await expect(
        usage.getByRole("button", { name: "Claude · Personal", exact: true }),
      ).toHaveCount(0);
      await expect(usage.getByRole("button", { expanded: false })).toHaveCount(
        5,
      );

      // Survives a relaunch.
      await app.close();
      app = await launch();
      page = await app.firstWindow();
      await expect(
        page.getByRole("heading", { name: "Control Center" }),
      ).toBeVisible();
      const sidebar2 = page.getByRole("complementary", {
        name: "AgentOS sidebar",
      });
      await sidebar2
        .getByRole("button", { name: "Settings", exact: true })
        .click();
      await expect(
        page
          .getByRole("region", { name: "Claude Code" })
          .getByRole("button", { name: "Actions for Home" }),
      ).toBeVisible();
      await sidebar2
        .getByRole("button", { name: "System", exact: true })
        .click();
      await page
        .getByRole("navigation", { name: "System sections" })
        .getByRole("button", { name: "Usage" })
        .click();
      await expect(
        page
          .getByRole("region", { name: "Usage", exact: true })
          .getByRole("button", { name: "Claude · Home", exact: true }),
      ).toHaveCount(1);
    } finally {
      await app.close().catch(() => undefined);
      await rm(directory, { recursive: true, force: true });
    }
  },
);
