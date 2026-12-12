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
import type { MemoryLibrary } from "../src/shared/memory";
import type { Shell } from "../src/shared/shell";

const coverage = {
  tag: ["@main", "@renderer", "@memory", "@runtimes", "@tools"],
};

function launch(directory: string) {
  return electron.launch({
    args: [resolve(".test-build/e2e.js"), "--agentos-e2e"],
    env: {
      ...process.env,
      AGENTOS_E2E_USER_DATA: directory,
      // Real turns through the fixture CLI, so the agent's memory tools run.
      AGENTOS_E2E_FAKE_CHAT: "1",
    },
  });
}

/** Mira, a main agent on a connected fixture account. */
async function activate(page: Page) {
  return page.evaluate(async () => {
    const shell = (window as unknown as { shell: Shell }).shell;
    await shell.runtimeAction({ type: "add", runtime: "codex", label: "Work" });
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
  await writeFile(join(output, `memory-share-${name}.png`), Buffer.from(png));
}

async function resize(app: ElectronApplication, width: number, height = 900) {
  await app.evaluate(
    ({ BrowserWindow }, [width, height]) => {
      BrowserWindow.getAllWindows()[0]!.setContentSize(width!, height!);
    },
    [width, height],
  );
}

test.describe("sharing a memory needs the user's approval", coverage, () => {
  test.describe.configure({ mode: "serial" });
  let directory: string;
  let app: ElectronApplication;
  let page: Page;
  let agentId: string;

  const sidebar = () =>
    page.getByRole("complementary", { name: "AgentOS sidebar" });
  const chat = () =>
    page.getByRole("region", { name: "Conversation with Mira" });
  const card = (title: string) =>
    page.getByRole("group", { name: `Share request: ${title}` });
  /** Mira's memories as the Memory page reads them. */
  const library = () =>
    page.evaluate(
      async (agentId) =>
        (await (window as unknown as { shell: Shell }).shell.memoryView({
          kind: "library",
          agentId,
        })) as MemoryLibrary,
      agentId,
    );
  async function send(tool: string, args: object) {
    const replies = chat().getByRole("article", { name: "Reply from Mira" });
    const before = await replies.count();
    await chat()
      .getByRole("textbox", { name: "Message Mira" })
      .fill(`task-tool ${tool} ${JSON.stringify(args)}`);
    await chat().getByRole("button", { name: "Send message" }).click();
    // Wait for this turn's own reply, not the previous one.
    await expect(replies).toHaveCount(before + 1);
    await expect(replies.last()).toContainText("Hello world", {
      timeout: 30_000,
    });
    await expect(
      chat().getByRole("button", { name: "Stop reply" }),
    ).toHaveCount(0, { timeout: 30_000 });
    await expect(chat().getByRole("alert")).toHaveCount(0);
  }
  // The chat stays in the agent page's right-hand column beside every tab.
  async function openChat() {
    await sidebar().getByRole("button", { name: "Open Mira" }).click();
  }

  test.beforeAll(async () => {
    test.setTimeout(120_000);
    directory = await mkdtemp(join(tmpdir(), "agentos-memory-share-"));
    app = await launch(directory);
    page = await app.firstWindow();
    await expect(
      page.getByRole("heading", { name: "Connect a runtime first" }),
    ).toBeVisible();
    agentId = await activate(page);
    await app.close();
    app = await launch(directory);
    page = await app.firstWindow();
    await page.emulateMedia({ reducedMotion: "reduce" });
    await resize(app, 1400);
    await openChat();
  });

  test.afterAll(async () => {
    await app?.close().catch(() => undefined);
    await rm(directory, { recursive: true, force: true });
  });

  test("an agent's shared save waits in its chat; Approve publishes it", async () => {
    await send("memory_save", {
      title: "Board numbering",
      content: "Each agent's board numbers its tasks from one.",
      kind: "convention",
      scope: "everyone",
      global: true,
    });
    const pending = card("Board numbering");
    await expect(pending).toBeVisible();
    await expect(pending).toContainText("Mira");
    await expect(pending).toContainText("Waiting for approval");
    await expect(pending).toContainText(
      "Each agent's board numbers its tasks from one.",
    );
    // Exactly two actions.
    await expect(pending.getByRole("button")).toHaveText(["Approve", "Reject"]);
    expect(
      (await library()).memories.find((m) => m.title === "Board numbering"),
    ).toMatchObject({ status: "pending", scope: "everyone" });
    const mira = sidebar().getByRole("button", {
      name: /Open Mira.*Needs your attention/,
    });
    await expect(mira.locator("[data-attention-dot]")).toBeVisible();
    const currentChat = sidebar()
      .getByRole("button", { name: /Needs your attention/ })
      .and(sidebar().locator("[aria-current=page]"));
    await expect(currentChat.locator("[data-attention]")).toBeVisible();
    await expect(currentChat.locator("[data-unread]")).toHaveCount(0);
    await currentChat.click();
    await expect(pending.locator("..")).toBeFocused();
    await sidebar().getByRole("button", { name: "Collapse sidebar" }).click();
    await expect(mira.locator("[data-attention-dot]")).toBeVisible();
    await capture(app, "notifications-attention-in-rail");
    await mira.click();
    // Opening the agent from the rail leaves the rail as it is.
    await expect(
      sidebar().getByRole("button", { name: "Expand sidebar" }),
    ).toBeVisible();
    await sidebar().getByRole("button", { name: "Expand sidebar" }).click();
    await expect(currentChat).toBeVisible();
    await pending.scrollIntoViewIfNeeded();
    await capture(app, "01-pending");
    await pending.getByRole("button", { name: "Approve" }).click();
    await expect(pending).toHaveAttribute("data-review-state", "approved");
    await expect(sidebar().locator("[data-attention-dot]")).toHaveCount(0);
    await expect(pending.getByRole("button")).toHaveCount(0);
    await expect(pending).toContainText("every agent can now recall it");
    expect(
      (await library()).memories.find((m) => m.title === "Board numbering"),
    ).toMatchObject({ status: "active" });
    await capture(app, "02-approved");
  });

  test("Reject discards a moved memory's shared copy and keeps the private original", async () => {
    await send("memory_save", {
      title: "Release days",
      content: "Releases go out on Tuesdays.",
      kind: "fact",
      global: true,
    });
    const original = (await library()).memories.find(
      (m) => m.title === "Release days",
    )!;
    expect(original).toMatchObject({ scope: "private", status: "active" });
    await send("memory_move", {
      id: original.id,
      to: "everyone",
      reason: "Every agent should know the release day",
    });
    const pending = card("Release days");
    await expect(pending).toContainText(
      "wants to move a private memory to shared",
    );
    await pending.getByRole("button", { name: "Reject" }).click();
    await expect(pending).toHaveAttribute("data-review-state", "rejected");
    await expect(pending).toContainText("the private original stays");
    const after = (await library()).memories.filter(
      (m) => m.title === "Release days",
    );
    expect(after).toEqual([
      expect.objectContaining({
        id: original.id,
        scope: "private",
        status: "active",
      }),
    ]);
    await pending.scrollIntoViewIfNeeded();
    await capture(app, "03-rejected");
  });

  test("a waiting card survives a restart and the Memory inbox decides it too", async () => {
    await send("memory_save", {
      title: "Quiet hours",
      content: "Bogdan prefers no notifications after 22:00.",
      kind: "preference",
      scope: "everyone",
      global: true,
    });
    await expect(card("Quiet hours")).toContainText("Waiting for approval");
    await app.close();
    app = await launch(directory);
    page = await app.firstWindow();
    await page.emulateMedia({ reducedMotion: "reduce" });
    await resize(app, 1400);
    await openChat();
    // Decided cards keep their outcome; the open one is still open.
    await expect(card("Board numbering")).toHaveAttribute(
      "data-review-state",
      "approved",
    );
    await expect(card("Release days")).toHaveAttribute(
      "data-review-state",
      "rejected",
    );
    await expect(card("Quiet hours")).toHaveAttribute(
      "data-review-state",
      "pending",
    );

    await sidebar()
      .getByRole("button", { name: "Memory", exact: true })
      .click();
    await page.getByRole("tab", { name: "Inbox (1)" }).click();
    const inbox = page.getByRole("region", {
      name: "Waiting for your approval",
    });
    const waiting = inbox.getByRole("group", {
      name: "Share request: Quiet hours",
    });
    await expect(waiting.getByRole("button")).toHaveText(["Approve", "Reject"]);
    await capture(app, "04-inbox");
    await waiting.getByRole("button", { name: "Approve" }).click();
    await expect(inbox).toHaveCount(0);
    await expect(
      page.getByRole("tab", { name: "Inbox", exact: true }),
    ).toBeVisible();

    await openChat();
    await expect(card("Quiet hours")).toHaveAttribute(
      "data-review-state",
      "approved",
    );
  });

  test("a pending share's detail view on the Memory page has Approve and Reject", async () => {
    await send("memory_save", {
      title: "Standup time",
      content: "The team standup starts at 10:00.",
      kind: "fact",
      scope: "everyone",
      global: true,
    });
    await sidebar()
      .getByRole("button", { name: "Memory", exact: true })
      .click();
    await page.getByRole("tab", { name: "Memories" }).click();
    await page.getByRole("combobox", { name: "Status" }).click();
    await page
      .getByRole("option", { name: "Waiting for approval", exact: true })
      .click();
    await page
      .getByRole("list", { name: "Memories across agents" })
      .getByRole("button", { name: /Standup time/ })
      .click();
    const detail = page.getByRole("article", { name: "Memory detail" });
    await expect(detail).toContainText("Mira asked to share this");
    await expect(
      detail.getByRole("button", { name: /^(Approve|Reject)$/ }),
    ).toHaveText(["Approve", "Reject"]);
    await capture(app, "05-detail-pending");
    await detail.getByRole("button", { name: "Approve" }).click();
    await expect
      .poll(async () => {
        const found = (await library()).memories.find(
          (memory) => memory.title === "Standup time",
        );
        return found?.status;
      })
      .toBe("active");
    await expect(
      page.getByRole("tab", { name: "Inbox", exact: true }),
    ).toBeVisible();
  });
  test("a background approval shares one amber count with its unread reply", async () => {
    await page.evaluate(async (agentId) => {
      const { shell } = window as unknown as { shell: Shell };
      const project = await shell.work({
        kind: "projectCreate",
        agentId,
        name: "Team calendar",
      });
      if (!project.ok) throw new Error(project.error);
      const chat = await shell.work({
        kind: "chatCreate",
        agentId,
        projectId: project.value.id,
        title: "Calendar discussion",
      });
      if (!chat.ok) throw new Error(chat.error);
      await shell.chatSend({
        agentId,
        chatId: chat.value.id,
        turnId: crypto.randomUUID(),
        prompt: `task-tool memory_save ${JSON.stringify({
          title: "Planning day",
          content: "Planning takes place on Thursdays.",
          kind: "fact",
          scope: "everyone",
          global: true,
        })}`,
      });
    }, agentId);
    await openChat();
    const folder = sidebar().locator('[data-project="Team calendar"]');
    const folderButton = folder.getByRole("button", {
      name: /Team calendar project, 1 unread reply, Needs your attention/,
    });
    await expect(
      folder.locator('[data-unread="1"][data-attention="true"]'),
    ).toBeVisible();
    await expect(folderButton).toHaveAttribute("aria-expanded", "false");
    await folderButton.click();
    const row = folder.getByRole("button", {
      name: /1 unread reply, Needs your attention/,
    });
    await expect(
      row.locator('[data-unread="1"][data-attention="true"]'),
    ).toBeVisible();
    await capture(app, "notifications-unread-and-attention");
    await row.click();
    const pending = card("Planning day");
    await expect(pending.locator("..")).toBeFocused();
    const currentChat = folder.getByRole("button", {
      name: /Needs your attention/,
    });
    await expect(currentChat.locator("[data-unread]")).toHaveCount(0);
    await expect(currentChat.locator("[data-attention]")).toBeVisible();
    await pending.getByRole("button", { name: "Reject" }).click();
    await expect(folder.locator("[data-attention]")).toHaveCount(0);
    await expect(
      sidebar().getByRole("button", { name: "Notifications", exact: true }),
    ).toBeVisible();
  });
});
