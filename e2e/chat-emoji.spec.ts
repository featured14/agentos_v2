import {
  _electron as electron,
  expect,
  test,
  type Page,
  type TestInfo,
} from "@playwright/test";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { insertTurnSql, seedChat } from "./seed-chat";
import type { Shell } from "../src/shared/shell";

const coverage = { tag: ["@renderer", "@main", "@runtimes"] };

function launch(directory: string) {
  return electron.launch({
    args: [resolve(".test-build/e2e.js"), "--agentos-e2e"],
    env: { ...process.env, AGENTOS_E2E_USER_DATA: directory },
  });
}

/** One main agent with a memory store, through the app's own IPC. */
async function seed(page: Page) {
  const api = await page.evaluateHandle(
    () => (window as unknown as { shell: Shell }).shell,
  );
  return api.evaluate(async (shell) => {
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
    const agentId = result.agent.id;
    await shell.memory({
      kind: "tool",
      agentId,
      name: "memory_save",
      args: {
        title: "Review designs before building",
        content: "Show a clickable proposal first.",
        kind: "fact",
      },
    });
    return agentId;
  });
}

/** Saves a screenshot with the test output and, when set, the artifact folder. */
async function capture(page: Page, info: TestInfo, name: string) {
  const png = await page.screenshot();
  const path = info.outputPath(`chat-emoji-${name}.png`);
  await writeFile(path, png);
  await info.attach(name, { path, contentType: "image/png" });
  const artifacts = process.env.AGENTOS_E2E_ARTIFACT_DIR;
  const output =
    process.env.AGENTOS_SCREENSHOT_DIR ??
    (artifacts && join(artifacts, "screenshots"));
  if (output) {
    await mkdir(output, { recursive: true });
    await writeFile(join(output, `chat-emoji-${name}.png`), png);
  }
}

test(
  "emoji shortcodes render in sent and agent messages, not in code; composer edge cases",
  coverage,
  async ({}, info) => {
    test.setTimeout(90_000);
    const directory = await mkdtemp(join(tmpdir(), "agentos-emoji2-"));
    let app = await launch(directory);
    try {
      const first = await app.firstWindow();
      await expect(
        first.getByRole("heading", { name: "Connect a runtime first" }),
      ).toBeVisible();
      const agentId = await seed(first);
      await app.close();
      const registry = new DatabaseSync(join(directory, "agentos.db"));
      try {
        const sentAt = Date.UTC(2026, 10, 1, 9);
        const chatId = seedChat(registry, agentId);
        registry.prepare(insertTurnSql).run(
          randomUUID(),
          agentId,
          JSON.stringify({
            turnId: randomUUID(),
            prompt: "it`s :tada:",
            text: "ok",
            sentAt: sentAt - 10_000,
            repliedAt: sentAt - 8000,
            activities: [],
          }),
          chatId,
        );
        registry.prepare(insertTurnSql).run(
          randomUUID(),
          agentId,
          JSON.stringify({
            turnId: randomUUID(),
            prompt: "Party :tada: :+1: and `:tada:`",
            text: "Done :tada: :+1: :rolling_on_the_floor_laughing: :notanemoji:\n\n```\n:tada: code\n```\n\ninline `:joy:` end",
            sentAt,
            repliedAt: sentAt + 2000,
            activities: [],
          }),
          chatId,
        );
      } finally {
        registry.close();
      }
      app = await launch(directory);
      const page = await app.firstWindow();
      await page.getByRole("button", { name: "Open Mira" }).click();
      const chat = page.getByRole("region", { name: "Conversation with Mira" });
      const sent = chat.getByRole("article", { name: "Message from you" });
      // An unclosed backtick in a sent message does not block conversion.
      await expect(sent.filter({ hasText: "it`s" })).toContainText("it`s 🎉");
      const mine = sent.filter({ hasText: "Party" });
      await expect(mine).toContainText("Party 🎉 👍 and");
      await expect(mine).toContainText("`:tada:`");
      const reply = chat.getByText("Done 🎉 👍 🤣 :notanemoji:");
      await expect(reply).toBeVisible();
      const pre = chat.locator("pre");
      await expect(pre).toContainText(":tada: code");
      await expect(chat.locator("p code")).toContainText(":joy:");
      await capture(page, info, "03-04-converted-messages");

      const input = chat.getByRole("textbox", { name: "Message Mira" });
      const list = chat.getByRole("listbox", { name: "Emoji suggestions" });
      for (const [typed, out] of [
        [":D ", "😄 "],
        [";) ", "😉 "],
        [":( ", "😞 "],
        ["<3 ", "❤️ "],
        [":P ", "😛 "],
      ] as const) {
        await input.fill("");
        await input.pressSequentially(typed);
        await expect(input).toHaveValue(out);
      }
      await input.fill("");
      await input.pressSequentially("`:) ");
      await expect(input).toHaveValue("`:) ");
      await input.fill("");
      await input.pressSequentially("see https://x.io/a:) ");
      await expect(input).toHaveValue("see https://x.io/a:) ");

      await input.fill("");
      await input.pressSequentially(":r");
      await expect(list).toBeHidden();
      await input.pressSequentially("o");
      await expect(
        list.getByRole("option", { name: ":rofl:", exact: true }),
      ).toBeVisible();
      await capture(page, info, "02-popup-open");
      await input.pressSequentially("lling");
      await expect(
        list.getByRole("option", {
          name: ":rolling_on_the_floor_laughing:",
          exact: true,
        }),
      ).toBeVisible();
      await input.press("Escape");
      await expect(list).toBeHidden();
      await expect(input).toHaveValue(":rolling");
      // click picks
      await input.fill("");
      await input.pressSequentially(":tad");
      await list.getByRole("option", { name: ":tada:", exact: true }).click();
      await expect(input).toHaveValue("🎉");
      // arrows move
      await input.fill("");
      await input.pressSequentially(":ro");
      const options = list.getByRole("option");
      await expect(options.first()).toHaveAttribute("aria-selected", "true");
      await input.press("ArrowDown");
      await expect(options.nth(1)).toHaveAttribute("aria-selected", "true");
      await input.press("ArrowUp");
      await expect(options.first()).toHaveAttribute("aria-selected", "true");
      // Tab without popup keeps default (focus leaves textarea)
      await input.fill("plain");
      await expect(list).toBeHidden();
      await input.press("Tab");
      await expect(input).not.toBeFocused();
    } finally {
      await app.close().catch(() => undefined);
      await rm(directory, { recursive: true, force: true });
    }
  },
);
