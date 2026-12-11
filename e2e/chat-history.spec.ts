import {
  _electron as electron,
  expect,
  test,
  type Page,
} from "@playwright/test";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { insertTurnSql, seedChat } from "./seed-chat";
import type { Shell } from "../src/shared/shell";

const coverage = { tag: ["@renderer", "@main", "@runtimes"] };
const total = 230;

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

test(
  "chat history loads newest first and scrolls back page by page",
  coverage,
  async () => {
    test.setTimeout(120_000);
    const directory = await mkdtemp(join(tmpdir(), "agentos-history-"));
    let app = await launch(directory);
    try {
      const first = await app.firstWindow();
      // Storage is ready once the first screen shows.
      await expect(
        first.getByRole("heading", { name: "Connect a runtime first" }),
      ).toBeVisible();
      const agentId = await seed(first);
      await app.close();

      // A long chat (live chat is off in this fixture), and a recall log entry
      // for an old reply, several pages back.
      const start = Date.UTC(2026, 10, 1, 9);
      const turns = Array.from({ length: total }, (_, i) => ({
        turnId: randomUUID(),
        prompt: `Question ${i}`,
        text: `Answer ${i}`,
        sentAt: start + i * 3_600_000,
        repliedAt: start + i * 3_600_000 + 2000,
        activities: [],
      }));
      const registry = new DatabaseSync(join(directory, "agentos.db"));
      try {
        const chatId = seedChat(registry, agentId);
        const insert = registry.prepare(insertTurnSql);
        registry.exec("BEGIN");
        for (const turn of turns)
          insert.run(turn.turnId, agentId, JSON.stringify(turn), chatId);
        registry.exec("COMMIT");
      } finally {
        registry.close();
      }
      const old = turns[12]!;
      const store = new DatabaseSync(
        join(directory, "memory", `${agentId}.sqlite`),
      );
      try {
        store.prepare("INSERT INTO recall_log VALUES (?, ?, ?)").run(
          old.turnId,
          randomUUID(),
          JSON.stringify({
            query: old.prompt,
            candidates: [],
            injected: [],
            tokens: 0,
            latency: 12,
            prompt: "",
          }),
        );
      } finally {
        store.close();
      }

      app = await launch(directory);
      const page = await app.firstWindow();
      await page.emulateMedia({ reducedMotion: "reduce" });
      const sidebar = page.getByRole("complementary", {
        name: "AgentOS sidebar",
      });
      await sidebar.getByRole("button", { name: "Open Mira" }).click();
      const chat = page.getByRole("region", { name: "Conversation with Mira" });
      const transcript = chat.getByRole("region", {
        name: "Conversation transcript",
      });
      const asked = chat.getByRole("article", { name: "Message from you" });

      await test.step("opens on the newest page, scrolled to the latest reply", async () => {
        await expect(chat.getByText(`Answer ${total - 1}`)).toBeInViewport();
        await expect(asked).toHaveCount(50);
        await expect(chat.getByText("Question 0", { exact: true })).toHaveCount(
          0,
        );
      });

      await test.step("loads earlier pages on scroll back without moving the reader", async () => {
        const oldest = chat.getByText(`Question ${total - 50}`, {
          exact: true,
        });
        // Scroll to the top and note where the oldest loaded turn sits,
        // in the same task, before the earlier page can arrive.
        const before = await oldest.evaluate((element) => {
          const viewport = element.closest(
            '[aria-label="Conversation transcript"]',
          )!;
          viewport.scrollTop = 0;
          viewport.dispatchEvent(new Event("scroll"));
          return element.getBoundingClientRect().top;
        });
        await expect(asked).toHaveCount(100);
        // The page added above does not push the reader's turn down.
        await expect
          .poll(() =>
            oldest.evaluate((element) => element.getBoundingClientRect().top),
          )
          .toBeCloseTo(before, -1);
        await expect(oldest).toBeInViewport();
        // Keep scrolling back to the first message.
        await expect(async () => {
          await transcript.evaluate((node) => {
            node.scrollTop = 0;
            node.dispatchEvent(new Event("scroll"));
          });
          await expect(asked).toHaveCount(total, { timeout: 1000 });
        }).toPass({ timeout: 20_000 });
        await expect(
          chat.getByText("Question 0", { exact: true }),
        ).toBeAttached();
        await expect(chat.getByText("Loading earlier messages…")).toHaveCount(
          0,
        );
      });

      await test.step("reveals an older reply from the recall log after a reopen", async () => {
        await app.close();
        app = await launch(directory);
        const again = await app.firstWindow();
        await again.emulateMedia({ reducedMotion: "reduce" });
        await again
          .getByRole("complementary", { name: "AgentOS sidebar" })
          .getByRole("button", { name: "Open Mira" })
          .click();
        const panel = again.getByRole("region", {
          name: "Conversation with Mira",
        });
        await expect(
          panel.getByRole("article", { name: "Message from you" }),
        ).toHaveCount(50);
        await again.getByRole("tab", { name: "Memory" }).click();
        await again.getByRole("tab", { name: "Recall log" }).click();
        await again
          .getByRole("article", { name: "Recall for one turn" })
          .getByRole("button", { name: "View reply" })
          .click();
        const reply = panel.locator(`[data-turn-id="${old.turnId}"]`);
        await expect(reply).toBeFocused();
        await expect(reply).toBeInViewport();
        await expect(reply).toContainText(old.text);
      });
    } finally {
      await app.close().catch(() => undefined);
      await rm(directory, { recursive: true, force: true });
    }
  },
);

