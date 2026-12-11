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
import { blendAt, minuteOf } from "../src/renderer/theme/circadian";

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

/** The `data-circadian` value the clock gives now. */
function clockPhase() {
  const { from, to } = blendAt(minuteOf(new Date()));
  return from === to ? from : `${from}-${to}`;
}

test.describe("circadian theme", coverage, () => {
  test.describe.configure({ mode: "serial" });
  let directory: string;
  let app: ElectronApplication;
  let page: Page;

  const sidebar = () =>
    page.getByRole("complementary", { name: "AgentOS sidebar" });
  const themes = () => page.getByRole("group", { name: "Theme" });
  const waveSwitch = () => page.getByRole("switch", { name: "Ambient wave" });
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
  async function openAppearance() {
    await sidebar()
      .getByRole("button", { name: "Settings", exact: true })
      .click();
    await page
      .getByRole("navigation", { name: "Settings sections" })
      .getByRole("button", { name: "Appearance", exact: true })
      .click();
    await expect(
      page.getByRole("heading", { name: "Appearance", level: 2 }),
    ).toBeVisible();
  }
  async function choose(mode: string) {
    const option = themes().getByRole("button", { name: mode, exact: true });
    await option.click();
    await expect(option).toHaveAttribute("aria-pressed", "true");
  }
  async function backToChat() {
    await sidebar().getByRole("button", { name: "Open Mira" }).click();
    await expect(chat()).toBeVisible();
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

  test("the sidebar has no theme dev control", async () => {
    await expect(page.getByTestId("theme-dev-switcher")).toHaveCount(0);
    await expect(sidebar().getByText(/Theme/)).toHaveCount(0);
  });

  test("Settings > Appearance offers Circadian by default and the four palettes", async () => {
    await openAppearance();
    await expect(themes().getByRole("button")).toHaveText([
      /^Circadian/,
      /^Aurora/,
      /^Zenith/,
      /^Horizon/,
      /^Eclipse/,
    ]);
    const circadian = themes().getByRole("button", {
      name: "Circadian",
      exact: true,
    });
    await expect(circadian).toHaveAttribute("aria-pressed", "true");
    await expect(circadian).toHaveAccessibleDescription(
      "Follows the time of day.",
    );
    await expect(waveSwitch()).toHaveAttribute("aria-checked", "true");
    await expect(page.getByRole("slider")).toHaveCount(0);
    await capture(app, "appearance-circadian");
  });

  test("each palette locks the theme", async () => {
    const backgrounds: Record<string, string> = {
      Aurora: "#1e3042",
      Zenith: "#1b2a2f",
      Horizon: "#24242a",
      Eclipse: "#1b1d27",
    };
    for (const [name, background] of Object.entries(backgrounds)) {
      await choose(name);
      await expect(
        themes().getByRole("button", { name: "Circadian", exact: true }),
      ).toHaveAttribute("aria-pressed", "false");
      expect(await phase()).toBe(name.toLowerCase());
      expect(await token("--cd-background")).toBe(background);
      await expect(page.locator("main").first()).toHaveCSS(
        "background-color",
        new RegExp(
          `rgb\\(${[1, 3, 5].map((i) => parseInt(background.slice(i, i + 2), 16)).join(", ")}\\)`,
        ),
      );
      await capture(app, `appearance-${name.toLowerCase()}`);
    }
  });

  test("the theme cards keep their size when the selection changes", async () => {
    const cards = () => themes().getByRole("button");
    const boxes = () =>
      cards().evaluateAll((elements) =>
        elements.map((element) => {
          const { x, y, width, height } = element.getBoundingClientRect();
          return { x, y, width, height };
        }),
      );
    // Default width, then a narrow one near the window minimum (740).
    for (const width of [1400, 760]) {
      await app.evaluate(
        ({ BrowserWindow }, width) =>
          BrowserWindow.getAllWindows()[0]!.setContentSize(width, 860),
        width,
      );
      await expect
        .poll(() => page.evaluate(() => window.innerWidth))
        .toBe(width);
      await choose("Circadian");
      const before = await boxes();
      expect(before).toHaveLength(5);
      // Equal heights across the group, tallest wins.
      expect(new Set(before.map((box) => box.height)).size).toBe(1);
      await capture(app, `appearance-cards-${width}-circadian`);
      for (const mode of ["Aurora", "Eclipse"]) {
        await choose(mode);
        expect(await boxes()).toEqual(before);
        await capture(app, `appearance-cards-${width}-${mode.toLowerCase()}`);
      }
    }
    await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0]!.setContentSize(1400, 860),
    );
    await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(1400);
  });

  test("Circadian follows the local time", async () => {
    // The renderer resolves the clock between these two samples, so a
    // phase boundary in between still matches one of them.
    const before = clockPhase();
    await choose("Circadian");
    const shown = await phase();
    expect([before, clockPhase()]).toContain(shown);
  });

  test("the choice survives a restart", async () => {
    await choose("Horizon");
    await waveSwitch().click();
    await expect(waveSwitch()).toHaveAttribute("aria-checked", "false");
    await app.close();
    await open();
    expect(await phase()).toBe("horizon");
    await expect(page.locator("html")).toHaveAttribute(
      "data-circadian-boot",
      "",
    );
    await expect(page.getByTestId("ambient-wave").first()).toBeHidden();
    await openAppearance();
    await expect(
      themes().getByRole("button", { name: "Horizon", exact: true }),
    ).toHaveAttribute("aria-pressed", "true");
    await expect(waveSwitch()).toHaveAttribute("aria-checked", "false");
    await capture(app, "appearance-wave-off");
    await waveSwitch().click();
    await expect(waveSwitch()).toHaveAttribute("aria-checked", "true");
  });

  test("a setting saved by the former dev control is migrated", async () => {
    await page.evaluate(() =>
      localStorage.setItem(
        "agentos.circadian",
        JSON.stringify({ mode: "auto", clock: 900, wave: false }),
      ),
    );
    await app.close();
    const before = clockPhase();
    await open();
    // The clock override (15:00) is dropped: the real time decides.
    expect([before, clockPhase()]).toContain(await phase());
    expect(
      await page.evaluate(() => localStorage.getItem("agentos.circadian")),
    ).toBe(JSON.stringify({ mode: "circadian", wave: false }));
    await openAppearance();
    await expect(
      themes().getByRole("button", { name: "Circadian", exact: true }),
    ).toHaveAttribute("aria-pressed", "true");
    await expect(waveSwitch()).toHaveAttribute("aria-checked", "false");
    await waveSwitch().click();
    await expect(waveSwitch()).toHaveAttribute("aria-checked", "true");
    await backToChat();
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
    await openAppearance();
    await waveSwitch().click();
    await expect(waveSwitch()).toHaveAttribute("aria-checked", "false");
    await expect(page.getByTestId("ambient-wave").first()).toBeHidden();
    await waveSwitch().click();
    await expect(waveSwitch()).toHaveAttribute("aria-checked", "true");
    await expect(page.getByTestId("ambient-wave").first()).toBeVisible();
  });

  test("the options and the switch work by keyboard with a visible focus ring", async () => {
    await openAppearance();
    const zenith = themes().getByRole("button", {
      name: "Zenith",
      exact: true,
    });
    // Outline and shadow together: both controls have a resting shadow, so
    // the ring shows as a change from the unfocused style.
    const ring = (locator: ReturnType<typeof waveSwitch>) =>
      locator.evaluate((element) => {
        const style = getComputedStyle(element);
        return `${style.outlineStyle} ${style.outlineWidth} ${style.boxShadow}`;
      });
    const focusVisible = (locator: ReturnType<typeof waveSwitch>) =>
      locator.evaluate((element) => element.matches(":focus-visible"));
    const restingOption = await ring(zenith);
    const restingSwitch = await ring(waveSwitch());
    await themes().getByRole("button", { name: "Aurora", exact: true }).focus();
    await page.keyboard.press("Tab");
    await expect(zenith).toBeFocused();
    expect(await focusVisible(zenith)).toBe(true);
    await expect.poll(() => ring(zenith)).not.toBe(restingOption);
    await page.keyboard.press("Space");
    await expect(zenith).toHaveAttribute("aria-pressed", "true");
    expect(await phase()).toBe("zenith");
    await capture(app, "appearance-keyboard-focus-option");
    await waveSwitch().focus();
    await expect(waveSwitch()).toBeFocused();
    expect(await focusVisible(waveSwitch())).toBe(true);
    await expect.poll(() => ring(waveSwitch())).not.toBe(restingSwitch);
    await capture(app, "appearance-keyboard-focus-switch");
    await page.keyboard.press("Space");
    await expect(waveSwitch()).toHaveAttribute("aria-checked", "false");
    await page.keyboard.press("Space");
    await expect(waveSwitch()).toHaveAttribute("aria-checked", "true");
  });

  test("the running wave costs no layout or paint per frame", async () => {
    await choose("Aurora");
    await backToChat();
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
