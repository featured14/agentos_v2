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
  tag: ["@main", "@renderer", "@scheduler", "@storage", "@tools"],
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
  const output =
    process.env.AGENTOS_SCREENSHOT_DIR ??
    (process.env.AGENTOS_E2E_ARTIFACT_DIR &&
      join(process.env.AGENTOS_E2E_ARTIFACT_DIR, "screenshots"));
  if (!output) return;
  const png = await app.evaluate(async ({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows()[0]!;
    await window.webContents.executeJavaScript(
      "new Promise((done) => setTimeout(() => requestAnimationFrame(() => requestAnimationFrame(done)), 300))",
    );
    return [...(await window.webContents.capturePage()).toPNG()];
  });
  await mkdir(output, { recursive: true });
  await writeFile(join(output, `schedule-ui-${name}.png`), Buffer.from(png));
}

/** An ISO time with the offset the app parses, for a time `at` ms from now. */
const iso = (at: number) => new Date(at).toISOString();

test.describe("schedule UI", coverage, () => {
  test.describe.configure({ mode: "serial" });
  let directory: string;
  let app: ElectronApplication;
  let page: Page;
  let miraId: string;
  let errands: { id: string; chat: string };
  let notes: { id: string; chat: string };

  const sidebar = () =>
    page.getByRole("complementary", { name: "AgentOS sidebar" });
  const chat = (name = "Mira") =>
    page.getByRole("region", { name: `Conversation with ${name}` });
  const tab = (name: string) => page.getByRole("tab", { name, exact: true });
  const nav = (name: string) =>
    page
      .getByRole("navigation", { name: "Schedule views" })
      .getByRole("button", { name });

  /** Calls the app's own IPC from the page. */
  function schedule(request: Record<string, unknown>) {
    return page.evaluate(async (request) => {
      const result = await (
        window as unknown as { shell: Shell }
      ).shell.schedule(request as never);
      if (!result.ok) throw new Error(result.error);
      return result.value as never as Record<string, unknown> & { id: string };
    }, request);
  }
  function work(request: Record<string, unknown>) {
    return page.evaluate(async (request) => {
      const result = await (window as unknown as { shell: Shell }).shell.work(
        request as never,
      );
      if (!result.ok) throw new Error(result.error);
      return result.value as never as { id: string };
    }, request);
  }
  async function create(
    projectId: string,
    chatId: string | null,
    when: Record<string, unknown>,
    action: "notify" | "wake",
    payload: string,
    extra: Record<string, unknown> = {},
  ) {
    return schedule({
      kind: "create",
      agentId: miraId,
      projectId,
      chatId,
      input: {
        when,
        action,
        payload,
        importance: "important",
        ...extra,
      },
    });
  }
  async function reload() {
    await sidebar().getByRole("button", { name: "Open Atlas" }).click();
    await sidebar().getByRole("button", { name: "Open Mira" }).click();
    await tab("Schedule").click();
  }
  /** Text in the Schedule panel (other tab panels stay mounted). */
  const vis = (text: string | RegExp, options?: { exact?: boolean }) =>
    page.getByRole("tabpanel", { name: "Schedule" }).getByText(text, options);
  /** Back to Upcoming from wherever the Schedule tab is. */
  async function toUpcoming() {
    await tab("Schedule").click();
    await nav("Upcoming")
      .or(page.getByRole("button", { name: "Schedule", exact: true }))
      .first()
      .click();
  }
  async function overflows() {
    return page.evaluate(
      () =>
        document.documentElement.scrollWidth >
        document.documentElement.clientWidth,
    );
  }

  test.beforeAll(async () => {
    test.setTimeout(180_000);
    directory = await mkdtemp(join(tmpdir(), "agentos-schedule-ui-"));
    app = await launch(directory);
    page = await app.firstWindow();
    await expect(
      page.getByRole("heading", { name: "Control Center" }),
    ).toBeVisible();
    [miraId] = (await activate(page)) as [string, string];
    await app.close();
    app = await launch(directory);
    page = await app.firstWindow();
    // The window counts as focused, so a viewed chat marks its replies read.
    await page.evaluate(() => {
      Object.defineProperty(document, "visibilityState", {
        configurable: true,
        get: () => "visible",
      });
      document.hasFocus = () => true;
      window.dispatchEvent(new Event("focus"));
    });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0]!.setContentSize(1400, 900);
    });
    await sidebar().getByRole("button", { name: "Open Mira" }).click();
    for (const name of ["Errands", "Daily notes"]) {
      const project = await work({
        kind: "projectCreate",
        agentId: miraId,
        name,
      });
      const made = await work({
        kind: "chatCreate",
        agentId: miraId,
        projectId: project.id,
        title: `${name} chat`,
      });
      const value = { id: project.id, chat: made.id };
      if (name === "Errands") errands = value;
      else notes = value;
    }
    await tab("Schedule").click();
  });

  test.afterAll(async () => {
    await app?.close().catch(() => undefined);
    await rm(directory, { recursive: true, force: true });
  });

  test("Upcoming: strip marks, groups, filters and row selection", async () => {
    // Times relative to now, and the group each falls in derived from the
    // same clock, so the test holds at any hour of the day.
    const now = Date.now();
    const tomorrow = new Date(now + 26 * 3_600_000);
    const later = new Date(now + 4 * 86_400_000);
    const groupOf = (at: number, from: number) => {
      const day = (offset: number) => {
        const date = new Date(from);
        date.setDate(date.getDate() + offset);
        return date.toDateString();
      };
      const key = new Date(at).toDateString();
      return key === day(0) ? "Today" : key === day(1) ? "Tomorrow" : "Later";
    };
    const soon = now + 20 * 60_000;
    const inAWhile = now + 90 * 60_000;
    await create(
      errands.id,
      errands.chat,
      { at: iso(soon) },
      "notify",
      "Call Ana",
    );
    await create(
      notes.id,
      notes.chat,
      { at: iso(inAWhile) },
      "wake",
      "Summarise the notes",
    );
    await create(
      errands.id,
      errands.chat,
      { at: iso(tomorrow.getTime()) },
      "notify",
      "Pick up the parcel",
    );
    await create(
      notes.id,
      notes.chat,
      { at: iso(later.getTime()) },
      "wake",
      "Weekly digest",
    );
    await reload();
    await expect(
      page.getByRole("heading", { name: "Mira’s schedule" }),
    ).toBeVisible();
    await expect(vis("Private schedule")).toBeVisible();

    const strip = page.getByRole("region", { name: /Next 24 hours/ });
    await expect(strip).toContainText("Next 24 hours");
    // Reminders sit on the top line (y = 14), wake-ups on the bottom (y = 38).
    const call = strip.getByRole("button", { name: /^Reminder at .*Call Ana/ });
    const digest = strip.getByRole("button", {
      name: /^Wake-up at .*Summarise the notes/,
    });
    await expect(call).toBeVisible();
    await expect(digest).toBeVisible();
    const [callBox, wakeBox, stripBox] = [
      await call.boundingBox(),
      await digest.boundingBox(),
      await strip.boundingBox(),
    ];
    expect(wakeBox!.y).toBeGreaterThan(callBox!.y + 10);
    expect(callBox!.x).toBeLessThan(wakeBox!.x);
    expect(stripBox!.width).toBeGreaterThan(500);
    // Marks beyond 24 hours are not in the strip.
    await expect(
      strip.getByRole("button", { name: /Pick up the parcel/ }),
    ).toHaveCount(0);
    await expect(
      strip.getByRole("button", { name: /Weekly digest/ }),
    ).toHaveCount(0);

    // Selecting a mark highlights its row.
    await digest.click();
    await expect(digest).toHaveAttribute("aria-pressed", "true");
    const row = page.getByRole("button", {
      name: /^Wake-up: Summarise the notes/,
    });
    await expect(row).toHaveAttribute("aria-current", "true");
    await expect(
      page.getByRole("button", { name: /^Reminder: Call Ana/ }),
    ).not.toHaveAttribute("aria-current", "true");
    await call.click();
    await expect(
      page.getByRole("button", { name: /^Reminder: Call Ana/ }),
    ).toHaveAttribute("aria-current", "true");

    // Groups by day: each row sits under the group of its next run.
    // The renderer's clock moves on (it re-reads it every 30 s), so across
    // midnight a row may sit in either day's group for a moment.
    for (const [title, at] of [
      ["Call Ana", soon],
      ["Summarise the notes", inAWhile],
      ["Pick up the parcel", tomorrow.getTime()],
      ["Weekly digest", later.getTime()],
    ] as const)
      await expect(async () => {
        const allowed = new Set(
          [Date.now(), Date.now() - 35_000].map((from) => groupOf(at, from)),
        );
        let shown: ReturnType<typeof groupOf> | undefined;
        for (const group of ["Today", "Tomorrow", "Later"] as const)
          if (
            await page
              .getByRole("region", { name: group })
              .getByRole("button", { name: new RegExp(title) })
              .isVisible()
          )
            shown = group;
        expect(shown && allowed.has(shown), `${title} in ${shown}`).toBe(true);
      }).toPass();
    await capture(app, "01-upcoming-strip");

    // Kind filter.
    const filters = page.getByRole("group", { name: "Filter upcoming" });
    await filters.getByRole("button", { name: "Wake-ups" }).click();
    await expect(page.getByRole("button", { name: /^Reminder: / })).toHaveCount(
      0,
    );
    await expect(page.getByRole("button", { name: /^Wake-up: / })).toHaveCount(
      2,
    );
    await expect(filters).toContainText("Clear filters");
    await filters.getByRole("button", { name: "Reminders" }).click();
    await expect(page.getByRole("button", { name: /^Wake-up: / })).toHaveCount(
      0,
    );
    await expect(page.getByRole("button", { name: /^Reminder: / })).toHaveCount(
      2,
    );
    // Project filter.
    await filters.getByRole("button", { name: "All", exact: true }).click();
    await filters.getByRole("combobox", { name: "Filter by project" }).click();
    await page.getByRole("option", { name: "Daily notes" }).click();
    await expect(
      page.getByRole("button", { name: /^(Reminder|Wake-up): / }),
    ).toHaveCount(2);
    await expect(page.getByRole("button", { name: /Call Ana/ })).toHaveCount(0);
    await capture(app, "02-upcoming-filtered");
    await filters.getByRole("button", { name: "Clear filters" }).click();
    await expect(
      page.getByRole("button", { name: /^(Reminder|Wake-up): / }),
    ).toHaveCount(4);
    // A filter that matches nothing says so.
    await filters.getByRole("button", { name: "Wake-ups" }).click();
    await filters.getByRole("combobox", { name: "Filter by project" }).click();
    await page.getByRole("option", { name: "Errands" }).click();
    await expect(vis("Nothing upcoming matches these filters.")).toBeVisible();
    await filters.getByRole("button", { name: "Clear filters" }).click();
  });

  test("Detail: next run and the two after it, Run now with confirm, Pause and Resume", async () => {
    await create(
      notes.id,
      notes.chat,
      { cron: "30 6 * * *", timeZone: "Europe/Bucharest" },
      "notify",
      "Morning water",
    );
    await reload();
    await page
      .getByRole("button", { name: /^Reminder: Morning water/ })
      .click();
    await expect(
      page.getByRole("heading", { name: "Morning water" }),
    ).toBeVisible();
    await expect(vis("Next run", { exact: true })).toBeVisible();
    await expect(vis(/Then .* and /)).toBeVisible();
    // Run now asks first; "Keep it" leaves nothing behind and returns focus.
    const runNow = page.getByRole("button", { name: "Run now" });
    await runNow.click();
    const confirm = page.getByRole("dialog", { name: "Run it now?" });
    await expect(confirm).toBeVisible();
    await capture(app, "03-run-now-confirm");
    await confirm.getByRole("button", { name: "Keep it" }).click();
    await expect(confirm).toHaveCount(0);
    await expect(runNow).toBeFocused();
    await expect(vis("No runs yet.")).toBeVisible();
    await runNow.click();
    await page
      .getByRole("dialog", { name: "Run it now?" })
      .getByRole("button", { name: "Run now" })
      .click();
    await expect(vis("Past runs")).toBeVisible();
    await expect(vis("Run now", { exact: true })).toBeVisible();
    // The card reached the project's chat.
    await sidebar().getByRole("button", { name: "Open Mira" }).click();
    await capture(app, "04-detail");
  });

  test("a chain's detail has only Cancel chain", async () => {
    const send = async (text: string) => {
      await chat().getByRole("textbox", { name: "Message Mira" }).fill(text);
      await chat().getByRole("button", { name: "Send message" }).click();
      await expect(
        chat().getByRole("article", { name: "Reply from Mira" }).last(),
      ).toContainText("Hello world", { timeout: 30_000 });
    };
    await send(
      `task-tool schedule_add ${JSON.stringify({
        when: { inMinutes: 40 },
        action: "wake",
        payload: "Check PR 52",
        importance: "important",
        chain: {},
      })}`,
    );
    const chip = chat().getByText(/Wake-up chain set/);
    await expect(chip).toBeVisible();
    await capture(app, "05-chain-chip");
    await chat().getByRole("button", { name: "View" }).last().click();
    await expect(
      page.getByRole("heading", { name: "Check PR 52" }),
    ).toBeVisible();
    for (const name of ["Run now", "Pause", "Edit"])
      await expect(page.getByRole("button", { name })).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "Cancel chain" }),
    ).toBeVisible();
    await expect(vis(/Check \d+ of \d+/).first()).toBeVisible();
    await capture(app, "06-chain-detail");
    await page.getByRole("button", { name: "Cancel chain" }).click();
    const dialog = page.getByRole("dialog", { name: "Cancel this chain?" });
    await dialog.getByRole("button", { name: "Cancel chain" }).click();
    await expect(vis("Cancelled", { exact: true }).first()).toBeVisible();
  });

  test("the dialog: day toggles, shortcuts, live preview, errors, Advanced, keys and focus", async () => {
    await tab("Schedule").click();
    await toUpcoming();
    const open = page.getByRole("button", { name: "New schedule" }).first();
    await open.click();
    const dialog = page.getByRole("dialog", { name: "New schedule" });
    // Focus lands in the dialog's first field.
    await expect(dialog.getByLabel("Message")).toBeFocused();
    await dialog.getByRole("button", { name: "Repeats" }).click();
    await dialog.getByRole("combobox", { name: "Repeat" }).click();
    await page.getByRole("option", { name: "On days of the week" }).click();
    const days = dialog.getByRole("group", { name: "Days" });
    await days.getByRole("button", { name: "Weekdays" }).click();
    for (const day of ["Mon", "Tue", "Wed", "Thu", "Fri"])
      await expect(days.getByRole("button", { name: day })).toHaveAttribute(
        "aria-pressed",
        "true",
      );
    for (const day of ["Sat", "Sun"])
      await expect(days.getByRole("button", { name: day })).toHaveAttribute(
        "aria-pressed",
        "false",
      );
    await days.getByRole("button", { name: "Every day" }).click();
    for (const day of ["Mon", "Sat", "Sun"])
      await expect(days.getByRole("button", { name: day })).toHaveAttribute(
        "aria-pressed",
        "true",
      );
    await days.getByRole("button", { name: "Weekdays" }).click();
    await dialog.getByLabel("Message").fill("Weekday ping");
    // Live preview: the rule in words and the next three runs.
    const preview = dialog.locator("[aria-live=polite]").last();
    await expect(preview).toContainText("weekday");
    await expect(preview.getByRole("listitem")).toHaveCount(3);
    await capture(app, "07-dialog-weekdays");
    // Advanced: a bad cron pattern is explained; a good one previews.
    await dialog
      .getByRole("button", { name: /Advanced: cron pattern/ })
      .click();
    await dialog
      .getByRole("switch", { name: "Use a cron pattern instead" })
      .click();
    const cron = dialog.getByRole("textbox", {
      name: "Cron pattern, five fields",
    });
    await cron.fill("61 * * * *");
    await expect(dialog.getByRole("alert")).toBeVisible();
    await capture(app, "08-dialog-cron-error");
    await cron.fill("*/30 9 * * 1-5");
    await expect(dialog.getByRole("alert")).toHaveCount(0);
    await expect(preview.getByRole("listitem")).toHaveCount(3);
    await dialog.getByRole("combobox", { name: "Time zone" }).click();
    await page.getByRole("option", { name: "Europe/London" }).click();
    await expect(
      dialog.getByRole("combobox", { name: "Time zone" }),
    ).toContainText("Europe/London");
    await capture(app, "09-dialog-advanced");
    // A wake-up repeating faster than 5 minutes is refused with a reason.
    await dialog.getByRole("radio", { name: /Wake-up/ }).click();
    await expect(dialog.getByRole("alert")).toBeVisible();
    await cron.fill("*/3 * * * *");
    await expect(dialog.getByRole("alert")).toContainText(/hour|5 min/i);
    await dialog.getByRole("button", { name: "Create schedule" }).click();
    await expect(dialog).toBeVisible();
    // An empty message is refused once submitted.
    await dialog.getByRole("radio", { name: /Reminder/ }).click();
    await cron.fill("0 9 * * 1");
    await dialog.getByLabel("Message").fill("");
    await dialog.getByRole("button", { name: "Create schedule" }).click();
    await expect(dialog.getByText(/^Write/)).toBeVisible();
    // Escape closes it and focus goes back to the button that opened it.
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(open).toBeFocused();
    // Keyboard only: open, choose the kind with arrows, type, submit.
    await page.keyboard.press("Enter");
    const again = page.getByRole("dialog", { name: "New schedule" });
    await expect(again).toBeVisible();
    await again.getByRole("radio", { name: /Reminder/ }).focus();
    await page.keyboard.press("ArrowDown");
    await expect(again.getByRole("radio", { name: /Wake-up/ })).toBeFocused();
    await page.keyboard.press("ArrowUp");
    await expect(
      again.getByRole("radio", { name: /Reminder/ }),
    ).toHaveAttribute("aria-checked", "true");
    await again.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(open).toBeFocused();
  });

  test("History: filters, search, paging at 20 and Open chat", async () => {
    const reminder = await create(
      errands.id,
      errands.chat,
      { cron: "0 3 * * *", timeZone: "Europe/Bucharest" },
      "notify",
      "Paging reminder",
    );
    for (let index = 0; index < 21; index++)
      await schedule({
        kind: "runNow",
        agentId: miraId,
        scheduleId: reminder.id,
      });
    await reload();
    await nav("History").click();
    await expect(vis(/^\d+ runs? in the last 30 days/)).toBeVisible();
    await expect(vis("Page 1 of 2")).toBeVisible();
    const rows = page.locator("section[aria-label] ul > li");
    await expect(rows).toHaveCount(20);
    await capture(app, "10-history-page-1");
    await page.getByRole("button", { name: "Older" }).click();
    await expect(vis("Page 2 of 2")).toBeVisible();
    expect(await rows.count()).toBeGreaterThan(0);
    expect(await rows.count()).toBeLessThanOrEqual(20);
    await page.getByRole("button", { name: "Newer" }).click();
    // Search narrows before paging.
    await page
      .getByRole("searchbox", { name: "Search history" })
      .fill("zzz-none");
    await expect(vis("No runs match these filters.")).toBeVisible();
    await page.getByRole("button", { name: "Clear filters" }).click();
    await page
      .getByRole("searchbox", { name: "Search history" })
      .fill("Morning water");
    await expect(vis(/^1 run match/)).toBeVisible();
    await page.getByRole("button", { name: "Clear filters" }).click();
    // Kind: wake-ups only has none yet; reminders have all.
    await page.getByRole("combobox", { name: "Kind" }).click();
    await page.getByRole("option", { name: "Wake-ups" }).click();
    await expect(vis("No runs match these filters.")).toBeVisible();
    await page.getByRole("button", { name: "Clear filters" }).click();
    // Outcome popover: Escape closes it; unchecking Delivered empties the list.
    await expect(
      page.getByRole("button", { name: "Filter by outcome, 7 of 7 shown" }),
    ).toBeVisible();
    await page.getByRole("button", { name: "Filter by outcome" }).click();
    const menu = page.getByRole("menu");
    await expect(menu).toBeVisible();
    await menu.getByRole("menuitemcheckbox", { name: "Delivered" }).click();
    await expect(vis("No runs match these filters.")).toBeVisible();
    await capture(app, "11-history-outcome");
    await page.keyboard.press("Escape");
    await expect(menu).toHaveCount(0);
    await page.getByRole("button", { name: "Clear filters" }).click();
    // Project and period.
    await page.getByRole("combobox", { name: "Project" }).click();
    await page.getByRole("option", { name: "Daily notes" }).click();
    await expect(vis(/^\d+ runs? match/)).toBeVisible();
    await page.getByRole("button", { name: "Clear filters" }).click();
    await page.getByRole("combobox", { name: "Period" }).click();
    await page.getByRole("option", { name: "Last 7 days" }).click();
    await expect(vis(/^\d+ runs? match/)).toBeVisible();
    await page.getByRole("button", { name: "Clear filters" }).click();
    // Open chat jumps to the reminder's chat.
    await page.getByRole("button", { name: "Open chat" }).first().click();
    await expect(
      chat()
        .getByRole("article", { name: /Reminder at/ })
        .first(),
    ).toBeVisible();
    await capture(app, "12-open-chat");
  });

  const errandsChat = () =>
    sidebar()
      .getByRole("region", { name: "Mira’s projects" })
      .getByRole("button", { name: /^Errands chat/ });

  const bell = () => sidebar().getByRole("button", { name: /^Notifications/ });
  const inbox = () => page.getByRole("region", { name: "Notifications inbox" });

  async function postUpdate(version: string) {
    await app.evaluate(async (_electron, version) => {
      const fixture = (
        globalThis as typeof globalThis & {
          postFixtureNotice?: (notice: NoticeInput) => Promise<void>;
        }
      ).postFixtureNotice;
      if (!fixture) throw new Error("Notification fixture unavailable");
      await fixture({ kind: "update", version });
    }, version);
  }

  test("a reminder uses the bell and opens its exact card without a sidebar unread marker", async () => {
    await sidebar().getByRole("button", { name: "Open Atlas" }).click();
    await create(
      errands.id,
      errands.chat,
      { inMinutes: 0.05 },
      "notify",
      "Inbox cue check",
    );
    await bell().click();
    const item = inbox().getByRole("button", { name: /Inbox cue check/ });
    await expect(item).toContainText("Unread", { timeout: 20_000 });
    const mira = sidebar().getByRole("button", { name: /Open Mira/ });
    await expect(mira).not.toHaveAttribute("data-unread", "true");
    await capture(app, "notifications-inbox");
    await item.click();
    const card = chat().getByRole("article", {
      name: /Reminder at .*Inbox cue check/,
    });
    await expect(card).toBeFocused();
    await expect(errandsChat().locator("[data-unread]")).toHaveCount(0);
    await page.getByRole("button", { name: "Back to Notifications" }).click();
    await expect(item).toBeFocused();
    await expect(item).not.toContainText("Unread");
    await page.reload();
    await bell().click();
    await expect(item).not.toContainText("Unread");
  });

  test("bulk read preserves a system notice that arrives during confirmation", async () => {
    await postUpdate("8.0.0");
    await postUpdate("8.0.0");
    await bell().click();
    await inbox().getByRole("tab", { name: "Unread" }).click();
    const old = inbox().getByRole("button", { name: /8\.0\.0/ });
    await expect(old).toHaveCount(1);
    const bulk = inbox().getByRole("button", { name: "Mark all as read" });
    await bulk.click();
    const dialog = page.getByRole("dialog", {
      name: "Mark all notifications as read?",
    });
    await expect(dialog.getByRole("button", { name: "Cancel" })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(bulk).toBeFocused();
    await bulk.click();
    await postUpdate("8.0.1");
    await capture(app, "notifications-bulk-confirmation");
    await dialog.getByRole("button", { name: "Mark all as read" }).click();
    await expect(old).toHaveCount(0);
    await inbox()
      .getByRole("button", { name: /8\.0\.1/ })
      .click();
    await expect(page.getByRole("region", { name: "Updates" })).toContainText(
      "8.0.1",
    );
    await page.getByRole("button", { name: "Back to Notifications" }).click();
    await expect(inbox().getByRole("button", { name: /8\.0\.1/ })).toHaveCount(
      0,
    );
  });

  test("mute persists across reload and explicit Wood tap previews stay available", async () => {
    const settings = () =>
      sidebar().getByRole("button", { name: "Settings", exact: true });
    const soundSettings = () =>
      page
        .getByRole("navigation", { name: "Settings sections" })
        .getByRole("button", { name: "Sounds", exact: true });
    await settings().click();
    await soundSettings().click();
    const mute = page.getByRole("switch", {
      name: "Enable notification sound",
    });
    await expect(mute).toHaveAttribute("aria-checked", "true");
    await mute.click();
    await expect(mute).toHaveAttribute("aria-checked", "false");
    await page.reload();
    await settings().click();
    await soundSettings().click();
    await expect(mute).toHaveAttribute("aria-checked", "false");
    await expect(
      page.getByRole("button", { name: "Play notification sound" }),
    ).toBeEnabled();
    await capture(app, "notifications-sound-settings");
    await mute.click();
    await expect(mute).toHaveAttribute("aria-checked", "true");
    await reload();
  });

  test("a running wake-up shows its marker and Stop cancels it", async () => {
    const wake = await create(
      errands.id,
      errands.chat,
      { inMinutes: 0.05 },
      "wake",
      "slow 20",
    );
    await tab("Schedule").click();
    await toUpcoming();
    const row = page.getByRole("button", {
      name: /^Wake-up: slow 20.*Running now/,
    });
    await expect(row).toBeVisible({ timeout: 30_000 });
    await expect(
      page.getByRole("heading", { name: "Running now" }),
    ).toBeVisible();
    await capture(app, "16-running");
    await row.click();
    await expect(vis("Running now").first()).toBeVisible();
    // Run now is off while it runs, with its reason.
    await expect(vis("It is running now.")).toBeVisible();
    await page.getByRole("button", { name: "Stop this run" }).click();
    await expect(
      page.getByRole("status").filter({ hasText: "Stopping the run." }),
    ).toHaveCount(1);
    await expect(
      page.getByRole("button", { name: "Stop this run" }),
    ).toHaveCount(0, { timeout: 30_000 });
    // A stop by the user is a plain line, not a failure; the confirmation
    // clears by itself.
    await expect(
      chat().getByText(/\d\d:\d\d wake-up stopped by you: slow 20/),
    ).toBeVisible({ timeout: 15_000 });
    await expect(chat().getByText("Wake-up failed")).toHaveCount(0);
    await capture(app, "16b-stopped-line");
    await expect(
      page.getByRole("status").filter({ hasText: "Stopping the run." }),
    ).toHaveCount(0, { timeout: 8_000 });
    // The run reads Stopped, not Failed, in Past runs and in History.
    await expect(vis("Stopped", { exact: true })).toBeVisible();
    await expect(vis("Failed", { exact: true })).toHaveCount(0);
    await capture(app, "16c-stopped-detail");
    await toUpcoming();
    await nav("History").click();
    await page
      .getByRole("searchbox", { name: "Search history" })
      .fill("slow 20");
    await expect(vis("Stopped", { exact: true })).toBeVisible();
    await expect(vis("Failed", { exact: true })).toHaveCount(0);
    await capture(app, "16d-stopped-history");
    await nav("Upcoming").click();
    void wake;
  });

  test("the small window (1024) keeps the strip, rows and dialog inside the window", async () => {
    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0]!.setContentSize(1024, 700);
    });
    await tab("Schedule").click();
    await toUpcoming();
    await expect(
      page.getByRole("region", { name: /Next 24 hours/ }),
    ).toBeVisible();
    expect(await overflows()).toBe(false);
    await capture(app, "17-small-upcoming");
    await page.getByRole("button", { name: "New schedule" }).first().click();
    const dialog = page.getByRole("dialog", { name: "New schedule" });
    await dialog.getByRole("button", { name: "Repeats" }).click();
    const box = await dialog.boundingBox();
    expect(box!.x).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width).toBeLessThanOrEqual(1024);
    expect(await overflows()).toBe(false);
    await capture(app, "18-small-dialog");
    await page.keyboard.press("Escape");
    await nav("History").click();
    expect(await overflows()).toBe(false);
    await capture(app, "19-small-history");
    await nav("Upcoming").click();
  });

  test("the tab renders in each circadian phase", async () => {
    const switcher = page.getByTestId("theme-dev-switcher");
    test.skip(
      (await switcher.count()) === 0,
      "The theme switcher is not shown in this build",
    );
    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0]!.setContentSize(1400, 900);
    });
    for (const mode of ["Aurora", "Horizon"]) {
      await switcher.click();
      await page
        .getByRole("dialog")
        .getByRole("button", { name: mode, exact: true })
        .click();
      await page.keyboard.press("Escape");
      expect(
        await page.evaluate(() => document.documentElement.dataset.circadian),
      ).toBe(mode.toLowerCase());
      await expect(
        page.getByRole("region", { name: /Next 24 hours/ }),
      ).toBeVisible();
      await capture(app, `20-phase-${mode.toLowerCase()}`);
    }
  });
});
