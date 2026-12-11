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
import type { Shell } from "../src/shared/shell";

const coverage = { tag: ["@renderer"] };

function launch(directory: string) {
  return electron.launch({
    args: [resolve(".test-build/e2e.js"), "--agentos-e2e"],
    env: {
      ...process.env,
      AGENTOS_E2E_USER_DATA: directory,
      AGENTOS_E2E_FAKE_CHAT: "1",
    },
  });
}

/** Mira on a fixture Codex account. */
async function activate(page: Page) {
  return page.evaluate(async () => {
    const shell = (window as unknown as { shell: Shell }).shell;
    for (let i = 0; i < 100; i++) {
      const result = await shell.runtimeAction({
        type: "add",
        runtime: "codex",
        label: "Work",
      });
      if (!result.error) break;
      await new Promise((done) => setTimeout(done, 100));
    }
    let accountId = "";
    for (let i = 0; i < 100 && !accountId; i++) {
      const state = await shell.runtimes();
      const account = state.accounts.find(
        (entry) => entry.runtime === "codex" && entry.status === "connected",
      );
      if (account && !state.login) accountId = account.id;
      else await new Promise((done) => setTimeout(done, 100));
    }
    if (!accountId) throw new Error("Fixture account did not connect");
    const result = await shell.activate({
      preset: "personal",
      color: "Teal",
      persona: "",
      runtime: "codex",
      accountId,
      model: "fixture-model",
      effort: "medium",
      fullAccess: false,
      name: "Mira",
      revisionId: crypto.randomUUID(),
      folders: [],
    });
    if ("error" in result) throw new Error(result.error);
  });
}

