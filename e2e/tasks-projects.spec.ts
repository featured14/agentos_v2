import {
  _electron as electron,
  expect,
  test,
  type ElectronApplication,
  type Locator,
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

/** Asserts the element is painted on top at its centre, not hidden behind
 *  a dialog. Radix turns pointer events off on the body while a select is
 *  open, which would let a hit test see through the dialog, so the check
 *  turns them back on for the duration of one synchronous hit test. */
async function expectOnTop(locator: Locator) {
  await expect(locator).toBeVisible();
  const onTop = await locator.evaluate((element) => {
    const box = element.getBoundingClientRect();
    const saved = document.body.style.pointerEvents;
    document.body.style.pointerEvents = "auto";
    try {
      const hit = document.elementFromPoint(
        box.left + box.width / 2,
        box.top + box.height / 2,
      );
      return !!hit && element.contains(hit);
    } finally {
      document.body.style.pointerEvents = saved;
    }
  });
  expect(onTop, "the element is hidden behind another layer").toBe(true);
}

/** Opens a select and picks an option, checking the list shows on top. */
async function pick(page: Page, select: Locator, option: string) {
  await select.click();
  const item = page.getByRole("option", { name: option, exact: true });
  await expectOnTop(item);
  await item.click();
  await expect(page.getByRole("listbox")).toHaveCount(0);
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
    await tab("Projects").click();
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
    // The dialog carries no explanatory hints.
    await expect(create).not.toContainText("starts as an Idea");
    await expect(create).not.toContainText("stays in its project");
    await create.getByLabel("Title").fill("Copy old messages into new chats");
    await create
      .getByLabel("Description")
      .fill("Considered copying the previous discussion into a new chat.");
    await capture(app, "03-new-idea");
    await create.getByRole("button", { name: "Add idea" }).click();
    // Adding just adds: no dialog opens afterwards.
    await expect(create).toHaveCount(0);
    await expect(page.getByRole("dialog")).toHaveCount(0);
    const card = lane(/^Idea/).getByRole("button", {
      name: /Copy old messages/,
    });
    await expect(card).toBeVisible();
    await card.click();
    const detail = page.getByRole("dialog", {
      name: "#1 Copy old messages into new chats",
    });
    await expect(detail).toBeVisible();
    await expect(detail).toContainText("Still an idea");
    // The status is always a select; the user may pick any status.
    await detail.getByRole("combobox", { name: "Status" }).click();
    await expect(page.getByRole("option")).toHaveText([
      "Idea",
      "To Do",
      "In Progress",
      "Done",
      "Won’t Do",
    ]);
    await capture(app, "04-idea-detail");
    const wontDo = page.getByRole("option", { name: "Won’t Do" });
    await expectOnTop(wontDo);
    await wontDo.click();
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
    // The change is in the activity timeline, with its reason shown once.
    const change = detail.locator('[data-activity="status"]');
    await expect(change).toHaveCount(1);
    await expect(change).toContainText("You");
    await expect(change).toContainText("Idea");
    await expect(change).toContainText("Won’t Do");
    await expect(detail.locator('[data-activity="comment"]')).toHaveCount(0);
    await detail.getByRole("button", { name: "Close dialog" }).click();
    await expect(
      lane(/^Won/).getByRole("button", { name: /Copy old messages/ }),
    ).toBeVisible();
  });

  test("an agent's task tool adds the task to its chat's project", async () => {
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
    const archiveStatus = dialog.getByRole("combobox", {
      name: "Status for Collect December planning notes",
    });
    await archiveStatus.click();
    await expectOnTop(page.getByRole("option", { name: "Done", exact: true }));
    await capture(app, "23-archive-status-select-open");
    await page.keyboard.press("Escape");
    await expect(page.getByRole("listbox")).toHaveCount(0);
    await pick(page, archiveStatus, "Done");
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

  test("New idea: its Priority and Project selects open above the dialog", async () => {
    await page.evaluate(async (agentId) => {
      const result = await (window as unknown as { shell: Shell }).shell.work({
        kind: "projectCreate",
        agentId,
        name: "Errands",
      });
      if (!result.ok) throw new Error(result.error);
    }, agentId);
    await tab("Projects").click();
    await tab("Tasks").click();
    // An earlier test leaves the board filtered to one project.
    const clear = page.getByRole("button", { name: "Clear filters" });
    if (await clear.isEnabled()) await clear.click();
    await expect(clear).toBeDisabled();
    await page.getByRole("button", { name: "New idea" }).click();
    const create = page.getByRole("dialog", { name: "New idea" });
    await create.getByLabel("Title").fill("Renew the parking permit");
    await pick(
      page,
      create.getByRole("combobox", { name: "Priority" }),
      "High",
    );

    await create.getByRole("combobox", { name: "Project" }).click();
    await expectOnTop(page.getByRole("option", { name: "Errands" }));
    await capture(app, "19-new-idea-project-select");
    await page.getByRole("option", { name: "Errands" }).click();
    await expect(create.getByRole("combobox", { name: "Priority" })).toHaveText(
      "High",
    );
    await expect(create.getByRole("combobox", { name: "Project" })).toHaveText(
      "Errands",
    );
    await create.getByRole("button", { name: "Add idea" }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    const card = lane(/^Idea/).getByRole("button", {
      name: /Renew the parking permit/,
    });
    await expect(card).toContainText("High");
    await expect(card).toContainText("Errands");
    const [task] = (await board()).filter((item) =>
      item.title.startsWith("Renew the parking"),
    );
    expect(task).toMatchObject({ priority: "high", status: "idea" });

    // The user moves an Idea straight on from the task dialog.
    await card.click();
    const detail = page.getByRole("dialog", {
      name: /Renew the parking permit/,
    });
    // An unsaved edit survives a status change.
    await detail.getByLabel("Description").fill("Bring the old permit.");
    await detail.getByRole("combobox", { name: "Status" }).click();
    await expectOnTop(
      page.getByRole("option", { name: "In Progress", exact: true }),
    );
    await capture(app, "24-task-status-select-open");
    await page
      .getByRole("option", { name: "In Progress", exact: true })
      .click();
    await expect(page.getByRole("listbox")).toHaveCount(0);
    await expect(detail.getByRole("combobox", { name: "Status" })).toHaveText(
      "In Progress",
    );
    await expect(detail.locator('[data-activity="status"]')).toHaveCount(1);
    await expect(detail.getByLabel("Description")).toHaveValue(
      "Bring the old permit.",
    );
    await detail.getByRole("button", { name: "Save changes" }).click();
    await expect(
      detail.getByRole("button", { name: "Save changes" }),
    ).toBeDisabled();
    await capture(app, "20-status-history");
    await detail.getByRole("button", { name: "Close dialog" }).click();
    await expect(
      lane(/^In Progress/).getByRole("button", {
        name: /Renew the parking permit/,
      }),
    ).toBeVisible();
  });

  test("cards drag between columns; outside a column or on Won't Do cancelled they snap back", async () => {
    await tab("Tasks").click();
    const title = /Renew the parking permit/;
    const center = async (locator: Locator) => {
      const box = (await locator.boundingBox())!;
      return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    };
    const scroller = page.locator("[data-board-scroll]");
    /** Drags the card to a point, or onto a lane: a lane out of view is
     *  reached by holding the card at the board's edge until it scrolls. */
    async function dragTo(to: { x: number; y: number } | Locator) {
      const card = page.getByRole("button", { name: title });
      await card.scrollIntoViewIfNeeded();
      const from = await center(card);
      await page.mouse.move(from.x, from.y);
      await page.mouse.down();
      if ("x" in to) {
        await page.mouse.move(to.x, to.y, { steps: 12 });
      } else {
        const view = (await scroller.boundingBox())!;
        const box = (await to.boundingBox())!;
        if (box.x < view.x || box.x + box.width > view.x + view.width) {
          const right = box.x > view.x;
          await page.mouse.move(
            right ? view.x + view.width - 8 : view.x + 8,
            from.y,
            { steps: 12 },
          );
          await expect
            .poll(async () => {
              const shown = (await to.boundingBox())!;
              return (
                shown.x >= view.x - 1 &&
                shown.x + shown.width <= view.x + view.width + 1
              );
            })
            .toBe(true);
        }
        const target = await center(to);
        await page.mouse.move(target.x, target.y, { steps: 6 });
      }
      await expect(page.locator("[data-drag-card]")).toBeVisible();
    }
    const doneLane = lane(/^Done/);
    await dragTo(doneLane);
    // The column under the card is highlighted with a placeholder.
    await expect(doneLane).toHaveAttribute("data-drop-target", "");
    await expect(doneLane.locator("[data-drop-placeholder]")).toBeVisible();
    await expect(page.locator("[data-drag-layer]")).toHaveAttribute(
      "data-drag-layer",
      "allowed",
    );
    await capture(app, "21-drag-in-progress");
    await page.mouse.up();
    await expect(page.locator("[data-drag-card]")).toHaveCount(0);
    await expect(doneLane.getByRole("button", { name: title })).toBeVisible();
    await expect
      .poll(
        async () =>
          (await board()).find((item) => title.test(item.title))?.status,
      )
      .toBe("done");
    await capture(app, "22-after-drop");

    // Outside every column: not allowed, and it snaps back.
    await dragTo({ x: 700, y: 30 });
    await expect(page.locator("[data-drag-layer]")).toHaveAttribute(
      "data-drag-layer",
      "not-allowed",
    );
    await expect(page.locator("[data-drop-target]")).toHaveCount(0);
    await page.mouse.up();
    await expect(page.locator("[data-drag-card]")).toHaveCount(0);
    await expect(doneLane.getByRole("button", { name: title })).toBeVisible();

    // Escape cancels a drag; releasing over the card afterwards does not
    // open it.
    const card = doneLane.getByRole("button", { name: title });
    await dragTo(lane(/^To Do/));
    await page.keyboard.press("Escape");
    await expect(page.locator("[data-drag-card]")).toHaveCount(0);
    await card.scrollIntoViewIfNeeded();
    const back = await center(card);
    await page.mouse.move(back.x, back.y, { steps: 4 });
    await page.mouse.up();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(card).toBeVisible();

    // Auto-scroll runs only inside the board's edge strips: over the
    // sidebar it stops, back in the strip it resumes.
    const frames = () =>
      page.evaluate(
        () =>
          new Promise<void>((done) => {
            let left = 10;
            const tick = () => (--left ? requestAnimationFrame(tick) : done());
            requestAnimationFrame(tick);
          }),
      );
    const scrollLeft = () => scroller.evaluate((element) => element.scrollLeft);
    const view = (await scroller.boundingBox())!;
    const height = view.y + 80;
    await dragTo({ x: 100, y: height });
    const outside = await scrollLeft();
    expect(outside).toBeGreaterThan(0);
    await frames();
    expect(await scrollLeft()).toBe(outside);
    await page.mouse.move(view.x + 8, height, { steps: 4 });
    await expect.poll(scrollLeft).toBeLessThan(outside);
    await page.keyboard.press("Escape");
    await page.mouse.up();
    await expect(page.locator("[data-drag-card]")).toHaveCount(0);
    await expect(page.getByRole("dialog")).toHaveCount(0);

    // Won't Do asks for the reason; cancelling puts the card back.
    await dragTo(lane(/^Won/));
    await page.mouse.up();
    const reject = page.getByRole("dialog", { name: "Move to Won’t Do?" });
    await expect(reject).toBeVisible();
    await reject.getByRole("button", { name: "Cancel" }).click();
    await expect(reject).toHaveCount(0);
    await expect(doneLane.getByRole("button", { name: title })).toBeVisible();
    expect((await board()).find((item) => title.test(item.title))?.status).toBe(
      "done",
    );
    // A click without movement still opens the task, with both changes.
    await page.getByRole("button", { name: title }).click();
    const detail = page.getByRole("dialog", { name: title });
    await expect(detail.locator('[data-activity="status"]')).toHaveCount(2);
    await detail.getByRole("button", { name: "Close dialog" }).click();
  });

  test("beside the open chat, lanes keep one-line headers and the board scrolls sideways", async () => {
    await tab("Tasks").click();
    // A title with one token longer than a lane stays inside its card.
    const long =
      "Check boardlaneminimumwidthandoverflowwrappingwithoutanybreakopportunity";
    await page.getByRole("button", { name: "New idea" }).click();
    const create = page.getByRole("dialog", { name: "New idea" });
    await create.getByLabel("Title").fill(long);
    await create.getByRole("button", { name: "Add idea" }).click();
    await expect(create).toHaveCount(0);
    await expect(
      lane(/^Idea/).getByRole("button", { name: new RegExp(long) }),
    ).toBeVisible();
    const scroller = page.locator("[data-board-scroll]");
    for (const width of [1100, 1400, 1800]) {
      await resize(app, width);
      await expect(chat()).toBeVisible();
      await expect(page.locator("[data-lane]")).toHaveCount(5);
      const layout = await page.evaluate(() => {
        const headers = Array.from(
          document.querySelectorAll("[data-lane] h3"),
        ).map((header) => {
          const style = getComputedStyle(header);
          return {
            text: header.textContent,
            lines: Math.round(
              header.getBoundingClientRect().height /
                parseFloat(style.lineHeight),
            ),
          };
        });
        const lanes = Array.from(document.querySelectorAll("[data-lane]")).map(
          (lane) => lane.getBoundingClientRect().width,
        );
        const titles = Array.from(
          document.querySelectorAll<HTMLElement>("[data-lane] strong"),
        );
        const widths = titles.map(
          (title) => title.getBoundingClientRect().width,
        );
        // Titles wrap between words; only a token too long for the card
        // breaks, and no title spills out of its card.
        const wrapping = titles.map((title) => {
          const style = getComputedStyle(title);
          return {
            text: title.textContent,
            overflowWrap: style.overflowWrap,
            wordBreak: style.wordBreak,
            spills:
              title.scrollWidth > title.clientWidth ||
              title.closest("button")!.scrollWidth >
                title.closest("button")!.clientWidth,
          };
        });
        const scroll = document.querySelector("[data-board-scroll]")!;
        const tabs = scroll.closest('[role="tabpanel"]')!;
        return {
          headers,
          narrowestLane: Math.min(...lanes),
          narrowestTitle: Math.min(...widths),
          wrapping,
          boardScrolls: scroll.scrollWidth > scroll.clientWidth,
          pageScrolls: tabs.scrollWidth > tabs.clientWidth,
        };
      });
      for (const header of layout.headers)
        expect(header.lines, `${header.text} at ${width}px`).toBe(1);
      expect(layout.narrowestLane).toBeGreaterThanOrEqual(184);
      expect(layout.narrowestTitle).toBeGreaterThanOrEqual(140);
      for (const title of layout.wrapping)
        expect(title, `${title.text} at ${width}px`).toMatchObject({
          overflowWrap: "break-word",
          wordBreak: "normal",
          spills: false,
        });
      // Only the board scrolls sideways, never the whole tab.
      expect(layout.pageScrolls).toBe(false);
      if (width === 1100) expect(layout.boardScrolls).toBe(true);
      if (width === 1800) expect(layout.boardScrolls).toBe(false);
      await scroller.evaluate((element) => (element.scrollLeft = 0));
      await capture(app, `25-board-beside-chat-${width}`);
    }
    await resize(app, 1400);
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
    await tab("Projects").click();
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
    const rows = page.locator("[data-task]");
    await expect(rows).toHaveCount(20);
    const firstPage = await rows.evaluateAll((items) =>
      items.map((item) => item.getAttribute("data-task")),
    );
    await expect(
      paging.getByRole("button", { name: "Previous" }),
    ).toBeDisabled();
    await paging.getByRole("button", { name: "Next" }).click();
    await expect(paging.getByRole("status")).toHaveText(
      /^21–\d+ of \d+ tasks$/,
    );
    // Page 2 replaces page 1: it has rows, and none of page 1's remain.
    await expect
      .poll(async () => {
        const shown = await rows.evaluateAll((items) =>
          items.map((item) => item.getAttribute("data-task")),
        );
        return shown.length
          ? shown.filter((number) => firstPage.includes(number))
          : ["no rows yet"];
      })
      .toEqual([]);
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
