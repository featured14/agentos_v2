import {
  _electron as electron,
  expect,
  test,
  type Page,
} from "@playwright/test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Shell } from "../src/shared/shell";
import type { RuntimeId } from "../src/shared/runtimes";

async function connectAccount(page: Page, runtime: RuntimeId, label: string) {
  const result = await page.evaluate(
    ({ runtime, label }) =>
      (window as unknown as { shell: Shell }).shell.runtimeAction({
        type: "add",
        runtime,
        label,
      }),
    { runtime, label },
  );
  expect(result).toEqual({});
  const connected = () =>
    page.evaluate(async (label) => {
      const { accounts, login } = await (
        window as unknown as { shell: Shell }
      ).shell.runtimes();
      return login
        ? undefined
        : accounts.find(
            (account) =>
              account.label === label && account.status === "connected",
          )?.id;
    }, label);
  await expect.poll(connected).toBeTruthy();
  return (await connected())!;
}

test(
  "opens Control Center, reveals Usage details and expands account graphs independently",
  { tag: ["@renderer"] },
  async ({}, info) => {
    const directory = await mkdtemp(join(tmpdir(), "agentos-usage-"));
    const app = await electron.launch({
      args: [resolve(".test-build/e2e.js"), "--agentos-e2e"],
      env: {
        ...process.env,
        AGENTOS_E2E_USER_DATA: directory,
        AGENTOS_E2E_USAGE: "1",
      },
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

      const claudeId = await connectAccount(
        page,
        "claude",
        "My Writing Account",
      );
      await connectAccount(page, "codex", "Engineering Seat");
      const offlineId = await connectAccount(page, "claude", "Old Workspace");
      expect(
        await page.evaluate(
          (id) =>
            (window as unknown as { shell: Shell }).shell.runtimeAction({
              type: "sign-out",
              id,
            }),
          offlineId,
        ),
      ).toEqual({});

      const db = new DatabaseSync(join(directory, "agentos.db"), {
        timeout: 1500,
      });
      const now = Date.now();
      try {
        const insert = db.prepare(`
          INSERT INTO usage_quota (account, window, bucket, at, used, resets, rejected)
          VALUES (?, ?, ?, ?, ?, ?, 0)
        `);
        const staleAt = now - 3 * 60 * 60_000;
        insert.run(
          claudeId,
          "fiveHour",
          Math.floor(staleAt / 300_000),
          staleAt,
          0.5,
          now + 60 * 60_000,
        );
        for (const [offset, used] of [
          [15, 0.3],
          [10, 0.6],
          [0, 0.86],
        ] as const) {
          const at = now - offset * 60_000;
          insert.run(
            claudeId,
            "sevenDay",
            Math.floor(at / 300_000),
            at,
            used,
            now + 60 * 60_000,
          );
        }
        // Simulate a database with quota history from the former CLI poller.
        insert.run(
          "gemini",
          "sevenDay",
          Math.floor(now / 300_000),
          now,
          0.4,
          null,
        );
        db.prepare(
          `
          INSERT INTO usage_turns (turn, account, at, input, output, cost)
          VALUES ('fixture-claude-turn', ?, ?, 1000, 200, 0.03)
        `,
        ).run(claudeId, now);
      } finally {
        db.close();
      }
      await sidebar
        .getByRole("button", { name: "System", exact: true })
        .click();
      const sections = page.getByRole("navigation", {
        name: "System sections",
      });
      const updatesLink = sections.getByRole("button", { name: "Updates" });
      const usageLink = sections.getByRole("button", { name: "Usage" });
      const updates = page.getByRole("region", { name: "Updates" });
      const usage = page.getByRole("region", { name: "Usage", exact: true });
      await expect(updatesLink).toHaveAttribute("aria-current", "page");
      await expect(updates).toContainText("No update notices.");
      await expect(usage).toBeHidden();
      await capture("system-updates");
      await usageLink.click();
      await expect(usageLink).toHaveAttribute("aria-current", "page");
      await expect(updates).toBeHidden();
      await usage.getByRole("button", { name: "Refresh", exact: true }).click();
      await expect(
        page.getByRole("button", {
          name: "Claude · My Writing Account",
          exact: true,
        }),
      ).toContainText("14%");
      await expect(usage.getByRole("button", { expanded: false })).toHaveCount(
        2,
      );
      await sidebar
        .getByRole("button", { name: "Control Center", exact: true })
        .click();
      const pill = sidebar.getByRole("button", { name: "Show usage" });
      const systemButton = sidebar.getByRole("button", {
        name: "System",
        exact: true,
      });
      const card = page.getByRole("dialog", { name: "Usage allowances" });
      await expect(pill).toHaveCSS("border-top-width", "0px");
      await expect(pill).toHaveCSS(
        "border-radius",
        await systemButton.evaluate(
          (button) => getComputedStyle(button).borderRadius,
        ),
      );
      await expect(pill).toContainText("∞");
      await expect(pill).toHaveAccessibleDescription(
        "Claude · My Writing Account, Codex · Engineering Seat",
      );
      await expect(pill.locator("span[style*='height:']")).toHaveCount(4);
      await pill.hover();
      await expect(card).toBeVisible();
      await card.getByRole("heading", { name: /Usage/ }).hover();
      await expect(card.getByRole("button", { name: /Details$/ })).toHaveCount(
        4,
      );
      await expect(card).not.toContainText(/Old Workspace|Gemini/);
      await expect(card).toContainText("Tokens today");
      await expect(card).toContainText("Last 7 days");
      await capture("hover-card");

      const meter = card.getByRole("button", {
        name: /Codex · Engineering Seat Week, no reported usage limit/,
      });
      await meter.focus();
      const codexDetail = page.getByRole("dialog", {
        name: "Codex · Engineering Seat Week details",
      });
      await expect(codexDetail).toContainText("No limits reported by Codex");
      await expect(codexDetail).toContainText("Polled from Codex every 5 min");
      await expect(codexDetail).toContainText("Last read attempt");
      await card
        .getByRole("button", {
          name: /Claude · My Writing Account 5h, 50% left/,
        })
        .focus();
      const staleDetail = page.getByRole("dialog", {
        name: "Claude · My Writing Account 5h details",
      });
      await expect(staleDetail).toContainText("Last known reading.");
      await expect(staleDetail).toContainText("Stale: no reading for 3 h");
      const claudeMeter = card.getByRole("button", {
        name: /Claude · My Writing Account Week, 14% left/,
      });
      await claudeMeter.focus();
      const detail = page.getByRole("dialog", {
        name: "Claude · My Writing Account Week details",
      });
      await expect(detail).toContainText("Resets in");
      await expect(detail).toContainText(/0[.,]03/);
      await expect(detail).toContainText("From Claude turns run in AgentOS");
      await expect(detail).toContainText(claudeId);
      await capture("details");
      await page.keyboard.press("Escape");
      await expect(detail).toBeHidden();
      await expect(card).toBeVisible();
      await card.getByRole("button", { name: "Open Usage" }).click();

      await expect(usageLink).toHaveAttribute("aria-current", "page");
      const codex = usage.getByRole("button", {
        name: "Codex · Engineering Seat",
        exact: true,
      });
      const claude = usage.getByRole("button", {
        name: "Claude · My Writing Account",
        exact: true,
      });
      const rows = usage.getByRole("button", { expanded: false });
      await expect(rows).toHaveCount(2);
      await expect(rows).toContainText([
        "Claude · My Writing Account",
        "Codex · Engineering Seat",
      ]);
      await expect(codex).toContainText("∞");
      await expect(claude).not.toContainText("∞");
      await expect(codex).toHaveAttribute("aria-expanded", "false");
      await expect(claude).toHaveAttribute("aria-expanded", "false");
      await codex.click();
      await claude.click();
      await expect(
        page.getByRole("img", { name: "Week · % left over the last 7 days" }),
      ).toBeVisible();
      const codexHistory = page.getByRole("region", {
        name: "Codex · Engineering Seat history",
      });
      await expect(codexHistory).toContainText("Polled from Codex every 5 min");
      await expect(codexHistory).toContainText("No limits reported by Codex");
      const claudeHistory = page.getByRole("region", {
        name: "Claude · My Writing Account history",
      });
      await expect(claudeHistory).toContainText("Tokens and estimated cost");
      await expect(claudeHistory).toContainText(
        "From Claude turns run in AgentOS",
      );
      await expect(claudeHistory).toContainText("Stale: no reading for 3 h");
      await capture("system");

      await updatesLink.click();
      await expect(updates).toBeVisible();
      await sidebar
        .getByRole("button", { name: "Settings", exact: true })
        .click();
      const settings = page.getByRole("region", { name: "Claude Code" });
      await settings
        .getByRole("button", { name: "Actions for My Writing Account" })
        .click();
      await page.getByRole("menuitem", { name: "Rename", exact: true }).click();
      const newLabel = settings.getByRole("textbox", {
        name: "New account label",
      });
      await expect(newLabel).toHaveValue("My Writing Account");
      await newLabel.fill("Personal");
      await settings
        .getByRole("button", { name: "Save name", exact: true })
        .click();
      await expect(
        settings.getByRole("button", { name: "Actions for Personal" }),
      ).toBeVisible();

      await sidebar.getByRole("button", { name: "Collapse sidebar" }).click();
      await expect(pill).toBeVisible();
      await pill.hover();
      await expect(card).toContainText("Codex · Engineering Seat");
      await expect(card).toContainText("Claude · Personal");
      await capture("collapsed");
      await card.getByRole("button", { name: "Open Usage" }).click();
      await expect(usageLink).toHaveAttribute("aria-current", "page");
      await expect(
        usage.getByRole("button", { name: "Claude · Personal", exact: true }),
      ).toContainText("14%");
    } finally {
      await app.close();
      await rm(directory, { recursive: true, force: true });
    }
  },
);

test(
  "ages page and sidebar meters at a quota reset without refreshing or moving charts",
  { tag: ["@renderer"] },
  async () => {
    const directory = await mkdtemp(join(tmpdir(), "agentos-usage-reset-"));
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
      const id = await connectAccount(page, "claude", "Reset account");
      const now = Date.now();
      const db = new DatabaseSync(join(directory, "agentos.db"), {
        timeout: 1500,
      });
      try {
        db.prepare(
          `INSERT INTO usage_quota (account, window, bucket, at, used, resets, rejected)
           VALUES (?, 'fiveHour', ?, ?, 0.9, ?, 0)`,
        ).run(id, Math.floor(now / 300_000), now, now + 60_000);
      } finally {
        db.close();
      }
      // Reload after installing the clock so all renderer timers use it.
      await page.clock.install({ time: new Date(now) });
      await page.reload();
      const sidebar = page.getByRole("complementary", {
        name: "AgentOS sidebar",
      });
      await sidebar
        .getByRole("button", { name: "System", exact: true })
        .click();
      await page
        .getByRole("navigation", { name: "System sections" })
        .getByRole("button", { name: "Usage", exact: true })
        .click();
      const usage = page.getByRole("region", { name: "Usage", exact: true });
      const account = usage.getByRole("button", {
        name: "Claude · Reset account",
        exact: true,
      });
      const pill = sidebar.getByRole("button", { name: "Show usage" });
      await expect(account.locator(".bg-warning")).toHaveCount(1);
      await expect(pill.locator(".bg-warning")).toHaveCount(1);
      await account.click();
      const figures = usage.locator("figure");
      await expect(figures).toHaveCount(3);
      const charts = await figures.evaluateAll((nodes) =>
        nodes.map((node) => node.outerHTML),
      );
      // Less than the existing five-minute Usage refresh interval.
      await page.clock.fastForward(61_000);
      await expect(account.locator(".bg-warning")).toHaveCount(0);
      await expect(account.locator(".bg-muted-foreground")).toHaveCount(1);
      await expect(pill.locator(".bg-warning")).toHaveCount(0);
      await expect(pill.locator(".bg-muted-foreground")).toHaveCount(1);
      await expect(usage).toContainText("Stale: the reset time has passed");
      expect(
        await figures.evaluateAll((nodes) =>
          nodes.map((node) => node.outerHTML),
        ),
      ).toEqual(charts);
      await pill.click();
      const allowances = page.getByRole("dialog", { name: "Usage allowances" });
      await allowances
        .getByRole("button", { name: /Reset account 5h, 10% left/ })
        .focus();
      const details = page.getByRole("dialog", {
        name: "Claude · Reset account 5h details",
      });
      await expect(details).toContainText("Last known reading.");
      await expect(details).toContainText("Stale: the reset time has passed");
    } finally {
      await app.close();
      await rm(directory, { recursive: true, force: true });
    }
  },
);

