import {
  _electron as electron,
  expect,
  test,
  type ElectronApplication,
} from "@playwright/test";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

function launch(directory: string) {
  return electron.launch({
    args: [resolve(".test-build/e2e.js"), "--agentos-e2e"],
    env: { ...process.env, AGENTOS_E2E_USER_DATA: directory },
  });
}

async function expectBackground(app: ElectronApplication) {
  expect(
    await app.evaluate(({ app, BrowserWindow }) => ({
      windows: BrowserWindow.getAllWindows().map((window) => ({
        visible: window.isVisible(),
        focused: window.isFocused(),
      })),
      dockVisible: app.dock?.isVisible() ?? false,
    })),
  ).toEqual({
    windows: [{ visible: false, focused: false }],
    dockVisible: false,
  });
}

const coverage = {
  tag: ["@main", "@preload", "@renderer", "@storage", "@agent-registry"],
};

test("startup, setup and persistence", coverage, async ({}, info) => {
  const directory = await mkdtemp(join(tmpdir(), "agentos-shell-"));
  let app: ElectronApplication | undefined;
  async function capture(name: string, instance: ElectronApplication) {
    const png = Buffer.from(
      await instance.evaluate(async ({ BrowserWindow }) => {
        const window = BrowserWindow.getAllWindows()[0];
        if (!window) throw new Error("Electron window missing");
        const capture = await window.webContents.capturePage();
        if (capture.isEmpty()) throw new Error("Background capture is empty");
        return [...capture.toPNG()];
      }),
    );
    const path = info.outputPath(`${name}.png`);
    await writeFile(path, png);
    await info.attach(name, { path, contentType: "image/png" });
    const output = process.env.AGENTOS_SCREENSHOT_DIR;
    if (output) {
      await mkdir(output, { recursive: true });
      await writeFile(join(output, `${name}.png`), png);
    }
  }

  try {
    app = await launch(directory);
    const page = await app.firstWindow();
    await expectBackground(app);
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await expect(
      page.getByRole("list", { name: "Startup checks" }),
    ).toBeVisible();
    await capture("01-startup", app);
    await expect(
      page.getByRole("heading", { name: "No agents yet" }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Collapse sidebar" }),
    ).toHaveAttribute("aria-expanded", "true");
    await capture("02-empty", app);
    const main = page.getByRole("main");
    const gap = page.locator('[data-slot="sidebar-gap"]');
    const sidebar = page.getByRole("complementary", {
      name: "AgentOS sidebar",
    });
    await page.evaluate(() => {
      const gap = document.querySelector('[data-slot="sidebar-gap"]');
      gap?.addEventListener("transitionend", (event) => {
        if (
          event instanceof TransitionEvent &&
          event.propertyName === "width" &&
          event.target === gap
        )
          gap.setAttribute("data-width-duration", String(event.elapsedTime));
      });
    });
    await page.getByRole("button", { name: "Collapse sidebar" }).click();
    await expect
      .poll(async () => Math.round((await gap.boundingBox())?.width ?? 0))
      .toBe(58);
    await expect(gap).toHaveAttribute("data-width-duration", /^0\.2/);
    const before = await main.boundingBox();
    await page.mouse.move(400, 180);
    await sidebar.hover();
    await expect
      .poll(async () => Math.round((await sidebar.boundingBox())?.width ?? 0))
      .toBe(228);
    expect(await main.boundingBox()).toEqual(before);
    await capture("03-overlay", app);
    // The hover overlay closes when the pointer leaves it.
    await page.mouse.move(400, 180);
    await expect
      .poll(async () =>
        Math.abs(((await sidebar.boundingBox())?.width ?? 0) - 58),
      )
      .toBeLessThanOrEqual(1);

    const addAgent = page.getByRole("button", { name: "Add agent" });
    const agents = sidebar.getByRole("region", { name: "Agents" });
    await addAgent.click();
    await agents.getByRole("button", { name: "Agents", exact: true }).click();
    await expect(
      page.getByRole("heading", { name: "No agents yet" }),
    ).toBeVisible();
    await addAgent.click();
    await expect(
      page.getByRole("heading", { name: "Set the identity" }),
    ).toBeFocused();
    await capture("04-identity", app);
    await expect(page.getByText("Step 1 of 4")).toBeVisible();
    await expect(
      page.getByRole("textbox", { name: "Persona prompt (optional)" }),
    ).toHaveValue("");
    const next = page.getByRole("button", { name: "Continue", exact: true });
    await next.click();
    await expect(page.getByRole("alert")).toHaveText(
      "Enter a name for your agent.",
    );
    await page.getByRole("textbox", { name: "Name", exact: true }).fill("Mira");
    const colour = page.getByRole("combobox", { name: "Agent colour" });
    await colour.press("Space");
    await page.getByRole("option", { name: "Blue" }).click();
    await expect(colour).toHaveText("Blue");
    await next.click();
    const runtime = page.getByRole("combobox", {
      name: "Runtime",
      exact: true,
    });
    await runtime.click();
    await page.getByRole("option", { name: "Codex", exact: true }).click();
    await expect(
      page.getByRole("combobox", { name: "Model", exact: true }),
    ).toHaveText("gpt-5.4");
    await expect(
      page.getByRole("combobox", { name: "Account" }),
    ).toBeDisabled();
    await next.click();
    await expect(
      page.getByRole("switch", { name: "Full access" }),
    ).not.toBeChecked();
    await page.getByRole("button", { name: "Add folder" }).click();
    const workspace = await realpath(join(directory, "workspace"));
    const permission = page.getByRole("combobox", {
      name: `Permission for ${workspace}`,
    });
    await expect(permission).toHaveText("Read only");
    await permission.click();
    await page.getByRole("option", { name: "Read & write" }).click();
    await expect(permission).toHaveText("Read & write");
    await capture("05-access", app);
    await next.click();
    await expect(page.getByText("Step 4 of 4")).toBeVisible();
    await expect(page.getByText("No custom persona")).toBeVisible();
    await expect(page.getByText("Preset", { exact: true })).toHaveCount(0);
    await capture("06-review", app);
    await page.getByRole("button", { name: "Activate", exact: true }).click();
    await expect(page.getByRole("button", { name: "Open Mira" })).toBeVisible();
    await expect(
      page.getByRole("heading", { name: "No messages yet" }),
    ).toBeVisible();
    await capture("07-chat", app);
    await expectBackground(app);
    await app.close();
    app = await launch(directory);
    const reopened = await app.firstWindow();
    await expectBackground(app);
    await expect(
      reopened.getByRole("button", { name: "Expand sidebar" }),
    ).toBeVisible();
    await reopened.getByRole("button", { name: "Open Mira" }).click();
    await expect(
      reopened.getByRole("heading", { name: "No messages yet" }),
    ).toBeVisible();
  } finally {
    try {
      await app?.close();
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }
});
