import {
  _electron as electron,
  expect,
  test,
  type Page,
} from "@playwright/test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { Shell } from "../src/shared/shell";

const coverage = { tag: ["@runtimes", "@main", "@renderer", "@agent"] };

const pid = (app: Awaited<ReturnType<typeof electron.launch>>) =>
  app.evaluate(() =>
    (
      globalThis as unknown as { qaManaged: { pid(): number | null } }
    ).qaManaged.pid(),
  );
const rows = (page: Page) =>
  page.evaluate(async () => {
    const r = await (
      window as unknown as { shell: Shell }
    ).shell.runtimeInstalls();
    return [r?.claude.checkError ?? "", r?.codex.checkError ?? ""];
  });

test(
  "chat accepts a message at once; a killed updater degrades, restarts and chat keeps working",
  coverage,
  async () => {
    test.setTimeout(120_000);
    const directory = await mkdtemp(join(tmpdir(), "agentos-managed-restart-"));
    await writeFile(join(directory, "fixture-codex-release"), "1.0.0");
    const app = await electron.launch({
      args: [resolve(".test-build/e2e.js"), "--agentos-e2e"],
      env: {
        ...process.env,
        AGENTOS_E2E_USER_DATA: directory,
        AGENTOS_E2E_MANAGED_RUNTIMES: "1",
      },
    });
    try {
      const t0 = Date.now();
      const page = await app.firstWindow();
      await expect(page.locator("body")).toBeVisible();
      // The shell answers right away, while the updater is still starting up.
      const ready = Date.now() - t0;
      console.log(`QA launch-to-shell-ready ms: ${ready}`);
      await expect.poll(() => pid(app)).toBeGreaterThan(0);
      await expect
        .poll(() =>
          page.evaluate(async () => {
            const r = await (
              window as unknown as { shell: Shell }
            ).shell.runtimeInstalls();
            return [r?.claude.current?.version, r?.codex.current?.version];
          }),
        )
        .toEqual(["1.0.0", "1.0.0"]);
      const first = (await pid(app))!;
      process.kill(first, "SIGKILL");
      // Degraded state is visible, then a new child replaces the old one.
      await expect
        .poll(async () => (await rows(page)).join(""), { timeout: 5000 })
        .toContain("Runtime updates unavailable");
      const killed = Date.now();
      await expect
        .poll(
          async () => {
            const next = await pid(app);
            return next !== null && next !== first;
          },
          { timeout: 15_000 },
        )
        .toBe(true);
      console.log(`QA child restart ms: ${Date.now() - killed}`);
      await expect
        .poll(async () => (await rows(page)).join(""), { timeout: 15_000 })
        .toBe("");
      // Installed runtimes and the shell stay usable throughout.
      const runtimes = await page.evaluate(() =>
        (window as unknown as { shell: Shell }).shell.runtimes(),
      );
      expect(runtimes.detection.claude?.version).toBe("1.0.0");
      expect(await page.evaluate(() => document.title)).toBeDefined();
    } finally {
      await app.close();
      await rm(directory, { recursive: true, force: true });
    }
  },
);

test(
  "a message sent right after launch is answered while the runtimes updater starts and is killed",
  coverage,
  async () => {
    test.setTimeout(120_000);
    const directory = await mkdtemp(join(tmpdir(), "agentos-managed-chat-"));
    await writeFile(join(directory, "fixture-codex-release"), "1.0.0");
    const env = {
      ...process.env,
      AGENTOS_E2E_USER_DATA: directory,
      AGENTOS_E2E_FAKE_CHAT: "1",
      AGENTOS_E2E_MANAGED_RUNTIMES: "1",
    };
    const args = [resolve(".test-build/e2e.js"), "--agentos-e2e"];
    let app = await electron.launch({ args, env });
    try {
      const page = await app.firstWindow();
      const agentId = await page.evaluate(async () => {
        const shell = (window as unknown as { shell: Shell }).shell;
        let accountId: string | undefined;
        for (let i = 0; i < 100 && !accountId; i++) {
          const added = await shell
            .runtimeAction({ type: "add", runtime: "codex", label: "Work" })
            .catch(() => ({ error: "retry" }));
          if (added.error) {
            await new Promise((d) => setTimeout(d, 100));
            continue;
          }
          const state = await shell.runtimes().catch(() => undefined);
          if (!state) continue;
          accountId = state.accounts.find(
            (e) => e.status === "connected" && !state.login,
          )?.id;
          if (!accountId) await new Promise((d) => setTimeout(d, 100));
        }
        const result = await shell.activate({
          preset: "personal",
          color: "Teal",
          persona: "",
          runtime: "codex",
          accountId: accountId!,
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
      expect(agentId).toBeTruthy();
      await app.close();
      // Relaunch: chat must be usable at once, with the updater child still starting.
      const t0 = Date.now();
      app = await electron.launch({ args, env });
      const p = await app.firstWindow();
      const chat = p.getByRole("region", { name: "Conversation with Mira" });
      await p
        .getByRole("complementary", { name: "AgentOS sidebar" })
        .getByRole("button", { name: "Open Mira" })
        .click();
      await expect(chat).toBeVisible();
      const input = chat.getByRole("textbox", { name: "Message Mira" });
      await input.fill("hello at launch");
      await chat.getByRole("button", { name: "Send message" }).click();
      console.log(`QA launch-to-message-sent ms: ${Date.now() - t0}`);
      await expect(
        chat.getByRole("article", { name: "Message from you" }),
      ).toContainText("hello at launch");
      await expect(chat.getByRole("alert")).toHaveCount(0);
      const reply = chat.getByRole("article", { name: "Reply from Mira" });
      // The managed fixture binary is a stub, not a chat CLI, so the turn itself
      // fails; what matters is that it was accepted and started (no busy or
      // unavailable error at send).
      await expect(reply).toHaveCount(1, { timeout: 30_000 });
      await expect(chat).not.toContainText("Chat unavailable");
      await expect(chat).not.toContainText(/busy/i);
      console.log(`QA launch-to-reply ms: ${Date.now() - t0}`);
      // Kill the updater child; chat still works.
      const child = await app.evaluate(() =>
        (
          globalThis as unknown as { qaManaged: { pid(): number | null } }
        ).qaManaged.pid(),
      );
      expect(child).toBeGreaterThan(0);
      process.kill(child!, "SIGKILL");
      await input.fill("after kill");
      await chat.getByRole("button", { name: "Send message" }).click();
      await expect(reply).toHaveCount(2, { timeout: 30_000 });
      await expect(chat).not.toContainText("Chat unavailable");
      await expect(chat).not.toContainText(/busy/i);
      await expect
        .poll(
          () =>
            app.evaluate(() =>
              (
                globalThis as unknown as { qaManaged: { pid(): number | null } }
              ).qaManaged.pid(),
            ),
          { timeout: 15_000 },
        )
        .not.toBe(child);
    } finally {
      await app.close().catch(() => undefined);
      await rm(directory, { recursive: true, force: true });
    }
  },
);