test(
  "a short chat shows no loading row and a blocked send leaves the transcript alone",
  coverage,
  async () => {
    test.setTimeout(90_000);
    const directory = await mkdtemp(join(tmpdir(), "agentos-history-short-"));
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
        const chatId = seedChat(registry, agentId);
        const insert = registry.prepare(insertTurnSql);
        for (let i = 0; i < 12; i++) {
          const sentAt = Date.UTC(2026, 10, 1, 9) + i * 3_600_000;
          insert.run(
            randomUUID(),
            agentId,
            JSON.stringify({
              turnId: randomUUID(),
              prompt: `Short question ${i}`,
              text: `Short answer ${i}`,
              sentAt,
              repliedAt: sentAt + 2000,
              activities: [],
            }),
            chatId,
          );
        }
      } finally {
        registry.close();
      }
      app = await launch(directory);
      const page = await app.firstWindow();
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page
        .getByRole("complementary", { name: "AgentOS sidebar" })
        .getByRole("button", { name: "Open Mira" })
        .click();
      const chat = page.getByRole("region", { name: "Conversation with Mira" });
      const asked = chat.getByRole("article", { name: "Message from you" });
      await expect(asked).toHaveCount(12);
      await expect(chat.getByText("Short answer 11")).toBeInViewport();
      await expect(chat.getByText("Loading earlier messages…")).toHaveCount(0);
      await expect(
        chat.getByText("Earlier messages could not be loaded"),
      ).toHaveCount(0);
      await chat
        .getByRole("textbox", { name: "Message Mira" })
        .fill("hello after scrolling");
      await chat.getByRole("button", { name: "Send message" }).click();
      await expect(chat.getByRole("alert")).toContainText(
        "Live chat isn't enabled yet",
      );
      await expect(asked).toHaveCount(12);
      await expect(chat.getByText("Loading earlier messages…")).toHaveCount(0);
    } finally {
      await app.close().catch(() => undefined);
      await rm(directory, { recursive: true, force: true });
    }
  },
);

test(
  "the chat composer converts and suggests Slack emoji",
  coverage,
  async ({}, info) => {
    const directory = await mkdtemp(join(tmpdir(), "agentos-emoji-"));
    let app = await launch(directory);
    try {
      const first = await app.firstWindow();
      await expect(
        first.getByRole("heading", { name: "Connect a runtime first" }),
      ).toBeVisible();
      await seed(first);
      await app.close();

      app = await launch(directory);
      const page = await app.firstWindow();
      await page.getByRole("button", { name: "Open Mira" }).click();
      const chat = page.getByRole("region", { name: "Conversation with Mira" });
      const input = chat.getByRole("textbox", { name: "Message Mira" });
      const suggestions = chat.getByRole("listbox", {
        name: "Emoji suggestions",
      });
      await input.pressSequentially(":) ");
      await expect(input).toHaveValue("🙂 ");
      await input.press("ControlOrMeta+z");
      await expect(input).toHaveValue(":) ");

      await input.fill("");
      await input.pressSequentially(":ro");
      const option = suggestions.getByRole("option", {
        name: ":rofl:",
        exact: true,
      });
      await expect(option).toBeVisible();
      await page.screenshot({ path: info.outputPath("chat-emoji-popup.png") });
      await input.press("ArrowDown");
      await expect(option).toHaveAttribute("aria-selected", "true");
      await input.press("Tab");
      await expect(input).toHaveValue("🤣");
      await expect(input).toBeFocused();
      await expect(suggestions).toBeHidden();

      await input.fill("");
      await input.pressSequentially(":tad");
      await expect(suggestions).toBeVisible();
      await input.press("Enter");
      await expect(input).toHaveValue("🎉");
      await expect(
        chat.getByRole("article", { name: "Message from you" }),
      ).toHaveCount(0);

      await input.fill("");
      await input.pressSequentially(":tada:");
      await expect(input).toHaveValue("🎉");
    } finally {
      await app.close().catch(() => undefined);
      await rm(directory, { recursive: true, force: true });
    }
  },
);
