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
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { insertTurnSql, seedChat } from "./seed-chat";
import type { Shell } from "../src/shared/shell";

const coverage = {
  tag: ["@main", "@renderer", "@tasks", "@memory", "@runtimes"],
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
    return result.agent.id;
  });
}

async function capture(app: ElectronApplication, name: string) {
  const output = process.env.AGENTOS_SCREENSHOT_DIR;
  if (!output) return;
  const png = await app.evaluate(async ({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows()[0]!;
    await window.webContents.executeJavaScript(
      "document.fonts.ready.then(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))))",
    );
    return [...(await window.webContents.capturePage()).toPNG()];
  });
  await mkdir(output, { recursive: true });
  await writeFile(join(output, `fonts-${name}.png`), Buffer.from(png));
}

const family = (page: Page, selector: string) =>
  page
    .locator(selector)
    .first()
    .evaluate((element) => getComputedStyle(element).fontFamily);

test(
  "the bundled Geist, Inter and Geist Mono fonts load and apply",
  coverage,
  async () => {
    test.setTimeout(180_000);
    const directory = await mkdtemp(join(tmpdir(), "agentos-fonts-"));
    let app: ElectronApplication | undefined;
    try {
      app = await launch(directory);
      let page = await app.firstWindow();
      await expect(
        page.getByRole("heading", { name: "Connect a runtime first" }),
      ).toBeVisible();
      const agentId = await activate(page);
      await app.close();

      // A short seeded conversation, with Romanian letters and code.
      const registry = new DatabaseSync(join(directory, "agentos.db"));
      try {
        const chatId = seedChat(registry, agentId);
        const turns: [string, string][] = [
          [
            "Salut Mira! Poți verifica diacriticele: ș ț ă î â, Ștefan Țuțea?",
            'Sigur. **Ștefan Țuțea** se afișează corect: ș ț ă î â.\n\nPentru ramură folosește `feature/fonts-geist-inter`:\n\n```ts\nconst font = "Geist Mono";\n```\n\n- Geist pentru interfață\n- Inter pentru citire',
          ],
          [
            "Mulțumesc, arată bine. Mai adaugă o listă scurtă pentru mâine.",
            "Gata: 1. verificăm tabelul, 2. publicăm șablonul, 3. închidem sarcina.",
          ],
        ];
        let at = Date.UTC(2026, 11, 10, 16, 36);
        for (const [prompt, text] of turns) {
          const turnId = randomUUID();
          registry.prepare(insertTurnSql).run(
            turnId,
            agentId,
            JSON.stringify({
              turnId,
              prompt,
              text,
              sentAt: at,
              repliedAt: at + 1400,
              activities: [],
            }),
            chatId,
          );
          at += 60_000;
        }
      } finally {
        registry.close();
      }

      app = await launch(directory);
      page = await app.firstWindow();
      const violations: string[] = [];
      page.on("console", (message) => {
        if (
          message.type() === "error" &&
          /content.security.policy|font/i.test(message.text())
        )
          violations.push(message.text());
      });
      await page.emulateMedia({ reducedMotion: "reduce" });
      await app.evaluate(({ BrowserWindow }) => {
        BrowserWindow.getAllWindows()[0]!.setContentSize(1400, 860);
      });
      const sidebar = page.getByRole("complementary", {
        name: "AgentOS sidebar",
      });
      await sidebar.getByRole("button", { name: "Open Mira" }).click();
      const chat = page.getByRole("region", { name: "Conversation with Mira" });

      await page.evaluate(
        async ({ agentId }) => {
          const shell = (window as unknown as { shell: Shell }).shell;
          const list = await shell.work({ kind: "projects", agentId });
          if (!list.ok) throw new Error(list.error);
          const projectId = list.value[0]!.id;
          const add = async (
            title: string,
            priority: string,
            status: string,
          ) => {
            const made = await shell.work({
              kind: "taskCreate",
              agentId,
              draft: { projectId, title, description: "", priority, links: {} },
            } as never);
            if (!made.ok) throw new Error(made.error);
            if (status === "idea") return;
            const moved = await shell.work({
              kind: "taskUpdate",
              agentId,
              taskId: (made.value as { id: string }).id,
              patch: { status },
            } as never);
            if (!moved.ok) throw new Error(moved.error);
          };
          await add("Pregătește lista de cumpărături țară", "high", "todo");
          await add("Ajustează fontul în șablon", "medium", "in_progress");
          await add("Livrează ecranul de întâmpinare", "low", "done");
          await add("Idee: temă întunecată", "low", "idea");
          const saved = (await shell.memory({
            kind: "tool",
            agentId,
            name: "memory_save",
            args: {
              title: "Prefer ramura scurtă și mesajele clare",
              content:
                "Folosește ramuri scurte, cu prefix feature/, și mesaje de commit clare. Șablonul ținut în README arată ținta.",
              why: "Revizuirea e mai ușoară când ținta ramurii este evidentă.",
              kind: "convention",
            },
          })) as { saved: unknown };
          if (!saved.saved) throw new Error("Seed save refused");
        },
        { agentId },
      );
      await expect(chat).toContainText("Ștefan Țuțea");
      await expect(chat.locator("pre").first()).toBeVisible();

      // Fonts are loaded from the bundle.
      const fonts = await page.evaluate(async () => {
        await document.fonts.ready;
        return {
          geist: document.fonts.check("14px Geist"),
          inter: document.fonts.check("14px Inter"),
          mono: document.fonts.check('13px "Geist Mono"'),
          loaded: Array.from(document.fonts as unknown as Iterable<FontFace>)
            .filter((face) => face.status === "loaded")
            .map((face) => face.family.replace(/"/g, "")),
        };
      });
      expect(fonts.geist && fonts.inter && fonts.mono).toBe(true);
      for (const name of ["Geist", "Inter", "Geist Mono"])
        expect(fonts.loaded, `${name} face loaded`).toContain(name);

      expect(await family(page, "body")).toMatch(/^"?Geist"?,/);
      expect(await family(page, '[role="tab"]')).toMatch(/^"?Geist"?,/);
      expect(await family(page, "button")).toMatch(/^"?Geist"?,/);
      expect(
        await family(
          page,
          '[aria-label="Conversation with Mira"] div.font-read',
        ),
      ).toMatch(/^"?Inter"?,/);
      expect(await family(page, 'textarea[aria-label="Message Mira"]')).toMatch(
        /^"?Inter"?,/,
      );
      const code = chat.locator("pre").first();
      expect(
        await code.evaluate((e) => getComputedStyle(e).fontFamily),
      ).toMatch(/^"?Geist Mono"?,/);
      await capture(app, "01-chat");

      await page.getByRole("tab", { name: "Tasks", exact: true }).click();
      const lane = (name: RegExp) => page.getByRole("region", { name });
      await expect(
        lane(/^To Do/).getByRole("button", { name: /cumpărături/ }),
      ).toBeVisible();
      await expect(
        lane(/^In Progress/).getByRole("button", { name: /șablon/ }),
      ).toBeVisible();
      await capture(app, "02-board");

      await lane(/^To Do/)
        .getByRole("button", { name: /cumpărături/ })
        .click();
      const detail = page.getByRole("dialog", { name: /Pregătește lista/ });
      await expect(detail).toBeVisible();
      const branch = detail.getByLabel("Branch");
      await branch.fill("feature/fonts-geist-inter");
      await detail.getByRole("button", { name: "Save changes" }).click();
      await detail
        .getByLabel("Add comment")
        .fill("Am verificat diacriticele: ș ț ă î â — arată bine.");
      await detail.getByRole("button", { name: "Post comment" }).click();
      const comment = detail.locator('[data-activity="comment"]').first();
      await expect(comment).toContainText("diacriticele");
      expect(
        await branch.evaluate((e) => getComputedStyle(e).fontFamily),
      ).toMatch(/^"?Geist Mono"?,/);
      expect(
        await comment.evaluate((e) => {
          const text = e.querySelector("p.font-read") ?? e;
          return getComputedStyle(text).fontFamily;
        }),
      ).toMatch(/^"?Inter"?,/);
      expect(
        await detail
          .getByLabel("Add comment")
          .evaluate((e) => getComputedStyle(e).fontFamily),
      ).toMatch(/^"?Inter"?,/);
      await capture(app, "03-task-dialog");
      await detail.getByRole("button", { name: "Close dialog" }).click();

      await sidebar
        .getByRole("button", { name: "Memory", exact: true })
        .click();
      await expect(
        page.getByRole("heading", { name: "Memory", level: 1 }),
      ).toBeVisible();
      await page
        .getByRole("list", { name: "Memories across agents" })
        .getByRole("button", { name: /ramura scurtă/ })
        .click();
      const memory = page.getByRole("article", { name: "Memory detail" });
      await expect(memory).toContainText("Revizuirea e mai ușoară");
      expect(
        await memory
          .getByText("Folosește ramuri scurte")
          .evaluate((e) => getComputedStyle(e).fontFamily),
      ).toMatch(/^"?Inter"?,/);
      await capture(app, "04-memory");

      expect(violations).toEqual([]);
    } finally {
      await app?.close().catch(() => undefined);
      await rm(directory, { recursive: true, force: true });
    }
  },
);
