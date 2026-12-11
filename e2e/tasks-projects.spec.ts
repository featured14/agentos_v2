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
  tag: ["@main", "@renderer", "@tasks", "@runtimes", "@storage", "@tools"],
};

function launch(directory: string) {
  return electron.launch({
    args: [resolve(".test-build/e2e.js"), "--agentos-e2e"],
    env: {
      ...process.env,
      AGENTOS_E2E_USER_DATA: directory,
      // Real turns through the fixture CLI, so agent tools run.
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
  await writeFile(join(output, `tasks-${name}.png`), Buffer.from(png));
}

async function resize(app: ElectronApplication, width: number, height = 860) {
  await app.evaluate(
    ({ BrowserWindow }, [width, height]) => {
      BrowserWindow.getAllWindows()[0]!.setContentSize(width!, height!);
    },
    [width, height],
  );
}

test.describe("tasks and projects", coverage, () => {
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
  const lane = (name: RegExp) => page.getByRole("region", { name });
  /** The open board, read through the app's own IPC. */
  const board = () =>
    page.evaluate(async (agentId) => {
      const result = await (window as unknown as { shell: Shell }).shell.work({
        kind: "board",
        agentId,
        filters: {},
      });
      if (!result.ok) throw new Error(result.error);
      return result.value;
    }, agentId);
  async function send(text: string) {
    await chat().getByRole("textbox", { name: "Message Mira" }).fill(text);
    await chat().getByRole("button", { name: "Send message" }).click();
    await expect(
      chat().getByRole("article", { name: "Reply from Mira" }).last(),
    ).toContainText("Hello world", { timeout: 30_000 });
    await expect(chat().getByRole("alert")).toHaveCount(0);
  }

  test.beforeAll(async () => {
    test.setTimeout(120_000);
    directory = await mkdtemp(join(tmpdir(), "agentos-tasks-"));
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
    await sidebar().getByRole("button", { name: "Open Mira" }).click();
  });

  test.afterAll(async () => {
    await app?.close().catch(() => undefined);
    await rm(directory, { recursive: true, force: true });
  });

  test("a new agent has General with a fresh chat, and Tasks is in the header", async () => {
    await tab("Chat").click();
    await expect(
      projects().getByRole("button", { name: "General project" }),
    ).toBeVisible();
    await expect(chat()).toContainText("General");
    await expect(chat()).toContainText("This chat starts fresh");
    // Tasks lives in the agent header, not among the system items.
    await expect(
      sidebar()
        .getByRole("navigation", { name: "Primary navigation" })
        .getByRole("button", { name: /Tasks/ }),
    ).toHaveCount(0);
    await capture(app, "01-fresh-chat");
    await tab("Tasks").click();
    for (const name of [/^Idea/, /^To Do/, /^In Progress/, /^Done/, /^Won/])
      await expect(lane(name)).toBeVisible();
    await capture(app, "02-empty-board");
  });

  test("a user's new work starts as an Idea; Won't Do needs a reason saved as a comment", async () => {
    await tab("Tasks").click();
    await page.getByRole("button", { name: "New idea" }).click();
    const create = page.getByRole("dialog", { name: "New idea" });
    await create.getByLabel("Title").fill("Copy old messages into new chats");
    await create
      .getByLabel("Description")
      .fill("Considered copying the previous discussion into a new chat.");
    await capture(app, "03-new-idea");
    await create.getByRole("button", { name: "Add idea" }).click();
    const detail = page.getByRole("dialog", {
      name: "#1 Copy old messages into new chats",
    });
    await expect(detail).toBeVisible();
    await expect(detail).toContainText("Still an idea");
    await capture(app, "04-idea-detail");
    await detail.getByRole("button", { name: "Won’t Do" }).click();
    const reject = page.getByRole("dialog", { name: "Move to Won’t Do?" });
    // The reason is required.
    await reject.getByRole("button", { name: "Move to Won’t Do" }).click();
    await expect(reject).toBeVisible();
    await reject
      .getByLabel("Reason (required)")
      .fill("Copied conversation would crowd the context window.");
    await capture(app, "05-wont-do-reason");
    await reject.getByRole("button", { name: "Move to Won’t Do" }).click();
    await expect(detail).toContainText(
      "Copied conversation would crowd the context window.",
    );
    await expect(detail).toContainText("Archives on");
    await detail.getByRole("button", { name: "Close dialog" }).click();
    await expect(
      lane(/^Won/).getByRole("button", { name: /Copy old messages/ }),
    ).toBeVisible();
  });

  test("an agent's task tool adds the task to its chat's project", async () => {
    await tab("Chat").click();
    await send(
      'task-tool task_create {"title":"Draft the planning checklist","priority":"high","status":"todo","reported_by":"user"}',
    );
    await tab("Tasks").click();
    const card = lane(/^To Do/).getByRole("button", {
      name: /Draft the planning checklist/,
    });
    await expect(card).toBeVisible();
    await expect(card).toContainText("High");
    await expect(card).toContainText("General");
    await card.click();
    const detail = page.getByRole("dialog", {
      name: "#2 Draft the planning checklist",
    });
    await expect(
      detail.getByRole("button", { name: "Open the chat it came from" }),
    ).toBeVisible();
    await capture(app, "06-board");
    await detail.getByRole("button", { name: "Close dialog" }).click();
  });

  test("a new project gets a fresh chat; the board filters by project", async () => {
    await projects().getByRole("button", { name: "New project" }).click();
    const dialog = page.getByRole("dialog", { name: "New project" });
    await dialog.getByLabel("Project name").fill("Home planning");
    await capture(app, "07-new-project");
    await dialog.getByRole("button", { name: "Create project" }).click();
    await expect(
      projects().getByRole("button", { name: "Home planning project" }),
    ).toBeVisible();
    await expect(chat()).toContainText("Home planning");
    await expect(
      chat().getByRole("article", { name: "Reply from Mira" }),
    ).toHaveCount(0);
    await send(
      'task-tool task_create {"title":"Collect December planning notes","status":"todo"}',
    );
    await send(
      'task-tool task_create {"title":"Review shared calendar reminders"}',
    );
    await capture(app, "08-project-chat");
    await projects()
      .getByRole("button", { name: "Home planning actions" })
      .click();
    await page
      .getByRole("menuitem", { name: "View this project’s tasks" })
      .click();
    await expect(
      page.getByRole("button", { name: /Collect December planning notes/ }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: /Draft the planning checklist/ }),
    ).toHaveCount(0);
    await page.getByRole("button", { name: "Clear filters" }).click();
    await expect(
      page.getByRole("button", { name: /Draft the planning checklist/ }),
    ).toBeVisible();
  });

  test("archiving applies only changed statuses; restore brings it back", async () => {
    await projects()
      .getByRole("button", { name: "Home planning actions" })
      .click();
    await page.getByRole("menuitem", { name: "Archive project" }).click();
    const dialog = page.getByRole("dialog", { name: "Archive project?" });
    await expect(dialog).toContainText("2 open tasks");
    await expect(dialog.getByRole("button", { name: "Archive" })).toBeVisible();
    await dialog
      .getByRole("combobox", {
        name: "Status for Collect December planning notes",
      })
      .click();
    await page.getByRole("option", { name: "Done" }).click();
    await expect(
      dialog.getByRole("button", { name: "Apply and archive" }),
    ).toBeVisible();
    await expect(dialog).toContainText(
      "1 status change. Other tasks keep their status.",
    );
    await capture(app, "09-archive-project");
    await dialog.getByRole("button", { name: "Apply and archive" }).click();
    await expect(dialog).toHaveCount(0);
    // The project, its chats and tasks leave the sidebar and the board.
    await expect(
      projects().getByRole("button", { name: "Home planning project" }),
    ).toHaveCount(0);
    const archived = page.locator('[data-archived-project="Home planning"]');
    await expect(archived).toBeVisible();
    await capture(app, "10-archived-projects");

    // A chat of the archived project is read-only.
    await archived.getByRole("button", { name: /^task-tool/ }).click();
    await expect(chat()).toContainText("Archived project");
    await expect(
      chat().getByRole("textbox", { name: "Message Mira" }),
    ).toHaveCount(0);
    await capture(app, "11-archived-chat");

    // The task archive shows open tasks of archived projects by default.
    await tab("Tasks").click();
    await page.getByRole("button", { name: "Archive", exact: true }).click();
    await expect(
      page.getByRole("button", { name: /Review shared calendar reminders/ }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: /Collect December planning notes/ }),
    ).toHaveCount(0);
    await page.getByRole("button", { name: "Filter by status" }).click();
    await page.getByRole("menuitemcheckbox", { name: "Done" }).click();
    await page.keyboard.press("Escape");
    await expect(
      page.getByRole("button", { name: /Collect December planning notes/ }),
    ).toBeVisible();
    await capture(app, "12-task-archive");
    await page.getByLabel("Show archived projects").click();
    await expect(page.getByText("No matching archived tasks")).toBeVisible();
    await page.getByRole("button", { name: "Clear filters" }).click();

    // Restore brings the project, chats and tasks back as they were.
    await sidebar().getByRole("button", { name: "Archived projects" }).click();
    await page.getByRole("button", { name: "Restore Home planning" }).click();
    await expect(
      projects().getByRole("button", { name: "Home planning project" }),
    ).toBeVisible();
    await tab("Tasks").click();
    await page.getByRole("button", { name: "Board", exact: true }).click();
    await expect(
      lane(/^Idea/).getByRole("button", {
        name: /Review shared calendar reminders/,
      }),
    ).toBeVisible();
    await expect(
      lane(/^Done/).getByRole("button", {
        name: /Collect December planning notes/,
      }),
    ).toBeVisible();
    const done = (await board()).find((task) =>
      task.title.startsWith("Collect December"),
    )!;
    // The 24-hour timer paused while archived and restarts on restore.
    expect(done.dueAt! - Date.now()).toBeGreaterThan(23 * 3_600_000);
    await capture(app, "13-restored-board");
  });

  test("General is permanent: it has no archive action", async () => {
    await projects().getByRole("button", { name: "General actions" }).click();
    await expect(
      page.getByRole("menuitem", { name: "New chat" }),
    ).toBeVisible();
    await expect(
      page.getByRole("menuitem", { name: "Archive project" }),
    ).toHaveCount(0);
    await capture(app, "14-folder-menu");
    await page.keyboard.press("Escape");
  });

  test("the board reflows at a narrow width", async () => {
    await resize(app, 900);
    await tab("Tasks").click();
    await expect(lane(/^Idea/)).toBeVisible();
    await capture(app, "15-board-narrow");
    await resize(app, 1400);
  });
  test("the archive pages by 20, its Status menu defaults to open statuses, and an archived task is read-only", async () => {
    // Archive a project of 22 ideas so the open-status archive spans two pages.
    await page.evaluate(async (agentId) => {
      const work = (window as unknown as { shell: Shell }).shell.work;
      const made = await work({
        kind: "projectCreate",
        agentId,
        name: "Paging",
      });
      if (!made.ok) throw new Error(made.error);
      for (let i = 1; i <= 22; i++) {
        const result = await work({
          kind: "taskCreate",
          agentId,
          draft: {
            projectId: made.value.id,
            title: `Paging idea ${String(i).padStart(2, "0")}`,
            description: "",
            priority: "medium",
            links: {},
          },
        });
        if (!result.ok) throw new Error(result.error);
      }
      const archived = await work({
        kind: "projectArchive",
        agentId,
        projectId: made.value.id,
        changes: [],
      });
      if (!archived.ok) throw new Error(archived.error);
    }, agentId);
    await tab("Chat").click();
    await tab("Tasks").click();
    await page.getByRole("button", { name: "Archive", exact: true }).click();

    // Status menu: all five statuses, Idea, To Do and In Progress checked.
    await page.getByRole("button", { name: "Filter by status" }).click();
    const menu = page.getByRole("menu");
    await expect(menu.getByRole("menuitemcheckbox")).toHaveText([
      "Idea",
      "To Do",
      "In Progress",
      "Done",
      "Won’t Do",
    ]);
    for (const name of ["Idea", "To Do", "In Progress"])
      await expect(menu.getByRole("menuitemcheckbox", { name })).toBeChecked();
    for (const name of ["Done", "Won’t Do"])
      await expect(
        menu.getByRole("menuitemcheckbox", { name }),
      ).not.toBeChecked();
    await capture(app, "16-status-menu");
    await page.keyboard.press("Escape");
    await expect(page.getByLabel("Show archived projects")).toBeChecked();

    // Twenty per page, then the rest.
    const paging = page.getByRole("navigation", { name: "Archive pages" });
    await expect(paging.getByRole("status")).toHaveText(/^1–20 of \d+ tasks$/);
    await expect(page.locator("[data-task]")).toHaveCount(20);
    await expect(
      paging.getByRole("button", { name: "Previous" }),
    ).toBeDisabled();
    await paging.getByRole("button", { name: "Next" }).click();
    await expect(paging.getByRole("status")).toHaveText(
      /^21–\d+ of \d+ tasks$/,
    );
    await expect(page.locator("[data-task]").first()).toBeVisible();
    await capture(app, "17-archive-page-2");
    await expect(paging.getByRole("button", { name: "Next" })).toBeDisabled();
    // A new filter returns to the first page.
    await page
      .getByRole("searchbox", { name: "Search tasks and comments" })
      .fill("Paging idea 07");
    await expect(paging.getByRole("status")).toHaveText("1–1 of 1 tasks");

    // The task of an archived project opens read-only; closing returns focus.
    const row = page.getByRole("button", { name: /Paging idea 07/ });
    await row.click();
    const detail = page.getByRole("dialog", { name: /Paging idea 07/ });
    await expect(detail).toContainText("archived", { ignoreCase: true });
    await expect(detail.getByLabel("Title")).toBeDisabled();
    await expect(
      detail.getByRole("button", { name: "Save changes" }),
    ).toHaveCount(0);
    await capture(app, "18-archived-task");
    await page.keyboard.press("Escape");
    await expect(detail).toHaveCount(0);
    await expect(row).toBeFocused();

    // Leave the search empty.
    await page
      .getByRole("searchbox", { name: "Search tasks and comments" })
      .fill("");
  });
});
