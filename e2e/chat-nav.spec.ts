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

const coverage = {
  tag: ["@main", "@renderer", "@runtimes", "@storage", "@tasks"],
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

/** Mira on a fixture Codex account, and a fixture Claude account for chat
 *  titles (its title model is the fixture CLI, run by the agent host). */
async function activate(page: Page) {
  return page.evaluate(async () => {
    const shell = (window as unknown as { shell: Shell }).shell;
    async function connect(runtime: "codex" | "claude", label: string) {
      // Retried while a previous account operation is still finishing.
      for (let i = 0; i < 100; i++) {
        const result = await shell.runtimeAction({
          type: "add",
          runtime,
          label,
        });
        if (!result.error) break;
        await new Promise((done) => setTimeout(done, 100));
      }
      for (let i = 0; i < 100; i++) {
        const state = await shell.runtimes();
        const account = state.accounts.find(
          (entry) => entry.runtime === runtime && entry.status === "connected",
        );
        if (account && !state.login) return account.id;
        await new Promise((done) => setTimeout(done, 100));
      }
      throw new Error(`Fixture ${runtime} account did not connect`);
    }
    const accountId = await connect("codex", "Work");
    await connect("claude", "Personal");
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
}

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
  await writeFile(join(output, `chat-nav-${name}.png`), Buffer.from(png));
}

async function resize(app: ElectronApplication, width: number, height = 860) {
  await app.evaluate(
    ({ BrowserWindow }, [width, height]) => {
      BrowserWindow.getAllWindows()[0]!.setContentSize(width!, height!);
    },
    [width, height],
  );
}

test.describe("chat and project navigation", coverage, () => {
  test.describe.configure({ mode: "serial" });
  let directory: string;
  let app: ElectronApplication;
  let page: Page;
  let agentId: string;

  const sidebar = () =>
    page.getByRole("complementary", { name: "AgentOS sidebar" });
  const projects = () =>
    sidebar().getByRole("region", { name: "Mira’s projects" });
  const chat = () =>
    page.getByRole("region", { name: "Conversation with Mira" });
  const tab = (name: string) => page.getByRole("tab", { name, exact: true });
  const chatSwitch = () =>
    chat().getByRole("button", { name: /^Chat: .*\. Switch chat$/ });
  const projectSwitch = () =>
    chat().getByRole("button", { name: /^Project: .*\. Switch project$/ });
  const sidebarChat = (name: string | RegExp) =>
    projects().getByRole("button", { name });
  /** An untitled chat in General's list (not the sidebar's New chat). */
  const emptyChat = () =>
    projects()
      .locator('[data-project="General"]')
      .getByRole("button", { name: "New chat", exact: true });
  const agentButton = () =>
    sidebar().getByRole("button", { name: "Open Mira" });
  const chats = () =>
    page.evaluate(async (agentId) => {
      const result = await (window as unknown as { shell: Shell }).shell.work({
        kind: "chats",
        agentId,
      });
      if (!result.ok) throw new Error(result.error);
      return result.value;
    }, agentId);
  async function type(text: string) {
    await chat().getByRole("textbox", { name: "Message Mira" }).fill(text);
    await chat().getByRole("button", { name: "Send message" }).click();
  }
  async function send(text: string) {
    await type(text);
    await expect(
      chat().getByRole("article", { name: "Reply from Mira" }).last(),
    ).toContainText("Hello world", { timeout: 30_000 });
  }
  /** The e2e window is hidden and cannot take focus, so the spec decides
   *  whether the app counts as focused and visible (the user's view). */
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
  async function open() {
    app = await launch(directory);
    page = await app.firstWindow();
    await setWindowActive(true);
    await page.emulateMedia({ reducedMotion: "reduce" });
    await resize(app, 1400);
    await agentButton().click();
    await expect(chat()).toBeVisible();
  }

  test.beforeAll(async () => {
    test.setTimeout(120_000);
    directory = await mkdtemp(join(tmpdir(), "agentos-chat-nav-"));
    app = await launch(directory);
    page = await app.firstWindow();
    await expect(
      page.getByRole("heading", { name: "Connect a runtime first" }),
    ).toBeVisible();
    agentId = await activate(page);
    await app.close();
    await open();
  });

  test.afterAll(async () => {
    await app?.close().catch(() => undefined);
    await rm(directory, { recursive: true, force: true });
  });

  test("the chat stays on the right beside every agent tab", async () => {
    await expect(page.getByRole("tablist", { name: "Mira page" })).toHaveText(
      /^Projects\s*Tasks\s*Schedule\s*Memory\s*Overview$/,
    );
    for (const name of [
      "Projects",
      "Tasks",
      "Schedule",
      "Memory",
      "Overview",
    ]) {
      await tab(name).click();
      await expect(tab(name)).toHaveAttribute("aria-selected", "true");
      await expect(chat()).toBeVisible();
      const tabs = (await page
        .getByRole("tablist", { name: "Mira page" })
        .boundingBox())!;
      const panel = (await chat().boundingBox())!;
      // Full height, right of the page's own navigation.
      expect(panel.x).toBeGreaterThanOrEqual(tabs.x + tabs.width);
      expect(panel.y).toBe(0);
      if (name === "Tasks") {
        await expect(page.getByRole("region", { name: /^Idea/ })).toBeVisible();
        await capture(app, "01-tasks-with-chat");
      }
    }
  });

  test("the first message titles the chat; the user can rename it", async () => {
    await tab("Projects").click();
    await send("Plan the spring garden layout");
    // The stub model's noisy reply is cleaned to at most four words.
    await expect(sidebarChat("Plan the spring notes")).toBeVisible();
    await expect(chatSwitch()).toHaveAccessibleName(
      "Chat: Plan the spring notes. Switch chat",
    );
    await capture(app, "02-auto-title");
    await chatSwitch().click();
    await page.getByRole("menuitem", { name: "Rename chat…" }).click();
    const dialog = page.getByRole("dialog", { name: "Rename chat" });
    await dialog.getByLabel("Chat title").fill("Garden ideas");
    await dialog.getByRole("button", { name: "Rename" }).click();
    await expect(dialog).toHaveCount(0);
    await expect(sidebarChat("Garden ideas")).toBeVisible();
    await expect(chatSwitch()).toHaveAccessibleName(
      "Chat: Garden ideas. Switch chat",
    );
    // A second message never retitles the chat.
    await send("Add a herb corner");
    await expect(sidebarChat("Garden ideas")).toBeVisible();
  });

  test("a message with private text is titled without the model", async () => {
    await chat().getByRole("button", { name: "New chat in General" }).click();
    await expect(chatSwitch()).toHaveAccessibleName(
      "Chat: New chat. Switch chat",
    );
    await send("Rotate <private>hunter2</private> keys");
    await expect(sidebarChat("Rotate [private] keys")).toBeVisible();
    expect((await chats()).map(({ title }) => title).join("\n")).not.toContain(
      "hunter2",
    );
  });

  test("a new chat left without a message is removed", async () => {
    const before = (await chats()).length;
    await chat().getByRole("button", { name: "New chat in General" }).click();
    await expect(emptyChat()).toBeVisible();
    await expect.poll(async () => (await chats()).length).toBe(before + 1);
    await capture(app, "03-empty-new-chat");
    await sidebarChat("Garden ideas").click();
    await expect(emptyChat()).toHaveCount(0);
    await expect.poll(async () => (await chats()).length).toBe(before);
    // Leaving the agent removes it too; chats with messages stay.
    await chat().getByRole("button", { name: "New chat in General" }).click();
    await expect(emptyChat()).toBeVisible();
    await sidebar().getByRole("button", { name: "Settings" }).click();
    await expect.poll(async () => (await chats()).length).toBe(before);
    await agentButton().click();
    await expect(sidebarChat("Garden ideas")).toBeVisible();
    await expect(sidebarChat("Rotate [private] keys")).toBeVisible();
    await capture(app, "04-empty-chat-removed");
  });

  test("the Projects tab and the chat bar switch projects and chats", async () => {
    await tab("Projects").click();
    const overview = page.getByRole("list", {
      name: "Mira’s active projects",
    });
    await expect(overview).toBeVisible();
    await page
      .getByRole("tabpanel")
      .getByRole("button", { name: "New project" })
      .click();
    const dialog = page.getByRole("dialog", { name: "New project" });
    await dialog.getByLabel("Project name").fill("Kitchen");
    await dialog.getByRole("button", { name: "Create project" }).click();
    await expect(projectSwitch()).toHaveAccessibleName(
      "Project: Kitchen. Switch project",
    );
    await send("Compare oven models");
    await expect(
      page.locator('[data-overview-project="Kitchen"]'),
    ).toContainText("Compare oven models notes");
    await capture(app, "05-projects-tab");

    // With the sidebar collapsed, the chat bar still switches.
    await sidebar().getByRole("button", { name: "Collapse sidebar" }).click();
    await projectSwitch().click();
    const menu = page.getByRole("menu");
    await expect(menu.getByRole("menuitem")).toHaveText(["General", "Kitchen"]);
    await capture(app, "06-project-switcher");
    await menu.getByRole("menuitem", { name: "General" }).click();
    await expect(projectSwitch()).toHaveAccessibleName(
      "Project: General. Switch project",
    );
    // The project's newest chat opens.
    await expect(chatSwitch()).toHaveAccessibleName(
      "Chat: Rotate [private] keys. Switch chat",
    );
    await chatSwitch().click();
    await expect(
      page.getByRole("menu").getByRole("menuitem", { name: "Garden ideas" }),
    ).toBeVisible();
    await capture(app, "07-chat-switcher");
    await page
      .getByRole("menu")
      .getByRole("menuitem", { name: "Garden ideas" })
      .click();
    await expect(chatSwitch()).toHaveAccessibleName(
      "Chat: Garden ideas. Switch chat",
    );
    await sidebar().getByRole("button", { name: "Expand sidebar" }).click();
  });

  test("a running reply counts seconds in its trace", async () => {
    await type("slow 3");
    const reply = chat()
      .getByRole("article", { name: "Reply from Mira" })
      .last();
    const elapsed = reply.locator("[data-elapsed]");
    await expect(elapsed).toContainText("Running · ");
    await expect
      .poll(async () => Number(await elapsed.getAttribute("data-elapsed")), {
        timeout: 10_000,
      })
      .toBeGreaterThanOrEqual(1);
    await capture(app, "08-trace-running");
    await expect
      .poll(async () => Number(await elapsed.getAttribute("data-elapsed")))
      .toBeGreaterThanOrEqual(2);
    await expect(reply).toContainText("Hello world", { timeout: 30_000 });
    await expect(elapsed).toHaveCount(0);
    await expect(reply.getByRole("button", { name: /^Trace/ })).toContainText(
      / s$/,
    );
  });

  test("a reply in another chat shows unread cues until viewed, across a restart", async () => {
    await sidebarChat("Garden ideas").click();
    await type("slow 3");
    // Look at another chat while the reply runs.
    await sidebarChat(/^Rotate \[private\] keys/).click();
    const unread = sidebarChat(/^Garden ideas/).locator("[data-unread]");
    await expect(unread).toHaveText(/^1/, { timeout: 30_000 });
    await expect(agentButton()).toHaveAttribute("data-unread", "true");
    await expect(agentButton().locator("[data-unread-dot]")).toBeVisible();
    await capture(app, "09-unread-chat");
    // A collapsed project folder sums its chats' unread replies.
    await projects()
      .getByRole("button", { name: /^General project/ })
      .click();
    await expect(
      projects().locator('[data-project="General"] [data-unread]'),
    ).toHaveText("1");
    await capture(app, "10-unread-folder");
    await projects()
      .getByRole("button", { name: /^General project/ })
      .click();
    await sidebar().getByRole("button", { name: "Settings" }).click();
    await expect(agentButton()).toHaveAttribute("data-unread", "true");
    await capture(app, "11-unread-agent-dot");
    // Another chat becomes the newest, so the restart does not open this one.
    await agentButton().click();
    await expect(chatSwitch()).toHaveAccessibleName(
      "Chat: Rotate [private] keys. Switch chat",
    );
    await send("Thanks");

    // Unread survives a restart, and clears once the chat is viewed.
    await app.close();
    await open();
    await expect(agentButton()).toHaveAttribute("data-unread", "true");
    await expect(
      sidebarChat(/^Garden ideas/).locator("[data-unread]"),
    ).toHaveText(/^1/);
    await sidebarChat(/^Garden ideas/).click();
    await expect(
      sidebarChat(/^Garden ideas/).locator("[data-unread]"),
    ).toHaveCount(0);
    await expect(agentButton()).not.toHaveAttribute("data-unread", "true");
    await capture(app, "12-unread-cleared");
  });

  test("a reply in the open chat stays unread while the app is in the background", async () => {
    await expect(chatSwitch()).toHaveAccessibleName(/^Chat: Garden ideas/);
    await type("slow 2");
    // The user switches to another app while the reply runs.
    await setWindowActive(false);
    const unread = sidebarChat(/^Garden ideas/).locator("[data-unread]");
    await expect(unread).toHaveText(/^1/, { timeout: 30_000 });
    await expect(agentButton()).toHaveAttribute("data-unread", "true");
    await capture(app, "13-unread-in-background");
    // Coming back to the app marks the open chat's reply read.
    await setWindowActive(true);
    await expect(unread).toHaveCount(0);
    await expect(agentButton()).not.toHaveAttribute("data-unread", "true");
    await capture(app, "14-read-on-return");
  });
});
