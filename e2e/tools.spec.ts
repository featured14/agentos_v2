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

const coverage = { tag: ["@main", "@renderer", "@agent-process", "@tools"] };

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

/** One agent per runtime, each on a connected fixture account. */
async function activate(page: Page) {
  await page.evaluate(async () => {
    const shell = (window as unknown as { shell: Shell }).shell;
    for (const [runtime, name, color] of [
      ["codex", "Mira", "Teal"],
      ["claude", "Atlas", "Violet"],
    ] as const) {
      await shell.runtimeAction({ type: "add", runtime, label: "Work" });
      let accountId: string | undefined;
      for (let i = 0; i < 100 && !accountId; i++) {
        const state = await shell.runtimes();
        accountId = state.accounts.find(
          (a) => a.runtime === runtime && a.status === "connected",
        )?.id;
        if (!accountId) await new Promise((done) => setTimeout(done, 100));
      }
      if (!accountId) throw new Error("Fixture account did not connect");
      const result = await shell.activate({
        preset: "personal",
        color,
        persona: "",
        runtime,
        accountId,
        model: "fixture-model",
        effort: "medium",
        fullAccess: false,
        name,
        revisionId: crypto.randomUUID(),
        folders: [],
      });
      if ("error" in result) throw new Error(result.error);
    }
  });
}

async function capture(app: ElectronApplication, name: string) {
  const output = process.env.AGENTOS_SCREENSHOT_DIR;
  if (!output) return;
  const png = await app.evaluate(async ({ BrowserWindow }) => {
    const shot =
      await BrowserWindow.getAllWindows()[0]!.webContents.capturePage();
    return [...shot.toPNG()];
  });
  await mkdir(output, { recursive: true });
  await writeFile(join(output, `tools-${name}.png`), Buffer.from(png));
}

test.describe("agentos tool bridge", coverage, () => {
  test.describe.configure({ mode: "serial" });
  let directory: string;
  let app: ElectronApplication;
  let page: Page;

  test.beforeAll(async () => {
    test.setTimeout(120_000);
    directory = await mkdtemp(join(tmpdir(), "agentos-tools-"));
    app = await launch(directory);
    page = await app.firstWindow();
    await expect(
      page.getByRole("heading", { name: "Connect a runtime first" }),
    ).toBeVisible();
    await activate(page);
    await app.close();
    app = await launch(directory);
    page = await app.firstWindow();
  });

  test.afterAll(async () => {
    await app?.close().catch(() => undefined);
    await rm(directory, { recursive: true, force: true });
  });

  for (const name of ["Mira", "Atlas"])
    test(`${name}'s turn calls the core now tool and shows it in the trace`, async () => {
      await page.getByRole("button", { name: `Open ${name}` }).click();
      const chat = page.getByRole("region", {
        name: `Conversation with ${name}`,
      });
      await expect(chat).toBeVisible();
      // The fixture CLI lists the agentos tools, calls now through the
      // stdio helper and the agent process's bridge, then replies.
      await chat
        .getByRole("textbox", { name: `Message ${name}` })
        .fill("tools-contract");
      await chat.getByRole("button", { name: "Send message" }).click();
      const reply = chat.getByRole("article", { name: `Reply from ${name}` });
      await expect(reply).toContainText("Hello world", { timeout: 30_000 });
      await expect(chat.getByRole("alert")).toHaveCount(0);
      const trace = reply.getByRole("button", { name: /^Trace/ });
      await expect(trace).toContainText("2 tool calls");
      await trace.click();
      const steps = reply.getByRole("list", { name: "Steps for this reply" });
      const call = steps
        .getByRole("listitem")
        .filter({ hasText: "mcp__agentos__now" });
      await expect(call).toHaveCount(1);
      await expect(call).toContainText("Done");
      await capture(app, name.toLowerCase());
    });
});
