import {
  _electron as electron,
  expect,
  test,
  type ElectronApplication,
  type Page,
} from "@playwright/test";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import type { Shell } from "../src/shared/shell";

const coverage = {
  tag: ["@main", "@renderer", "@scheduler", "@storage", "@tools"],
};

function launch(directory: string) {
  return electron.launch({
    args: [resolve(".test-build/e2e.js"), "--agentos-e2e"],
    env: {
      ...process.env,
      AGENTOS_E2E_USER_DATA: directory,
      // Real turns through the fixture CLI, so wake-ups and tools run.
      AGENTOS_E2E_FAKE_CHAT: "1",
    },
  });
}

/** Mira and Atlas, main agents on a connected fixture account. */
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
    const ids: string[] = [];
    for (const [name, color] of [
      ["Mira", "Teal"],
      ["Atlas", "Violet"],
    ] as const) {
      const result = await shell.activate({
        preset: "personal",
        color,
        persona: "",
        runtime: "codex",
        accountId,
        model: "fixture-model",
        effort: "medium",
        fullAccess: false,
        name,
        revisionId: crypto.randomUUID(),
        folders: [],
      });
      if ("error" in result) throw new Error(result.error);
      ids.push(result.agent.id);
    }
    return ids;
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
  await writeFile(join(output, `schedule-${name}.png`), Buffer.from(png));
}

/** The scheduler processes of the app under test. */
async function schedulerPids(app: ElectronApplication) {
  const parent = app.process().pid;
  const { stdout } = await promisify(execFile)("ps", [
    "-A",
    "-o",
    "pid=,ppid=,command=",
  ]);
  return stdout.split("\n").flatMap((line) => {
    const [pid, ppid, ...command] = line.trim().split(/\s+/);
    return Number(ppid) === parent &&
      command.join(" ").includes("scheduler/host.js")
      ? [Number(pid)]
      : [];
  });
}