test(
  "shows no fake accounts without connected accounts and keeps Settings working",
  { tag: ["@renderer"] },
  async () => {
    const directory = await mkdtemp(join(tmpdir(), "agentos-usage-empty-"));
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
      const sidebar = page.getByRole("complementary", {
        name: "AgentOS sidebar",
      });
      await sidebar
        .getByRole("button", { name: "System", exact: true })
        .click();
      await page
        .getByRole("navigation", { name: "System sections" })
        .getByRole("button", { name: "Usage" })
        .click();
      const usage = page.getByRole("region", { name: "Usage", exact: true });
      await expect(usage).toBeVisible();
      await expect(usage.getByRole("button", { expanded: false })).toHaveCount(
        0,
      );
      await expect(usage).not.toContainText(
        /Claude-SU|Codex-SU|Claude-RL|Gemini|∞/,
      );
      await sidebar
        .getByRole("button", { name: "Control Center", exact: true })
        .click();
      await expect(
        sidebar.getByRole("button", { name: /Claude-SU|Codex-SU|Gemini/ }),
      ).toHaveCount(0);
      await sidebar
        .getByRole("button", { name: "Settings", exact: true })
        .click();
      const settingsNav = page.getByRole("navigation", {
        name: "Settings sections",
      });
      await expect(settingsNav).toBeVisible();
      await settingsNav.getByRole("button", { name: "Sounds" }).click();
      await expect(
        page.getByRole("region", { name: "Sounds", exact: true }),
      ).toBeVisible();
      const artifacts = process.env.AGENTOS_E2E_ARTIFACT_DIR;
      if (artifacts) {
        const output = join(artifacts, "screenshots");
        await mkdir(output, { recursive: true });
        const png = await app.evaluate(async ({ BrowserWindow }) => [
          ...(
            await BrowserWindow.getAllWindows()[0]!.webContents.capturePage()
          ).toPNG(),
        ]);
        await writeFile(join(output, "settings-sounds.png"), Buffer.from(png));
      }
    } finally {
      await app.close();
      await rm(directory, { recursive: true, force: true });
    }
  },
);
