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

const run = promisify(execFile);
const coverage = { tag: ["@main", "@renderer", "@agent-process"] };

/** Pids of the agent hosts that are direct children of this e2e app. */
async function hostPids(app: ElectronApplication) {
  const parent = app.process().pid;
  const { stdout } = await run("ps", ["-A", "-o", "pid=,ppid=,command="]);
  return stdout
    .split("\n")
    .flatMap((line) => {
      const [pid, ppid, ...command] = line.trim().split(/\s+/);
      return Number(ppid) === parent &&
        command.join(" ").includes("agent/host.js")
        ? [Number(pid)]
        : [];
    })
    .sort();
}

const isAlive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

async function activateMira(page: Page) {
  await page.evaluate(async () => {
    const shell = (window as unknown as { shell: Shell }).shell;
    await shell.runtimeAction({ type: "add", runtime: "codex", label: "Work" });
    let accountId: string | undefined;
    for (let i = 0; i < 100 && !accountId; i++) {
      const state = await shell.runtimes();
      accountId = state.accounts.find((a) => a.status === "connected")?.id;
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
  });
}

async function expectBlockedSend(page: Page, text: string) {
  const chat = page.getByRole("region", { name: "Conversation with Mira" });
  await chat.getByRole("textbox", { name: "Message Mira" }).fill(text);
  await chat.getByRole("button", { name: "Send message" }).click();
  await expect(chat.getByRole("alert")).toContainText(
    "Live chat isn't enabled yet",
  );
}

test.describe("agent host process", coverage, () => {
  test.describe.configure({ mode: "serial" });
  let directory: string;
  let app: ElectronApplication;
  let page: Page;

  test.beforeAll(async () => {
    test.setTimeout(120_000);
    directory = await mkdtemp(join(tmpdir(), "agentos-agent-process-"));
    app = await electron.launch({
      args: [resolve(".test-build/e2e.js"), "--agentos-e2e"],
      env: { ...process.env, AGENTOS_E2E_USER_DATA: directory },
    });
    page = await app.firstWindow();
    await expect(
      page.getByRole("heading", { name: "Connect a runtime first" }),
    ).toBeVisible();
    await activateMira(page);
    await app.close();
    app = await electron.launch({
      args: [resolve(".test-build/e2e.js"), "--agentos-e2e"],
      env: { ...process.env, AGENTOS_E2E_USER_DATA: directory },
    });
    page = await app.firstWindow();
  });

  test.afterAll(async () => {
    await app?.close().catch(() => undefined);
    await rm(directory, { recursive: true, force: true });
  });

  test("runs the enabled main agent in its own host process", async () => {
    await expect.poll(() => hostPids(app)).toHaveLength(1);
    const [pid] = await hostPids(app);
    expect(isAlive(pid!)).toBe(true);
  });

  test("chat still ends in the sandbox notice through the host", async () => {
    await page.getByRole("button", { name: "Open Mira" }).click();
    await expect(
      page.getByRole("region", { name: "Conversation with Mira" }),
    ).toBeVisible();
    await expectBlockedSend(page, "hello through the host");
  });

  test("shows a restart notice when the host is killed, then restarts it on its own", async () => {
    const [before] = await hostPids(app);
    // Records every notice title the page shows, from before the kill until
    // recovery, so even a brief "Agent stopped" flash is caught.
    await page.evaluate(() => {
      const seen = new Set<string>();
      (window as unknown as { seenNotices: Set<string> }).seenNotices = seen;
      const record = () => {
        for (const text of ["Agent stopped", "Agent restarting"])
          if (document.body.innerText.includes(text)) seen.add(text);
      };
      new MutationObserver(record).observe(document.body, {
        childList: true,
        subtree: true,
        characterData: true,
      });
    });
    process.kill(before!, "SIGKILL");
    const chat = page.getByRole("region", { name: "Conversation with Mira" });
    const notice = chat.getByText("Agent restarting");
    // The supervisor restarts a killed host after a short pause.
    await expect(notice).toBeVisible();
    const output = process.env.AGENTOS_SCREENSHOT_DIR;
    if (output) {
      const png = await app.evaluate(async ({ BrowserWindow }) => {
        const shot =
          await BrowserWindow.getAllWindows()[0]!.webContents.capturePage();
        return [...shot.toPNG()];
      });
      await mkdir(output, { recursive: true });
      await writeFile(
        join(output, "agent-restart-notice.png"),
        Buffer.from(png),
      );
    }
    // Recovery is automatic: a replacement host, no "Agent stopped" state
    // and no manual restart.
    await expect
      .poll(async () => {
        const pids = await hostPids(app);
        return pids.length === 1 && pids[0] !== before;
      })
      .toBe(true);
    await expect(notice).toHaveCount(0);
    expect(
      await page.evaluate(() => [
        ...(window as unknown as { seenNotices: Set<string> }).seenNotices,
      ]),
    ).toEqual(["Agent restarting"]);
    await expect(chat.getByText("Agent stopped")).toHaveCount(0);
    await expect(
      chat.getByRole("button", { name: "Restart agent" }),
    ).toHaveCount(0);
    // A fresh conversation view: the earlier blocked send left its notice.
    await page.reload();
    await page.getByRole("button", { name: "Open Mira" }).click();
    await expect(
      page.getByRole("region", { name: "Conversation with Mira" }),
    ).toBeVisible();
    await expect(
      page
        .getByRole("region", { name: "Conversation with Mira" })
        .getByRole("alert"),
    ).toHaveCount(0);
    await expectBlockedSend(page, "hello after the restart");
  });
});