/** Saves a window capture to the artifact folder, when one is set. */
async function capture(app: ElectronApplication, name: string) {
  const artifacts = process.env.AGENTOS_E2E_ARTIFACT_DIR;
  const output =
    process.env.AGENTOS_SCREENSHOT_DIR ??
    (artifacts && join(artifacts, "screenshots"));
  if (!output) return;
  const png = await app.evaluate(async ({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows()[0]!;
    await window.webContents.executeJavaScript(
      "new Promise((done) => setTimeout(() => requestAnimationFrame(() => requestAnimationFrame(done)), 300))",
    );
    return [...(await window.webContents.capturePage()).toPNG()];
  });
  await mkdir(output, { recursive: true });
  await writeFile(join(output, `circadian-${name}.png`), Buffer.from(png));
}

test.describe("circadian theme", coverage, () => {
  test.describe.configure({ mode: "serial" });
  let directory: string;
  let app: ElectronApplication;
  let page: Page;

  const switcher = () => page.getByTestId("theme-dev-switcher");
  const panel = () => page.getByRole("dialog");
  const phase = () =>
    page.evaluate(() => document.documentElement.dataset.circadian);
  const token = (name: string) =>
    page.evaluate(
      (name) => document.documentElement.style.getPropertyValue(name),
      name,
    );
  const chat = () =>
    page.getByRole("region", { name: "Conversation with Mira" });

  async function open() {
    app = await launch(directory);
    page = await app.firstWindow();
    await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0]!.setContentSize(1400, 860),
    );
    await page
      .getByRole("complementary", { name: "AgentOS sidebar" })
      .getByRole("button", { name: "Open Mira" })
      .click();
    await expect(chat()).toBeVisible();
  }
  async function choose(mode: string) {
    await switcher().click();
    await panel().getByRole("button", { name: mode, exact: true }).click();
    await expect(
      panel().getByRole("button", { name: mode, exact: true }),
    ).toHaveAttribute("aria-pressed", "true");
    await page.keyboard.press("Escape");
    await expect(panel()).toBeHidden();
  }

  test.beforeAll(async () => {
    test.setTimeout(120_000);
    directory = await mkdtemp(join(tmpdir(), "agentos-circadian-"));
    app = await launch(directory);
    page = await app.firstWindow();
    await expect(
      page.getByRole("heading", { name: "Connect a runtime first" }),
    ).toBeVisible();
    await activate(page);
    await app.close();
    await open();
    await chat()
      .getByRole("textbox", { name: "Message Mira" })
      .fill("Are you still here?");
    await chat().getByRole("button", { name: "Send message" }).click();
    await expect(
      chat().getByRole("article", { name: "Reply from Mira" }).last(),
    ).toContainText("Hello world", { timeout: 30_000 });
  });

  test.afterAll(async () => {
    await app?.close().catch(() => undefined);
    await rm(directory, { recursive: true, force: true });
  });

  test("the palette is set on <html> by the head script", async () => {
    await expect(
      page.locator('head script[src="./theme-boot.js"]'),
    ).toHaveCount(1);
    // Set only by the boot script, which runs before <body> is parsed.
    await expect(page.locator("html")).toHaveAttribute(
      "data-circadian-boot",
      "",
    );
    expect(await phase()).toBeTruthy();
    expect(await token("--cd-background")).toMatch(/^#[0-9a-f]{6}$/);
  });

  test("the dev switcher locks each palette", async () => {
    const backgrounds: Record<string, string> = {
      Aurora: "#1e3042",
      Zenith: "#1b2a2f",
      Horizon: "#24242a",
      Eclipse: "#1b1d27",
    };
    for (const [name, background] of Object.entries(backgrounds)) {
      await choose(name);
      expect(await phase()).toBe(name.toLowerCase());
      expect(await token("--cd-background")).toBe(background);
      await expect(page.locator("main").first()).toHaveCSS(
        "background-color",
        new RegExp(
          `rgb\\(${[1, 3, 5].map((i) => parseInt(background.slice(i, i + 2), 16)).join(", ")}\\)`,
        ),
      );
      await capture(app, name.toLowerCase());
    }
  });

  test("the time slider scrubs through a transition", async () => {
    await choose("Auto");
    await switcher().click();
    const slider = panel().getByRole("slider", { name: /Time of day/ });
    await slider.fill("900");
    await expect(panel()).toContainText("Zenith → Horizon · 50%");
    expect(await phase()).toBe("zenith-horizon");
    await slider.fill("1020");
    await expect(panel().getByText(/^Now:/)).toHaveText("Now: Horizon");
    await slider.fill("900");
    await page.keyboard.press("Escape");
    await expect(switcher()).toHaveAccessibleName(
      "Theme (dev control): Zenith → Horizon · 50%",
    );
    await capture(app, "zenith-horizon-15h00");
  });

  test("the choice survives a restart", async () => {
    await app.close();
    await open();
    expect(await phase()).toBe("zenith-horizon");
    await switcher().click();
    await expect(panel()).toContainText("15:00 (override)");
    await panel().getByRole("button", { name: "Use clock" }).click();
    await expect(panel()).not.toContainText("(override)");
    await page.keyboard.press("Escape");
  });

  test("the ambient wave is decorative and still under Reduce Motion", async () => {
    const waves = page.getByTestId("ambient-wave");
    await expect(waves.first()).toHaveAttribute("aria-hidden", "true");
    await expect(waves.first()).toHaveCSS("pointer-events", "none");
    const running = () =>
      page.evaluate(
        () =>
          document
            .getAnimations()
            .filter(
              (animation) =>
                animation.effect instanceof KeyframeEffect &&
                animation.effect.target instanceof Element &&
                animation.effect.target.hasAttribute("data-wave-layer"),
            ).length,
      );
    await expect.poll(running).toBeGreaterThan(0);
    await page.emulateMedia({ reducedMotion: "reduce" });
    await expect.poll(running).toBe(0);
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await expect.poll(running).toBeGreaterThan(0);
  });

  test("the wave off switch hides the wave and stops its animation", async () => {
    await switcher().click();
    const toggle = panel().getByRole("switch", { name: "Ambient wave" });
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-checked", "false");
    await expect(page.getByTestId("ambient-wave").first()).toBeHidden();
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-checked", "true");
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("ambient-wave").first()).toBeVisible();
  });

  test("the running wave costs no layout or paint per frame", async () => {
    await choose("Aurora");
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Performance.enable");
    const metrics = async () =>
      Object.fromEntries(
        (await cdp.send("Performance.getMetrics")).metrics.map((m) => [
          m.name,
          m.value,
        ]),
      ) as Record<string, number>;
    const cpu = () =>
      app.evaluate(({ app }) =>
        app
          .getAppMetrics()
          .map((m) => ({ type: m.type, cpu: m.cpu.percentCPUUsage })),
      );
    const measure = async () => {
      await cpu(); // percentCPUUsage counts from the previous call
      const before = await metrics();
      await page.waitForTimeout(3000);
      const after = await metrics();
      const delta = (name: string) => (after[name] ?? 0) - (before[name] ?? 0);
      return {
        layouts: delta("LayoutCount"),
        styleRecalcs: delta("RecalcStyleCount"),
        mainThreadBusy: delta("TaskDuration") / 3,
        processes: await cpu(),
      };
    };
    const on = await measure();
    await page.emulateMedia({ reducedMotion: "reduce" });
    const off = await measure();
    await page.emulateMedia({ reducedMotion: "no-preference" });
    const output = process.env.AGENTOS_E2E_ARTIFACT_DIR;
    if (output)
      await writeFile(
        join(output, "circadian-wave-cost.json"),
        JSON.stringify({ on, off }, null, 2),
      );
    console.log("circadian wave cost", JSON.stringify({ on, off }));
    // Transform-only animations: no layout per frame (3 s = ~180 frames).
    expect(on.layouts).toBeLessThan(10);
    expect(on.mainThreadBusy).toBeLessThan(0.1);
  });
});