test.describe("schedule", coverage, () => {
  test.describe.configure({ mode: "serial" });
  let directory: string;
  let app: ElectronApplication;
  let page: Page;

  const sidebar = () =>
    page.getByRole("complementary", { name: "AgentOS sidebar" });
  const chat = (name = "Mira") =>
    page.getByRole("region", { name: `Conversation with ${name}` });
  const tab = (name: string) => page.getByRole("tab", { name, exact: true });
  async function send(text: string) {
    await chat().getByRole("textbox", { name: "Message Mira" }).fill(text);
    await chat().getByRole("button", { name: "Send message" }).click();
    await expect(
      chat().getByRole("article", { name: "Reply from Mira" }).last(),
    ).toContainText("Hello world", { timeout: 30_000 });
  }
  async function openAgent(name: string) {
    await sidebar()
      .getByRole("button", { name: `Open ${name}` })
      .click();
    await tab("Schedule").click();
  }

  test.beforeAll(async () => {
    test.setTimeout(120_000);
    directory = await mkdtemp(join(tmpdir(), "agentos-schedule-"));
    app = await launch(directory);
    page = await app.firstWindow();
    await expect(
      page.getByRole("heading", { name: "Connect a runtime first" }),
    ).toBeVisible();
    await activate(page);
    await app.close();
    app = await launch(directory);
    page = await app.firstWindow();
    await page.emulateMedia({ reducedMotion: "reduce" });
    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0]!.setContentSize(1400, 900);
    });
    await openAgent("Mira");
  });

  test.afterAll(async () => {
    await app?.close().catch(() => undefined);
    await rm(directory, { recursive: true, force: true });
  });

  test("the Schedule tab sits between Tasks and Memory and starts empty", async () => {
    const tabs = page.getByRole("tablist", { name: "Mira page" });
    await expect(tabs.getByRole("tab")).toHaveText([
      "Projects",
      "Tasks",
      "Schedule",
      "Memory",
      "Overview",
    ]);
    await expect(page.getByText("Private schedule")).toBeVisible();
    await expect(
      page.getByRole("heading", { name: "Nothing scheduled" }),
    ).toBeVisible();
    // The owner is never a filter or a column: the tab is the agent's.
    await expect(page.getByRole("combobox", { name: /owner/i })).toHaveCount(0);
    await capture(app, "01-empty");
  });

  test("a reminder from the dialog shows as a card in its chat, and in History", async () => {
    await page.getByRole("button", { name: "New schedule" }).first().click();
    const dialog = page.getByRole("dialog", { name: "New schedule" });
    await expect(
      dialog.getByRole("radio", { name: /Reminder/ }),
    ).toHaveAttribute("aria-checked", "true");
    // Arrow keys move between the kinds.
    await dialog.getByRole("radio", { name: /Reminder/ }).focus();
    await page.keyboard.press("ArrowRight");
    await expect(
      dialog.getByRole("radio", { name: /Wake-up/ }),
    ).toHaveAttribute("aria-checked", "true");
    await page.keyboard.press("ArrowLeft");
    await dialog.getByLabel("Message").fill("Stand up and stretch");
    await dialog
      .getByRole("spinbutton", { name: "Minutes from now" })
      .fill("0.05");
    await expect(dialog).toContainText("Runs Today");
    await capture(app, "02-new-reminder");
    await dialog.getByRole("button", { name: "Create schedule" }).click();
    await expect(dialog).toHaveCount(0);
    await expect(
      page.getByRole("heading", { name: "Stand up and stretch" }),
    ).toBeVisible();
    const card = chat().getByRole("article", { name: /Reminder at/ });
    await expect(card).toContainText("Stand up and stretch", {
      timeout: 15_000,
    });
    await capture(app, "03-reminder-card");
    await page.getByRole("button", { name: "Schedule", exact: true }).click();
    await page.getByRole("button", { name: "History" }).click();
    await expect(page.getByText("Delivered").first()).toBeVisible();
    await capture(app, "04-history");
    await page.getByRole("button", { name: "Upcoming" }).click();
  });

  test("an agent's schedule_add shows a chip after its reply and a row with actions", async () => {
    await send(
      `task-tool schedule_add ${JSON.stringify({
        when: { cron: "0 9 * * 1-5", timeZone: "Europe/London" },
        action: "notify",
        payload: "Standup with the London team",
        importance: "droppable",
        expiryMinutes: 15,
      })}`,
    );
    const chip = chat().getByText(/Reminder set · Every weekday at 09:00/);
    await expect(chip).toBeVisible();
    await capture(app, "05-chip");
    const row = page.getByRole("button", {
      name: /Reminder: Standup with the London team/,
    });
    await expect(row).toBeVisible();
    await expect(row).toContainText("London time");
    await expect(row).toContainText("skip if 15 min late");
    await capture(app, "06-upcoming");
    await row.click();
    await expect(page.getByText("0 9 * * 1-5 · Europe/London")).toBeVisible();
    await page.getByRole("button", { name: "Pause" }).click();
    await expect(page.getByText(/Paused since/)).toBeVisible();
    await expect(page.getByText("None while paused")).toBeVisible();
    await page.getByRole("button", { name: "Resume" }).click();
    await expect(page.getByText(/Paused since/)).toHaveCount(0);
    await page.getByRole("button", { name: "Edit" }).click();
    const edit = page.getByRole("dialog", { name: "Edit schedule" });
    await expect(edit.getByRole("radio", { name: /Wake-up/ })).toBeDisabled();
    await edit.getByLabel("Message").fill("Standup with London");
    await capture(app, "07-edit");
    await edit.getByRole("button", { name: "Save changes" }).click();
    await expect(
      page.getByRole("heading", { name: "Standup with London" }),
    ).toBeVisible();
    await page.getByRole("button", { name: "Cancel schedule" }).click();
    await page
      .getByRole("dialog", { name: "Cancel this schedule?" })
      .getByRole("button", { name: "Cancel schedule" })
      .click();
    await expect(
      page.getByText("Cancelled", { exact: true }).first(),
    ).toBeVisible();
    await page.getByRole("button", { name: "Schedule", exact: true }).click();
    await expect(
      page.getByRole("button", { name: /Standup with London/ }),
    ).toHaveCount(0);
  });

  test("a wake-up from the dialog runs as a turn with its marker", async () => {
    await page.getByRole("button", { name: "New schedule" }).first().click();
    const dialog = page.getByRole("dialog", { name: "New schedule" });
    await dialog.getByRole("radio", { name: /Wake-up/ }).click();
    await dialog.getByLabel("What should Mira do?").fill("Morning check");
    await dialog
      .getByRole("spinbutton", { name: "Minutes from now" })
      .fill("0.05");
    await expect(dialog).toContainText("Counts toward the 10 active wake-ups");
    await dialog.getByRole("button", { name: "Create schedule" }).click();
    const marker = chat().getByRole("separator", {
      name: /Scheduled wake-up, Morning check/,
    });
    await expect(marker).toBeVisible({ timeout: 20_000 });
    await expect(
      chat().getByRole("article", { name: "Reply from Mira" }).last(),
    ).toContainText("Hello world", { timeout: 30_000 });
    await capture(app, "08-wake-marker");
    await page.getByRole("button", { name: "Schedule", exact: true }).click();
    await page.getByRole("button", { name: "History" }).click();
    await expect(page.getByText("Finished").first()).toBeVisible();
    await page.getByRole("button", { name: "Upcoming" }).click();
  });

  test("another agent's tab never shows Mira's schedules", async () => {
    await page.getByRole("button", { name: "New schedule" }).first().click();
    const dialog = page.getByRole("dialog", { name: "New schedule" });
    await dialog.getByLabel("Message").fill("Mira only");
    await dialog
      .getByRole("spinbutton", { name: "Minutes from now" })
      .fill("600");
    await dialog.getByRole("button", { name: "Create schedule" }).click();
    await expect(
      page.getByRole("heading", { name: "Mira only" }),
    ).toBeVisible();
    await openAgent("Atlas");
    await expect(
      page.getByRole("heading", { name: "Atlas’s schedule" }),
    ).toBeVisible();
    await expect(
      page.getByRole("heading", { name: "Nothing scheduled" }),
    ).toBeVisible();
    await expect(page.getByText("Mira only")).toHaveCount(0);
    await page.getByRole("button", { name: "History" }).click();
    await expect(page.getByText("Nothing has run yet")).toBeVisible();
    // Mira's tab is where it was: on that schedule.
    await openAgent("Mira");
    await expect(
      page.getByRole("heading", { name: "Mira only" }),
    ).toBeVisible();
    await page.getByRole("button", { name: "Schedule", exact: true }).click();
    await expect(
      page.getByRole("button", { name: /^Reminder: Mira only/ }),
    ).toBeVisible();
  });

  test("the scheduler process restarts after a crash; once its budget is spent the tab offers Try again", async () => {
    test.setTimeout(90_000);
    const [first] = await schedulerPids(app);
    expect(first).toBeTruthy();
    process.kill(first!, "SIGKILL");
    // Restarted by its supervisor, with the schedules intact.
    await expect
      .poll(async () => {
        const pids = await schedulerPids(app);
        return pids.length === 1 && pids[0] !== first;
      })
      .toBe(true);
    await expect(
      page.getByRole("button", { name: /^Reminder: Mira only/ }),
    ).toBeVisible();
    // Spend the restart budget: each crash is followed by a restart until
    // the supervisor gives up and the tab says the scheduler isn't answering.
    const stopped = page.getByText("The scheduler isn’t answering", {
      exact: false,
    });
    for (let crash = 0; crash < 4 && !(await stopped.isVisible()); crash++) {
      const [pid] = await schedulerPids(app);
      if (!pid) break;
      process.kill(pid, "SIGKILL");
      await expect
        .poll(
          async () => {
            const pids = await schedulerPids(app);
            return (
              (pids.length === 1 && pids[0] !== pid) ||
              (await stopped.isVisible())
            );
          },
          { timeout: 15_000 },
        )
        .toBe(true);
    }
    await expect(stopped).toBeVisible();
    expect(await schedulerPids(app)).toHaveLength(0);
    await expect(page.getByText("The schedule can’t be loaded")).toBeVisible();
    // The rest of the app keeps working.
    await send("still here?");
    await capture(app, "09-scheduler-down");
    await page.getByRole("button", { name: "Try again" }).click();
    await expect(
      page.getByRole("button", { name: /^Reminder: Mira only/ }),
    ).toBeVisible({
      timeout: 15_000,
    });
    expect(await schedulerPids(app)).toHaveLength(1);
  });
});
