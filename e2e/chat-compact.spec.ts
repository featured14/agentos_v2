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
  tag: ["@main", "@renderer", "@runtimes", "@storage", "@agent"],
};

function launch(directory: string, extra: Record<string, string> = {}) {
  return electron.launch({
    args: [resolve(".test-build/e2e.js"), "--agentos-e2e"],
    env: {
      ...process.env,
      AGENTOS_E2E_USER_DATA: directory,
      AGENTOS_E2E_FAKE_CHAT: "1",
      ...extra,
    },
  });
}

/** Mira on a fixture Codex account: real turns through the fixture CLI,
 *  which logs its context use as Codex does. */
async function activate(page: Page, runtime: "codex" | "claude" = "codex") {
  return page.evaluate(async (runtime) => {
    const shell = (window as unknown as { shell: Shell }).shell;
    for (let i = 0; i < 100; i++) {
      const result = await shell.runtimeAction({
        type: "add",
        runtime,
        label: "Work",
      });
      if (!result.error) break;
      await new Promise((done) => setTimeout(done, 100));
    }
    let accountId: string | undefined;
    for (let i = 0; i < 100 && !accountId; i++) {
      const state = await shell.runtimes();
      accountId = state.accounts.find(
        (entry) => entry.status === "connected" && !state.login,
      )?.id;
      if (!accountId) await new Promise((done) => setTimeout(done, 100));
    }
    if (!accountId) throw new Error("Fixture account did not connect");
    const result = await shell.activate({
      preset: "personal",
      color: "Teal",
      persona: "",
      runtime,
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
  }, runtime);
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
  await writeFile(join(output, `chat-compact-${name}.png`), Buffer.from(png));
}

test.describe("compacting a chat in place", coverage, () => {
  test.describe.configure({ mode: "serial" });
  let directory: string;
  let app: ElectronApplication;
  let page: Page;
  let agentId: string;

  const chat = () =>
    page.getByRole("region", { name: "Conversation with Mira" });
  const chatSwitch = () =>
    chat().getByRole("button", { name: /^Chat: .*\. Switch chat$/ });
  const compactItem = () =>
    page.getByRole("menuitem", { name: "Compact conversation" });
  const dividers = () =>
    chat().getByRole("separator", { name: /^Conversation compacted at / });
  const meter = () => chat().getByRole("meter", { name: "Context used" });
  const replies = () =>
    chat().getByRole("article", { name: "Reply from Mira" });
  const chats = () =>
    page.evaluate(async (agentId) => {
      const result = await (window as unknown as { shell: Shell }).shell.work({
        kind: "chats",
        agentId,
      });
      if (!result.ok) throw new Error(result.error);
      return result.value.map(({ id, title }) => ({ id, title }));
    }, agentId);
  async function send(text: string, reply = "Hello world") {
    await chat().getByRole("textbox", { name: "Message Mira" }).fill(text);
    await chat().getByRole("button", { name: "Send message" }).click();
    await expect(replies().last()).toContainText(reply, { timeout: 30_000 });
  }
  async function open() {
    app = await launch(directory);
    page = await app.firstWindow();
    await page.emulateMedia({ reducedMotion: "reduce" });
    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0]!.setContentSize(1400, 860);
    });
    await page
      .getByRole("complementary", { name: "AgentOS sidebar" })
      .getByRole("button", { name: "Open Mira" })
      .click();
    await expect(chat()).toBeVisible();
  }

  test.beforeAll(async () => {
    test.setTimeout(120_000);
    directory = await mkdtemp(join(tmpdir(), "agentos-chat-compact-"));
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

  test("a reply shows how full the context is in the chat bar", async () => {
    // Nothing to compact or measure before the first reply.
    await expect(meter()).toHaveCount(0);
    await chatSwitch().click();
    await expect(compactItem()).toHaveAttribute("aria-disabled", "true");
    await page.keyboard.press("Escape");
    await send("Plan the spring garden layout");
    await expect(meter()).toHaveAttribute("aria-valuenow", "5");
    await expect(meter()).toHaveText("5%");
    await capture(app, "01-context-meter");
  });

  test("Compact in the chat menu compacts the same chat and keeps its messages", async () => {
    const before = await chats();
    await chatSwitch().click();
    await compactItem().click();
    await expect(dividers()).toHaveCount(1, { timeout: 30_000 });
    await expect(dividers().first()).toContainText("Conversation compacted");
    // The same chat, every message still there, a fresh context.
    expect(await chats()).toEqual(before);
    await expect(
      chat().getByRole("article", { name: "Message from you" }),
    ).toContainText("Plan the spring garden layout");
    await expect(meter()).toHaveCount(0);
    await capture(app, "02-compacted-divider");
    // The next turn continues from the agent's note in a fresh session.
    await send("continued?", "Continued from the note.");
    await expect(meter()).toHaveText("5%");
    await expect(dividers()).toHaveCount(1);
  });

  test("a reply that fills the context compacts the chat by itself", async () => {
    await send("fill");
    await expect(dividers()).toHaveCount(2, { timeout: 30_000 });
    await expect(meter()).toHaveCount(0);
    // The agent takes messages again once it is done.
    await send("hello again");
    await capture(app, "03-auto-compacted");
  });

  test("the dividers and every message survive a restart", async () => {
    await app.close();
    await open();
    await expect(dividers()).toHaveCount(2);
    await expect(
      chat().getByRole("article", { name: "Message from you" }),
    ).toHaveCount(4);
    await expect(meter()).toHaveText("5%");
  });
});

for (const runtime of ["claude", "codex"] as const) {
  test.describe(`compaction that cannot finish (${runtime})`, coverage, () => {
    test.describe.configure({ mode: "serial" });
    let directory: string;
    let app: ElectronApplication;
    let page: Page;
    const chat = () =>
      page.getByRole("region", { name: "Conversation with Mira" });
    const replies = () =>
      chat().getByRole("article", { name: "Reply from Mira" });
    async function send(text: string, reply: string) {
      await chat().getByRole("textbox", { name: "Message Mira" }).fill(text);
      await chat().getByRole("button", { name: "Send message" }).click();
      await expect(replies().last()).toContainText(reply, { timeout: 30_000 });
    }
    async function open(extra: Record<string, string>) {
      app = await launch(directory, extra);
      page = await app.firstWindow();
      await page.emulateMedia({ reducedMotion: "reduce" });
      await app.evaluate(({ BrowserWindow }) => {
        BrowserWindow.getAllWindows()[0]!.setContentSize(1400, 860);
      });
      await page
        .getByRole("complementary", { name: "AgentOS sidebar" })
        .getByRole("button", { name: "Open Mira" })
        .click();
      await expect(chat()).toBeVisible();
    }

    test.beforeAll(async () => {
      test.setTimeout(120_000);
      directory = await mkdtemp(join(tmpdir(), "agentos-chat-compact-fail-"));
      app = await launch(directory);
      page = await app.firstWindow();
      await expect(
        page.getByRole("heading", { name: "Connect a runtime first" }),
      ).toBeVisible();
      await activate(page, runtime);
      await app.close();
      // The agent's summary turn reaches for a tool, so it cannot finish.
      await open({ AGENTOS_FIXTURE_COMPACT_TOOL: "1" });
    });

    test.afterAll(async () => {
      await app?.close().catch(() => undefined);
      await rm(directory, { recursive: true, force: true });
    });

    test("a failed compaction shows the error and the chat keeps its session", async () => {
      await send("Plan the spring garden layout", "Hello world");
      await chat()
        .getByRole("button", { name: /^Chat: .*\. Switch chat$/ })
        .click();
      await page
        .getByRole("menuitem", { name: "Compact conversation" })
        .click();
      const error = chat().getByRole("alert").filter({
        hasText: "Not compacted",
      });
      await expect(error).toBeVisible({ timeout: 30_000 });
      await capture(app, `${runtime}-04-compact-error`);
      // No divider, nothing lost, and the old session still takes messages.
      await expect(
        chat().getByRole("separator", { name: /^Conversation compacted at / }),
      ).toHaveCount(0);
      await expect(
        chat().getByRole("article", { name: "Message from you" }),
      ).toContainText("Plan the spring garden layout");
      await send("still here?", "Hello world");
      await expect(
        chat().getByRole("article", { name: "Message from you" }),
      ).toHaveCount(2);
      await error.getByRole("button", { name: "Dismiss" }).click();
      await expect(error).toHaveCount(0);
    });
  });
}

test.describe("compacting a Claude chat in place", coverage, () => {
  let directory: string;
  let app: ElectronApplication;

  test.afterAll(async () => {
    await app?.close().catch(() => undefined);
    await rm(directory, { recursive: true, force: true });
  });

  test("Compact keeps the Claude chat, adds a divider and continues from the note", async () => {
    test.setTimeout(120_000);
    directory = await mkdtemp(join(tmpdir(), "agentos-chat-compact-claude-"));
    app = await launch(directory);
    let page = await app.firstWindow();
    await expect(
      page.getByRole("heading", { name: "Connect a runtime first" }),
    ).toBeVisible();
    await activate(page, "claude");
    await app.close();
    app = await launch(directory);
    page = await app.firstWindow();
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page
      .getByRole("complementary", { name: "AgentOS sidebar" })
      .getByRole("button", { name: "Open Mira" })
      .click();
    const chat = page.getByRole("region", { name: "Conversation with Mira" });
    const replies = chat.getByRole("article", { name: "Reply from Mira" });
    const send = async (text: string, reply: string) => {
      await chat.getByRole("textbox", { name: "Message Mira" }).fill(text);
      await chat.getByRole("button", { name: "Send message" }).click();
      await expect(replies.last()).toContainText(reply, { timeout: 30_000 });
    };
    await send("Plan the spring garden layout", "Hello world");
    await expect(chat.getByRole("meter", { name: "Context used" })).toHaveText(
      "5%",
    );
    await chat
      .getByRole("button", { name: /^Chat: .*\. Switch chat$/ })
      .click();
    await page.getByRole("menuitem", { name: "Compact conversation" }).click();
    const divider = chat.getByRole("separator", {
      name: /^Conversation compacted at /,
    });
    await expect(divider).toHaveCount(1, { timeout: 30_000 });
    await capture(app, "claude-02-compacted-divider");
    await expect(
      chat.getByRole("article", { name: "Message from you" }),
    ).toContainText("Plan the spring garden layout");
    await send("continued?", "Continued from the note.");
    await expect(divider).toHaveCount(1);
  });
});

test.describe("compacting right after a reply", coverage, () => {
  let directory: string;
  let app: ElectronApplication;

  test.afterAll(async () => {
    await app?.close().catch(() => undefined);
    await rm(directory, { recursive: true, force: true });
  });

  test("Compact clicked as soon as the reply shows still compacts the chat", async () => {
    test.setTimeout(120_000);
    directory = await mkdtemp(join(tmpdir(), "agentos-chat-compact-fast-"));
    app = await launch(directory);
    let page = await app.firstWindow();
    await expect(
      page.getByRole("heading", { name: "Connect a runtime first" }),
    ).toBeVisible();
    await activate(page);
    await app.close();
    app = await launch(directory);
    page = await app.firstWindow();
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page
      .getByRole("complementary", { name: "AgentOS sidebar" })
      .getByRole("button", { name: "Open Mira" })
      .click();
    const chat = page.getByRole("region", { name: "Conversation with Mira" });
    const divider = chat.getByRole("separator", {
      name: /^Conversation compacted at /,
    });
    const alerts = chat.getByRole("alert").filter({ hasText: "Not compacted" });
    for (let round = 1; round <= 3; round++) {
      await chat
        .getByRole("textbox", { name: "Message Mira" })
        .fill(`Plan the garden, round ${round}`);
      await chat.getByRole("button", { name: "Send message" }).click();
      // No waiting for the turn to settle: open the menu and click at once.
      await expect(
        chat.getByRole("article", { name: "Reply from Mira" }).last(),
      ).toContainText("Hello world", { timeout: 30_000 });
      await chat
        .getByRole("button", { name: /^Chat: .*\. Switch chat$/ })
        .click();
      await page
        .getByRole("menuitem", { name: "Compact conversation" })
        .click();
      await expect(divider).toHaveCount(round, { timeout: 30_000 });
      await expect(alerts).toHaveCount(0);
    }
  });
});
