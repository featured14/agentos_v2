import { _electron as electron, expect, test } from "@playwright/test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";

test(
  "opens Control Center, reveals Usage details and expands account graphs independently",
  { tag: ["@renderer"] },
  async ({}, info) => {
    const directory = await mkdtemp(join(tmpdir(), "agentos-usage-"));
    const app = await electron.launch({
      args: [resolve(".test-build/e2e.js"), "--agentos-e2e"],
      env: { ...process.env, AGENTOS_E2E_USER_DATA: directory },
    });
    async function capture(name: string) {
      const artifacts = process.env.AGENTOS_E2E_ARTIFACT_DIR;
      const output =
        process.env.AGENTOS_SCREENSHOT_DIR ??
        (artifacts ? join(artifacts, "screenshots") : info.outputDir);
      await mkdir(output, { recursive: true });
      const png = await app.evaluate(async ({ BrowserWindow }) => [
        ...(
          await BrowserWindow.getAllWindows()[0]!.webContents.capturePage()
        ).toPNG(),
      ]);
      await writeFile(join(output, `usage-${name}.png`), Buffer.from(png));
    }
    try {
      const page = await app.firstWindow();
      await expect(
        page.getByRole("heading", { name: "Control Center" }),
      ).toBeVisible();
      const sidebar = page.getByRole("complementary", {
        name: "AgentOS sidebar",
      });
      await expect(
        sidebar
          .getByRole("navigation", { name: "Primary navigation" })
          .getByRole("button")
          .first(),
      ).toHaveAccessibleName("Control Center");

      const db = new DatabaseSync(join(directory, "agentos.db"), {
        timeout: 1500,
      });
      const now = Date.now();
      try {
        const insert = db.prepare(`
          INSERT INTO usage_quota (account, window, bucket, at, used, resets, rejected)
          VALUES ('gemini', 'sevenDay', ?, ?, ?, ?, 0)
        `);
        for (const [offset, used] of [
          [15, 0.3],
          [10, 0.6],
          [0, 0.86],
        ] as const) {
          const at = now - offset * 60_000;
          insert.run(Math.floor(at / 300_000), at, used, now + 60 * 60_000);
        }
        db.prepare(
          `
          INSERT INTO usage_turns (turn, account, at, input, output, cost)
          VALUES ('fixture-gemini-turn', 'gemini', ?, 1000, 200, 0.03)
        `,
        ).run(now);
      } finally {
        db.close();
      }
      await sidebar
        .getByRole("button", { name: "System", exact: true })
        .click();
      await page.getByRole("button", { name: "Refresh", exact: true }).click();
      await expect(
        page.getByRole("button", { name: "Gemini", exact: true }),
      ).toContainText("14%");
      await sidebar
        .getByRole("button", { name: "Control Center", exact: true })
        .click();
      const pill = sidebar.getByRole("button", { name: "Show usage" });
      const card = page.getByRole("dialog", { name: "Usage allowances" });
      await pill.hover();
      await expect(card).toBeVisible();
      await card.getByRole("heading", { name: /Usage/ }).hover();
      await expect(card).toContainText("Tokens today");
      await expect(card).toContainText("Last 7 days");
      await capture("hover-card");

      const meter = card.getByRole("button", {
        name: /Codex-SU Week, no reported usage limit/,
      });
      await meter.focus();
      await expect(
        page.getByRole("dialog", { name: "Codex-SU Week details" }),
      ).toContainText("No reported usage limit.");
      const gemini = card.getByRole("button", {
        name: /Gemini Week, 14% left/,
      });
      await gemini.focus();
      const detail = page.getByRole("dialog", { name: "Gemini Week details" });
      await expect(detail).toContainText("Resets in");
      await expect(detail).toContainText(/0[.,]03/);
      await capture("details");
      await page.keyboard.press("Escape");
      await expect(detail).toBeHidden();
      await expect(card).toBeVisible();
      await card.getByRole("button", { name: "Open Usage" }).click();

      await expect(page.getByRole("tab", { name: "Usage" })).toHaveAttribute(
        "aria-selected",
        "true",
      );
      const codexSu = page.getByRole("button", {
        name: "Codex-SU",
        exact: true,
      });
      const claude = page.getByRole("button", { name: "Claude", exact: true });
      await expect(codexSu).toContainText("∞");
      await expect(codexSu).toHaveAttribute("aria-expanded", "false");
      await expect(claude).toHaveAttribute("aria-expanded", "false");
      await codexSu.click();
      await claude.click();
      await page.getByRole("button", { name: "Gemini", exact: true }).click();
      await expect(
        page.getByRole("img", { name: "Week · % left over the last 7 days" }),
      ).toBeVisible();
      await expect(
        page.getByRole("region", { name: "Codex-SU history" }),
      ).toBeVisible();
      await expect(
        page.getByRole("region", { name: "Claude history" }),
      ).toContainText("Tokens and estimated cost");
      await capture("system");

      await sidebar.getByRole("button", { name: "Collapse sidebar" }).click();
      await expect(pill).toBeVisible();
      await pill.hover();
      await expect(card).toContainText("Codex-SU");
      await capture("collapsed");
    } finally {
      await app.close();
      await rm(directory, { recursive: true, force: true });
    }
  },
);
