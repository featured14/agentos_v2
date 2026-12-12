import {
  _electron as electron,
  expect,
  test,
  type ElectronApplication,
  type Page,
} from "@playwright/test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { Shell } from "../src/shared/shell";

const coverage = { tag: ["@renderer"] };

test.describe("message chime", coverage, () => {
  test.describe.configure({ mode: "serial" });
  let directory: string;
  let app: ElectronApplication;
  let page: Page;

  const sidebar = () =>
    page.getByRole("complementary", { name: "AgentOS sidebar" });
  const chat = () =>
    page.getByRole("region", { name: "Conversation with Mira" });
  const chimes = () =>
    page.evaluate(() => (window as unknown as { __chimes: number }).__chimes);
  /** A chime fires after two IPC round trips, so a count read straight
   *  after a reply can miss it: settle briefly, then assert once. */
  async function settled() {
    await page.waitForTimeout(1_500);
    return chimes();
  }
  /** Waits out the ten-second burst window since the last unread reply. */
  async function waitQuiet() {
    const from = Date.now();
    await expect
      .poll(() => Date.now() - from, { timeout: 15_000 })
      .toBeGreaterThan(10_500);
  }
  async function send(text: string) {
    const replies =
      (await chat().getByRole("article", { name: "Reply from Mira" }).count()) +
      1;
    await chat().getByRole("textbox", { name: "Message Mira" }).fill(text);
    await chat().getByRole("button", { name: "Send message" }).click();
    await expect(
      chat().getByRole("article", { name: "Reply from Mira" }),
    ).toHaveCount(replies, { timeout: 30_000 });
  }
  async function setWindowActive(active: boolean) {
    await page.evaluate((active) => {
      Object.defineProperty(document, "visibilityState", {
        configurable: true,
        get: () => (active ? "visible" : "hidden"),
      });
      document.hasFocus = () => active;
      window.dispatchEvent(new Event(active ? "focus" : "blur"));
    }, active);
  }
  async function spy() {
    await page.evaluate(() => {
      const w = window as unknown as {
        __chimes: number;
        __contexts: number;
        AudioContext: typeof AudioContext;
      };
      w.__chimes = 0;
      w.__contexts = 0;
      const Real = w.AudioContext;
      w.AudioContext = class extends Real {
        constructor(...args: ConstructorParameters<typeof AudioContext>) {
          super(...args);
          w.__contexts++;
        }
        resume() {
          w.__chimes++;
          return super.resume();
        }
      };
    });
  }
  const launch = () =>
    electron.launch({
      args: [resolve(".test-build/e2e.js"), "--agentos-e2e"],
      env: {
        ...process.env,
        AGENTOS_E2E_USER_DATA: directory,
        AGENTOS_E2E_FAKE_CHAT: "1",
      },
    });

  test.beforeAll(async () => {
    test.setTimeout(120_000);
    directory = await mkdtemp(join(tmpdir(), "agentos-chime-"));
    app = await launch();
    page = await app.firstWindow();
    // The app opens on Control Center; the runtime heading only renders on
    // Agents. Open Agents the way the shell spec does: expand a collapsed
    // sidebar for the click, then collapse it again.
    const expand = page.getByRole("button", { name: "Expand sidebar" });
    const collapse = page.getByRole("button", { name: "Collapse sidebar" });
    await expect(expand.or(collapse)).toBeVisible();
    const wasCollapsed = await expand.isVisible();
    if (wasCollapsed) {
      await expand.click();
      await expect(collapse).toBeVisible();
    }
    await page.getByRole("button", { name: "Agents", exact: true }).click();
    await expect(
      page.getByRole("heading", { name: "Connect a runtime first" }),
    ).toBeVisible();
    if (wasCollapsed) {
      await collapse.click();
      await expect(expand).toBeVisible();
    }
    await page.evaluate(async () => {
      const shell = (window as unknown as { shell: Shell }).shell;
      for (const [runtime, label] of [
        ["codex", "Work"],
        ["claude", "Personal"],
      ] as const) {
        for (let i = 0; i < 100; i++) {
          const r = await shell.runtimeAction({ type: "add", runtime, label });
          if (!r.error) break;
          await new Promise((d) => setTimeout(d, 100));
        }
        for (let i = 0; i < 100; i++) {
          const s = await shell.runtimes();
          if (
            s.accounts.some(
              (a) => a.runtime === runtime && a.status === "connected",
            ) &&
            !s.login
          )
            break;
          await new Promise((d) => setTimeout(d, 100));
        }
      }
      const s = await shell.runtimes();
      const account = s.accounts.find((a) => a.runtime === "codex")!;
      const result = await shell.activate({
        preset: "personal",
        color: "Teal",
        persona: "",
        runtime: "codex",
        accountId: account.id,
        model: "fixture-model",
        effort: "medium",
        fullAccess: false,
        name: "Mira",
        revisionId: crypto.randomUUID(),
        folders: [],
      });
      if ("error" in result) throw new Error(result.error);
    });
    await app.close();
    app = await launch();
    page = await app.firstWindow();
    expect(
      await app.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows()[0]!.webContents.isAudioMuted(),
      ),
    ).toBe(true);
    await setWindowActive(true);
    await sidebar().getByRole("button", { name: "Open Mira" }).click();
    await expect(chat()).toBeVisible();
    await spy();
  });

  test.afterAll(async () => {
    await app?.close().catch(() => undefined);
    await rm(directory, { recursive: true, force: true });
  });

  test("no chime for a reply in the focused open chat", async () => {
    await send("hello");
    await expect(
      chat().getByRole("article", { name: "Reply from Mira" }),
    ).toContainText("Hello world");
    expect(await settled()).toBe(0);
    await expect(sidebar().locator("[data-unread]")).toHaveCount(0);
  });

  test("a reply that leaves an unread marker chimes once", async () => {
    await chat().getByRole("textbox", { name: "Message Mira" }).fill("slow 3");
    await chat().getByRole("button", { name: "Send message" }).click();
    // Look at another (new) chat while the reply runs.
    await sidebar().getByRole("button", { name: "New chat" }).first().click();
    await expect(sidebar().locator("[data-unread]").first()).toBeVisible({
      timeout: 30_000,
    });
    await expect.poll(chimes, { timeout: 5_000 }).toBeGreaterThanOrEqual(1);
    expect(await settled()).toBe(1);
  });

  test("a burst of unread replies chimes only once", async () => {
    // The app is in the background, so even the open chat's replies are unread.
    await setWindowActive(false);
    await expect(sidebar().locator("[data-unread]").first()).toBeVisible();
    // Start from a clean window: ten quiet seconds since test 2's reply.
    await waitQuiet();
    const before = await chimes();
    // The first unread reply of a new burst rings; later ones stay silent.
    await send("burst one");
    await expect.poll(chimes, { timeout: 5_000 }).toBe(before + 1);
    await send("burst two");
    await send("burst three");
    expect(await settled()).toBe(before + 1);
    // After ten quiet seconds the next burst rings again, once.
    await waitQuiet();
    await send("burst four");
    await send("burst five");
    await expect.poll(chimes, { timeout: 5_000 }).toBe(before + 2);
    expect(await settled()).toBe(before + 2);
    expect(
      await page.evaluate(
        () => (window as unknown as { __contexts: number }).__contexts,
      ),
    ).toBe(1);
  });
});
