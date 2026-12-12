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

const coverage = { tag: ["@main", "@renderer", "@scheduler", "@storage"] };

test.describe("settings sounds", coverage, () => {
  test.describe.configure({ mode: "serial" });
  let directory: string;
  let app: ElectronApplication;
  let page: Page;
  let miraId: string;

  const launch = () =>
    electron.launch({
      args: [resolve(".test-build/e2e.js"), "--agentos-e2e"],
      env: {
        ...process.env,
        AGENTOS_E2E_USER_DATA: directory,
        AGENTOS_E2E_FAKE_CHAT: "1",
      },
    });
  const sidebar = () =>
    page.getByRole("complementary", { name: "AgentOS sidebar" });
  const chat = () =>
    page.getByRole("region", { name: "Conversation with Mira" });
  const counters = () =>
    page.evaluate(() => {
      const w = window as unknown as { __osc: number; __ctx: number };
      return { osc: w.__osc, ctx: w.__ctx };
    });
  const screenshot = async (name: string) => {
    const output = process.env.AGENTOS_SCREENSHOT_DIR;
    if (!output) return;
    const png = await app.evaluate(async ({ BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows()[0]!;
      await window.webContents.executeJavaScript(
        "new Promise((d) => setTimeout(() => requestAnimationFrame(() => requestAnimationFrame(d)), 300))",
      );
      return [...(await window.webContents.capturePage()).toPNG()];
    });
    await mkdir(output, { recursive: true });
    await writeFile(join(output, `${name}.png`), Buffer.from(png));
  };
  async function prepare() {
    page = await app.firstWindow();
    await page.evaluate(() => {
      Object.defineProperty(document, "visibilityState", {
        configurable: true,
        get: () => "visible",
      });
      document.hasFocus = () => true;
      window.dispatchEvent(new Event("focus"));
      const w = window as unknown as Record<string, number>;
      w.__osc = 0;
      w.__ctx = 0;
      const d = Object.getOwnPropertyDescriptor(
        OscillatorNode.prototype,
        "type",
      )!;
      Object.defineProperty(OscillatorNode.prototype, "type", {
        configurable: true,
        enumerable: true,
        get: d.get,
        set(this: OscillatorNode, v: OscillatorType) {
          w.__osc!++;
          d.set!.call(this, v);
        },
      });
      const Real = window.AudioContext;
      window.AudioContext = class extends Real {
        constructor(...a: ConstructorParameters<typeof AudioContext>) {
          super(...a);
          w.__ctx!++;
        }
      };
    });
    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0]!.setContentSize(1400, 900);
    });
  }
  async function openSounds() {
    await sidebar()
      .getByRole("button", { name: "Settings", exact: true })
      .click();
    await page
      .getByRole("navigation", { name: "Settings sections" })
      .getByRole("button", { name: "Sounds", exact: true })
      .click();
    return page.getByRole("region", { name: "Sounds", exact: true });
  }
  async function remind(text: string) {
    await page.evaluate(
      async ({ agentId, text }) => {
        const shell = (window as unknown as { shell: Shell }).shell;
        const work = async (request: Record<string, unknown>) => {
          const r = await shell.work(request as never);
          if (!r.ok) throw new Error(r.error);
          return r.value as never as { id: string };
        };
        const project = await work({
          kind: "projectCreate",
          agentId,
          name: "Sounds",
        });
        const chat = await work({
          kind: "chatCreate",
          agentId,
          projectId: project.id,
          title: "Reminder chat",
        });
        const r = await (window as unknown as { shell: Shell }).shell.schedule({
          kind: "create",
          agentId,
          projectId: project.id,
          chatId: chat.id,
          input: {
            when: { inMinutes: 0.05 },
            action: "notify",
            payload: text,
            importance: "important",
          },
        } as never);
        if (!r.ok) throw new Error(r.error);
      },
      { agentId: miraId, text },
    );
  }

  test.beforeAll(async () => {
    test.setTimeout(120_000);
    directory = await mkdtemp(join(tmpdir(), "agentos-sounds-settings-"));
    app = await launch();
    page = await app.firstWindow();
    await expect(
      page.getByRole("heading", { name: "Control Center" }),
    ).toBeVisible();
    miraId = await page.evaluate(async () => {
      const shell = (window as unknown as { shell: Shell }).shell;
      await shell.runtimeAction({
        type: "add",
        runtime: "codex",
        label: "Work",
      });
      let id: string | undefined;
      for (let i = 0; i < 100 && !id; i++) {
        id = (await shell.runtimes()).accounts.find(
          (a) => a.status === "connected",
        )?.id;
        if (!id) await new Promise((d) => setTimeout(d, 100));
      }
      const r = await shell.activate({
        preset: "personal",
        color: "Teal",
        persona: "",
        runtime: "codex",
        accountId: id!,
        model: "fixture-model",
        effort: "medium",
        fullAccess: false,
        name: "Mira",
        revisionId: crypto.randomUUID(),
        folders: [],
      });
      if ("error" in r) throw new Error(r.error);
      return r.agent.id;
    });
    await app.close();
    app = await launch();
    await prepare();
  });
  test.afterAll(async () => {
    await app?.close().catch(() => undefined);
    await rm(directory, { recursive: true, force: true });
  });

  test("a reminder plays the selected notification sound", async () => {
    const section = await openSounds();
    const picker = section.getByRole("combobox", {
      name: "Notification sound",
      exact: true,
    });
    await picker.click();
    await screenshot("sounds-picker-open");
    await page.getByRole("option", { name: "Sea Glass" }).click();
    await expect(picker).toHaveText("Sea Glass");
    await screenshot("sounds-page");
    const before = (await counters()).osc;
    await remind("Sea glass reminder");
    // Sea Glass has three partials; the default Wood Tap has two.
    await expect
      .poll(async () => (await counters()).osc, {
        timeout: 30_000,
      })
      .toBe(before + 3);
  });

  test("message sound off stops the chime; Play still previews", async () => {
    const section = await openSounds();
    await section
      .getByRole("switch", { name: "Enable new message sound" })
      .click();
    await expect(
      section.getByRole("switch", { name: "Enable new message sound" }),
    ).toHaveAttribute("aria-checked", "false");
    await sidebar().getByRole("button", { name: "Open Mira" }).click();
    await expect(chat()).toBeVisible();
    // Leave the app unfocused so replies are unread and would chime.
    await page.evaluate(() => {
      Object.defineProperty(document, "visibilityState", {
        configurable: true,
        get: () => "hidden",
      });
      document.hasFocus = () => false;
      window.dispatchEvent(new Event("blur"));
    });
    const before = await counters();
    await chat().getByRole("textbox", { name: "Message Mira" }).fill("quiet");
    await chat().getByRole("button", { name: "Send message" }).click();
    await expect(
      chat().getByRole("article", { name: "Reply from Mira" }),
    ).toBeVisible({ timeout: 30_000 });
    await expect(sidebar().locator("[data-unread]").first()).toBeVisible();
    // A chime fires after two IPC round trips: settle briefly, then assert once.
    await page.waitForTimeout(1_500);
    expect(await counters()).toEqual(before);
    // Preview works while off.
    await page.evaluate(() => {
      Object.defineProperty(document, "visibilityState", {
        configurable: true,
        get: () => "visible",
      });
      document.hasFocus = () => true;
      window.dispatchEvent(new Event("focus"));
    });
    const sec = await openSounds();
    await sec.getByRole("button", { name: "Play new message sound" }).click();
    await expect.poll(async () => (await counters()).osc).toBe(before.osc + 2);
    expect((await counters()).ctx).toBe(1);
  });

  test("selections and switches survive a relaunch", async () => {
    let section = await openSounds();
    await section
      .getByRole("combobox", { name: "New message sound", exact: true })
      .click();
    await page.getByRole("option", { name: "Dawn Bell" }).click();
    const notificationSwitch = section.getByRole("switch", {
      name: "Enable notification sound",
    });
    await expect(
      section.getByRole("combobox", { name: "New message sound", exact: true }),
    ).toHaveText("Dawn Bell");
    await notificationSwitch.click();
    // Wait until the switch shows the saved "off" state before closing.
    await expect(notificationSwitch).toHaveAttribute("aria-checked", "false");
    await app.close();
    app = await launch();
    await prepare();
    section = await openSounds();
    await expect(
      section.getByRole("combobox", {
        name: "Notification sound",
        exact: true,
      }),
    ).toHaveText("Sea Glass");
    await expect(
      section.getByRole("combobox", { name: "New message sound", exact: true }),
    ).toHaveText("Dawn Bell");
    await expect(
      section.getByRole("switch", { name: "Enable notification sound" }),
    ).toHaveAttribute("aria-checked", "false");
    await expect(
      section.getByRole("switch", { name: "Enable new message sound" }),
    ).toHaveAttribute("aria-checked", "false");
  });
});
