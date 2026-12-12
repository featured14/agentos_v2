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
import type { NoticeInput } from "../src/shared/notifications";
import type { Shell } from "../src/shared/shell";

const coverage = {
  tag: ["@main", "@renderer", "@scheduler", "@storage"],
};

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

async function capture(app: ElectronApplication, name: string) {
  const output = process.env.AGENTOS_SCREENSHOT_DIR;
  if (!output) return;
  const png = await app.evaluate(async ({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows()[0]!;
    await window.webContents.executeJavaScript(
      "new Promise((done) => setTimeout(() => requestAnimationFrame(() => requestAnimationFrame(done)), 300))",
    );
    return [...(await window.webContents.capturePage()).toPNG()];
  });
  await mkdir(output, { recursive: true });
  await writeFile(join(output, `${name}.png`), Buffer.from(png));
}

test.describe("notifications UI", coverage, () => {
  test.describe.configure({ mode: "serial" });
  let directory: string;
  let app: ElectronApplication;
  let page: Page;
  let miraId: string;
  let release: { id: string; planning: string; notes: string };

  const sidebar = () =>
    page.getByRole("complementary", { name: "AgentOS sidebar" });
  const bell = () => sidebar().getByRole("button", { name: /^Notifications/ });
  const inbox = () => page.getByRole("region", { name: "Notifications inbox" });
  const folder = () => sidebar().locator('[data-project="Release"]');

  const work = (request: Record<string, unknown>) =>
    page.evaluate(async (request) => {
      const result = await (window as unknown as { shell: Shell }).shell.work(
        request as never,
      );
      if (!result.ok) throw new Error(result.error);
      return result.value as never as { id: string };
    }, request);
  const send = (chatId: string, prompt: string) =>
    page.evaluate(
      async ({ agentId, chatId, prompt }) => {
        await (window as unknown as { shell: Shell }).shell.chatSend({
          agentId,
          chatId,
          turnId: crypto.randomUUID(),
          prompt,
        });
      },
      { agentId: miraId, chatId, prompt },
    );
  const sounds = () =>
    page.evaluate(
      () => (window as unknown as { __oscillators: number }).__oscillators,
    );
  const nativeCount = async () =>
    (await page.evaluate(
      () => (window as unknown as { __native: number }).__native,
    )) +
    (await app.evaluate(
      () => (globalThis as unknown as { __native?: number }).__native ?? 0,
    ));
  const postUpdate = (version: string) =>
    app.evaluate(async (_electron, version) => {
      const post = (
        globalThis as typeof globalThis & {
          postFixtureNotice?: (notice: NoticeInput) => Promise<void>;
        }
      ).postFixtureNotice;
      if (!post) throw new Error("Notification fixture unavailable");
      await post({ kind: "update", version });
    }, version);

  test.beforeAll(async () => {
    test.setTimeout(180_000);
    directory = await mkdtemp(join(tmpdir(), "agentos-notifications-ui-"));
    app = await launch(directory);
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
      let accountId: string | undefined;
      for (let i = 0; i < 100 && !accountId; i++) {
        const state = await shell.runtimes();
        accountId = state.accounts.find(
          (account) => account.status === "connected",
        )?.id;
        if (!accountId) await new Promise((done) => setTimeout(done, 100));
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
      return result.agent.id;
    });
    await app.close();
    app = await launch(directory);
    page = await app.firstWindow();
    await page.evaluate(() => {
      Object.defineProperty(document, "visibilityState", {
        configurable: true,
        get: () => "visible",
      });
      document.hasFocus = () => true;
      window.dispatchEvent(new Event("focus"));
      // Spies: oscillators the Wood tap configures (two per playback, chime excluded) and any
      // web Notification; the main process spy covers Electron's Notification.
      const w = window as unknown as Record<string, number>;
      w.__oscillators = 0;
      w.__native = 0;
      // The wood tap sets an explicit oscillator type; the message chime never
      // does, so counting type assignments counts only the wood tap.
      const descriptor = Object.getOwnPropertyDescriptor(
        OscillatorNode.prototype,
        "type",
      );
      if (descriptor?.set && descriptor.get) {
        const { get, set } = descriptor;
        Object.defineProperty(OscillatorNode.prototype, "type", {
          configurable: true,
          enumerable: true,
          get,
          set(this: OscillatorNode, value: OscillatorType) {
            w.__oscillators = (w.__oscillators ?? 0) + 1;
            set.call(this, value);
          },
        });
      }
      // The message chime now shares the player and sets a type too; its
      // 660 Hz and 880 Hz tones are subtracted again so only other sounds count.
      const original = AudioParam.prototype.setValueAtTime;
      AudioParam.prototype.setValueAtTime = function (
        this: AudioParam,
        value: number,
        time: number,
      ) {
        if (value === 660 || value === 880)
          w.__oscillators = (w.__oscillators ?? 0) - 1;
        return original.call(this, value, time);
      };
      const Original = window.Notification;
      window.Notification = new Proxy(Original, {
        construct(target, args) {
          w.__native = (w.__native ?? 0) + 1;
          return Reflect.construct(target, args);
        },
      });
    });
    await app.evaluate(({ Notification }) => {
      const g = globalThis as unknown as { __native?: number };
      g.__native = 0;
      const show = Notification.prototype.show;
      Notification.prototype.show = function (this: Electron.Notification) {
        g.__native = (g.__native ?? 0) + 1;
        return show.call(this);
      };
    });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0]!.setContentSize(1400, 900);
    });
    await sidebar().getByRole("button", { name: "Open Mira" }).click();
    const project = await work({
      kind: "projectCreate",
      agentId: miraId,
      name: "Release",
    });
    const planning = await work({
      kind: "chatCreate",
      agentId: miraId,
      projectId: project.id,
      title: "Release planning",
    });
    const notes = await work({
      kind: "chatCreate",
      agentId: miraId,
      projectId: project.id,
      title: "Release notes",
    });
    release = { id: project.id, planning: planning.id, notes: notes.id };
  });

  test.afterAll(async () => {
    await app?.close().catch(() => undefined);
    await rm(directory, { recursive: true, force: true });
  });

  test("chat markers: green count, amber count, amber dot, project summary, rail", async () => {
    await send(release.notes, "Draft the release notes");
    const folderButton = folder().getByRole("button", {
      name: /Release project, 1 unread reply/,
    });
    await expect(folderButton).toBeVisible({ timeout: 20_000 });
    await expect(
      folder().locator('[data-unread="1"]:not([data-attention])'),
    ).toBeVisible();
    await folderButton.click();
    const notesRow = folder().getByRole("button", {
      name: /Release notes.*1 unread reply/,
    });
    await expect(notesRow.locator('[data-unread="1"]')).toBeVisible();
    await expect(notesRow.locator("[data-attention]")).toHaveCount(0);
    await capture(app, "sidebar-green-count");

    await send(
      release.planning,
      `task-tool memory_save ${JSON.stringify({
        title: "Release window",
        content: "Releases ship on Thursdays.",
        kind: "fact",
        scope: "everyone",
        global: true,
      })}`,
    );
    const planningRow = folder().getByRole("button", {
      name: /Release planning.*1 unread reply, Needs your attention/,
    });
    await expect(
      planningRow.locator('[data-unread="1"][data-attention="true"]'),
    ).toBeVisible({ timeout: 20_000 });
    await capture(app, "sidebar-amber-count");

    // Opening the chat clears the unread count; the attention marker stays.
    await planningRow.click();
    const opened = folder()
      .getByRole("button", { name: /Release planning.*Needs your attention/ })
      .and(folder().locator("[aria-current=page]"));
    await expect(opened.locator("[data-attention]")).toBeVisible();
    await expect(opened.locator("[data-unread]")).toHaveCount(0);
    await capture(app, "sidebar-amber-dot");

    // Collapsed project summary: the folder row alone carries the marker.
    await folder()
      .getByRole("button", { name: /Release project/ })
      .click();
    await expect(
      folder().getByRole("button", { name: /Release project/ }),
    ).toHaveAttribute("aria-expanded", "false");
    const summary = folder().locator(
      '[data-unread="1"][data-attention="true"]',
    );
    await expect(summary).toBeVisible();
    // The summary is amber (warning), not green (success).
    const colours = await summary.evaluate((element) => {
      const resolve = (token: string) => {
        const probe = document.createElement("span");
        probe.style.backgroundColor = `var(${token})`;
        document.body.append(probe);
        const colour = getComputedStyle(probe).backgroundColor;
        probe.remove();
        return colour;
      };
      return {
        actual: getComputedStyle(element).backgroundColor,
        warning: resolve("--warning"),
        success: resolve("--success"),
      };
    });
    expect(colours.warning).not.toBe(colours.success);
    expect(colours.actual).toBe(colours.warning);
    await capture(app, "sidebar-collapsed-project-summary");

    await sidebar().getByRole("button", { name: "Collapse sidebar" }).click();
    await expect(
      sidebar().getByRole("button", {
        name: /Open Mira.*Needs your attention/,
      }),
    ).toBeVisible();
    await capture(app, "sidebar-icon-rail");
    await sidebar().getByRole("button", { name: "Expand sidebar" }).click();
  });

  test("empty inbox, then a firing reminder creates an item and plays the sound once", async () => {
    await bell().click();
    await expect(inbox().getByText("No notifications yet")).toBeVisible();
    await expect(
      inbox().getByRole("button", { name: "Mark all as read" }),
    ).toBeDisabled();
    await capture(app, "inbox-empty");
    expect(await sounds()).toBe(0);

    await page.evaluate(
      async ({ agentId, projectId, chatId }) => {
        const result = await (
          window as unknown as { shell: Shell }
        ).shell.schedule({
          kind: "create",
          agentId,
          projectId,
          chatId,
          input: {
            when: { inMinutes: 0.05 },
            action: "notify",
            payload: "Send the weekly update",
            importance: "important",
          },
        } as never);
        if (!result.ok) throw new Error(result.error);
      },
      { agentId: miraId, projectId: release.id, chatId: release.notes },
    );
    await expect(
      inbox().getByRole("button", { name: /Send the weekly update/ }),
    ).toContainText("Unread", { timeout: 30_000 });
    await expect(bell()).toHaveAccessibleName("Notifications, 1 unread");
    // One playback = two oscillators (fundamental and overtone).
    await expect.poll(sounds).toBe(2);
    await capture(app, "bell-count-and-reminder");

    await postUpdate("9.1.0");
    await expect(bell()).toHaveAccessibleName("Notifications, 2 unread");
    await expect(
      inbox().getByRole("button", { name: /9\.1\.0/ }),
    ).toBeVisible();
    // The notice came inside the 10 second burst window: no second sound.
    expect(await sounds()).toBe(2);
    await capture(app, "inbox-reminder-and-system-notice");
  });

  test("Mark all as read clears the bell and the Unread filter", async () => {
    await inbox().getByRole("button", { name: "Mark all as read" }).click();
    const dialog = page.getByRole("dialog", {
      name: "Mark all notifications as read?",
    });
    await expect(dialog).toBeVisible();
    await capture(app, "mark-all-confirmation");
    await dialog.getByRole("button", { name: "Mark all as read" }).click();
    await expect(bell()).toHaveAccessibleName("Notifications");
    await expect(
      inbox().getByRole("button", { name: /Send the weekly update/ }),
    ).toBeVisible();
    await expect(
      inbox().getByRole("button", { name: /9\.1\.0/ }),
    ).toBeVisible();
    await expect(inbox().getByText("Unread", { exact: true })).toHaveCount(1); // the tab only
    await inbox().getByRole("tab", { name: "Unread" }).click();
    await expect(inbox().getByText("You’re all caught up")).toBeVisible();
    await capture(app, "mark-all-as-read-done");
  });

  test("mute silences a reminder; no native notification was ever created", async () => {
    await sidebar()
      .getByRole("button", { name: "Settings", exact: true })
      .click();
    await page
      .getByRole("navigation", { name: "Settings sections" })
      .getByRole("button", { name: "Sounds", exact: true })
      .click();
    const mute = page.getByRole("switch", {
      name: "Enable notification sound",
    });
    await expect(mute).toHaveAttribute("aria-checked", "true");
    await mute.click();
    await expect(mute).toHaveAttribute("aria-checked", "false");
    await capture(app, "sounds-notifications-off");
    const before = await sounds();
    await page.evaluate(
      async ({ agentId, projectId, chatId }) => {
        const result = await (
          window as unknown as { shell: Shell }
        ).shell.schedule({
          kind: "create",
          agentId,
          projectId,
          chatId,
          input: {
            when: { inMinutes: 0.05 },
            action: "notify",
            payload: "Muted reminder",
            importance: "important",
          },
        } as never);
        if (!result.ok) throw new Error(result.error);
      },
      { agentId: miraId, projectId: release.id, chatId: release.notes },
    );
    await expect(bell()).toHaveAccessibleName("Notifications, 1 unread", {
      timeout: 30_000,
    });
    expect(await sounds()).toBe(before);
    expect(await nativeCount()).toBe(0);
  });
  test("both sound pickers preview the saved selection while switched off", async () => {
    await sidebar()
      .getByRole("button", { name: "Settings", exact: true })
      .click();
    const sections = page.getByRole("navigation", {
      name: "Settings sections",
    });
    await sections.getByRole("button", { name: "Sounds" }).click();
    const section = page.getByRole("region", { name: "Sounds", exact: true });
    const notifications = section.getByRole("combobox", {
      name: "Notification sound",
      exact: true,
    });
    const messages = section.getByRole("combobox", {
      name: "New message sound",
      exact: true,
    });
    const notificationSwitch = section.getByRole("switch", {
      name: "Enable notification sound",
    });
    const messageSwitch = section.getByRole("switch", {
      name: "Enable new message sound",
    });

    await expect(notifications).toHaveText("Wood Tap");
    await expect(messages).toHaveText("Message Chime");
    await expect(notificationSwitch).toBeEnabled();
    if (!(await notificationSwitch.isChecked()))
      await notificationSwitch.click();
    await expect(notificationSwitch).toBeChecked();
    await notifications.click();
    await expect(page.getByRole("option")).toHaveCount(8);
    await page.getByRole("option", { name: "Sea Glass" }).click();
    await expect(notifications).toHaveText("Sea Glass");
    await notificationSwitch.click();
    await expect(notificationSwitch).toHaveAttribute("aria-checked", "false");
    let before = await sounds();
    await section
      .getByRole("button", { name: "Play notification sound" })
      .click();
    await expect.poll(sounds).toBe(before + 3);

    await messages.click();
    await expect(page.getByRole("option")).toHaveCount(8);
    await page.getByRole("option", { name: "Dawn Bell" }).click();
    await expect(messages).toHaveText("Dawn Bell");
    await messageSwitch.click();
    await expect(messageSwitch).toHaveAttribute("aria-checked", "false");
    before = await sounds();
    await section
      .getByRole("button", { name: "Play new message sound" })
      .click();
    await expect.poll(sounds).toBe(before + 4);

    await sections.getByRole("button", { name: "Accounts" }).click();
    await sections.getByRole("button", { name: "Sounds" }).click();
    await expect(notifications).toHaveText("Sea Glass");
    await expect(messages).toHaveText("Dawn Bell");
    await expect(notificationSwitch).toHaveAttribute("aria-checked", "false");
    await expect(messageSwitch).toHaveAttribute("aria-checked", "false");
    await capture(app, "sounds-settings");
  });

  test("a reminder visit preserves existing unread replies and clears new replies", async () => {
    await bell().click();
    await inbox().getByRole("tab", { name: "All" }).click();
    await inbox()
      .getByRole("button", { name: /Send the weekly update/ })
      .click();
    await expect(
      page.getByRole("article", {
        name: /Reminder at .*Send the weekly update/,
      }),
    ).toBeFocused();
    const folderButton = folder().getByRole("button", {
      name: /Release project/,
    });
    if ((await folderButton.getAttribute("aria-expanded")) === "false")
      await folderButton.click();
    const notesRow = folder().getByRole("button", { name: /^Release notes/ });
    await expect(notesRow.locator("[data-unread]")).toHaveAttribute(
      "data-unread",
      "1",
    );

    const prompt = "Check the release notes again";
    const conversation = page.getByRole("region", {
      name: "Conversation with Mira",
    });
    const replies = conversation.getByRole("article", {
      name: "Reply from Mira",
    });
    const before = await replies.count();
    // Type in the open chat itself, as a user would, so the reply arrives live.
    await conversation
      .getByRole("textbox", { name: "Message Mira" })
      .fill(prompt);
    await page.keyboard.press("Enter");
    await expect(
      conversation
        .getByRole("article", { name: "Message from you" })
        .filter({ hasText: prompt }),
    ).toBeVisible();
    await expect(replies).toHaveCount(before + 1);
    await expect
      .poll(async () => {
        const chats = await page.evaluate(async (agentId) => {
          const result = await (
            window as unknown as { shell: Shell }
          ).shell.work({
            kind: "chats",
            agentId,
          });
          if (!result.ok) throw new Error(result.error);
          return result.value;
        }, miraId);
        return chats.find(({ id }) => id === release.notes)?.unread;
      })
      .toBe(1);
    await expect(notesRow.locator("[data-unread]")).toHaveAttribute(
      "data-unread",
      "1",
    );
    await notesRow.click();
    await expect(notesRow.locator("[data-unread]")).toHaveCount(0);
  });
  test("opening an older notification keeps loaded pages and restores focus", async () => {
    await app.evaluate(async () => {
      const post = (
        globalThis as typeof globalThis & {
          postFixtureNotice?: (notice: NoticeInput) => Promise<void>;
        }
      ).postFixtureNotice;
      if (!post) throw new Error("Notification fixture unavailable");
      for (let i = 0; i < 120; i++)
        await post({ kind: "update", version: `70.0.${i}` });
    });
    await bell().click();
    await inbox().getByRole("tab", { name: "All" }).click();
    await expect(
      inbox().getByRole("button", { name: /70\.0\.119/ }),
    ).toBeVisible();
    const older = inbox().getByRole("button", {
      name: "Load older notifications",
    });
    await older.click();
    await expect(inbox().getByRole("listitem")).toHaveCount(100);
    await older.click();
    const target = inbox().getByRole("button", {
      name: /70\.0\.0 is available/,
    });
    await expect(target).toContainText("Unread");
    await target.click();
    await page.getByRole("button", { name: "Back to Notifications" }).click();
    await expect(target).toBeFocused();
    await expect(target).toBeVisible();
    await expect(target.getByText("Unread")).toHaveCount(0);
    await expect(
      inbox().getByRole("button", { name: /70\.0\.119/ }),
    ).toBeVisible();
  });
});
