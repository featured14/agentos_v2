import {
  _electron as electron,
  expect,
  test,
  type ElectronApplication,
  type Page,
  type TestInfo,
} from "@playwright/test";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { insertTurnSql, seedChat } from "./seed-chat";
import type { MemoryActivity } from "../src/shared/memory";
import type { Shell } from "../src/shared/shell";

const coverage = { tag: ["@renderer", "@memory", "@main", "@runtimes"] };

function launch(directory: string) {
  return electron.launch({
    args: [resolve(".test-build/e2e.js"), "--agentos-e2e"],
    env: { ...process.env, AGENTOS_E2E_USER_DATA: directory },
  });
}

const shell = (page: Page) =>
  page.evaluateHandle(() => (window as unknown as { shell: Shell }).shell);

async function capture(app: ElectronApplication, info: TestInfo, name: string) {
  const png = Buffer.from(
    await app.evaluate(async ({ BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows()[0];
      if (!window) throw new Error("Electron window missing");
      await window.webContents.executeJavaScript(
        "new Promise((done) => setTimeout(() => requestAnimationFrame(() => requestAnimationFrame(done)), 300))",
      );
      const shot = await window.webContents.capturePage();
      if (shot.isEmpty()) throw new Error("Background capture is empty");
      return [...shot.toPNG()];
    }),
  );
  const path = info.outputPath(`memory-${name}.png`);
  await writeFile(path, png);
  await info.attach(name, { path, contentType: "image/png" });
  const artifacts = process.env.AGENTOS_E2E_ARTIFACT_DIR;
  const output =
    process.env.AGENTOS_SCREENSHOT_DIR ??
    (artifacts && join(artifacts, "screenshots"));
  if (output) {
    await mkdir(output, { recursive: true });
    await writeFile(join(output, `memory-${name}.png`), png);
  }
}

async function resize(app: ElectronApplication, width: number, height = 900) {
  await app.evaluate(
    ({ BrowserWindow }, [width, height]) => {
      BrowserWindow.getAllWindows()[0]!.setContentSize(width!, height!);
    },
    [width, height],
  );
}

/** Seeds two agents and their memories through the app's own IPC. */
async function seed(page: Page) {
  const api = await shell(page);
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
    const agent = async (name: string, color: "Teal" | "Violet") => {
      const result = await shell.activate({
        preset: "personal",
        color,
        persona: "",
        runtime: "codex",
        accountId: accountId!,
        model: "fixture-model",
        effort: "medium",
        fullAccess: false,
        name,
        revisionId: crypto.randomUUID(),
        folders: [],
      });
      if ("error" in result) throw new Error(result.error);
      return result.agent.id;
    };
    const mira = await agent("Mira", "Teal");
    const nico = await agent("Nico", "Violet");
    const save = async (agentId: string, args: object) => {
      const result = (await shell.memory({
        kind: "tool",
        agentId,
        name: "memory_save",
        args,
      })) as { saved: { id: string } | null };
      if (!result.saved) throw new Error("Seed save refused");
      return result.saved.id;
    };
    const preview = await save(mira, {
      title: "Preview interface changes before implementation",
      content:
        "Show a clickable HTML proposal for changes to AgentOS surfaces, then build after approval.",
      why: "A visual review catches discrepancies that a written brief cannot show.",
      kind: "decision",
    });
    const verify = await save(mira, {
      title: "Verify the UI in the running app",
      content:
        "Check the running app at a wide and a small window and capture the main states.",
      kind: "convention",
      links: [{ id: preview, type: "relates_to" }],
    });
    const motion = await save(mira, {
      title: "Keep motion brief and optional",
      content: "Animations stay short and follow the Reduce Motion setting.",
      kind: "preference",
    });
    const reporting = await save(nico, {
      title: "Reporting workspace uses a local API",
      content: "The reporting workspace talks to a local API on the loopback.",
      kind: "environment",
    });
    return { mira, nico, preview, verify, motion, reporting };
  });
}

test(
  "memory page, graph, agent memory tab and chat trace",
  coverage,
  async ({}, info) => {
    test.setTimeout(180_000);
    const directory = await mkdtemp(join(tmpdir(), "agentos-memory-"));
    let app: ElectronApplication | undefined;
    try {
      app = await launch(directory);
      let page = await app.firstWindow();
      await expect(
        page.getByRole("heading", { name: "Connect a runtime first" }),
      ).toBeVisible();
      const ids = await seed(page);
      await app.close();

      // A finished turn for Mira with its recall log (live chat is off in this
      // fixture), and a load of 1,500 linked memories in Nico's store.
      const turnId = randomUUID();
      const sentAt = Date.UTC(2026, 11, 10, 16, 36);
      const registry = new DatabaseSync(join(directory, "agentos.db"));
      try {
        registry.prepare(insertTurnSql).run(
          turnId,
          ids.mira,
          JSON.stringify({
            turnId,
            prompt:
              "How should we review the Memory design before we build it?",
            text: "Start with the clickable prototypes, then check the running app.",
            sentAt,
            repliedAt: sentAt + 1400,
            activities: [
              { id: "tool-1", kind: "Read project notes", phase: "completed" },
            ],
          }),
          seedChat(registry, ids.mira),
        );
      } finally {
        registry.close();
      }
      const miraStore = new DatabaseSync(
        join(directory, "memory", `${ids.mira}.sqlite`),
      );
      try {
        miraStore.prepare("INSERT INTO recall_log VALUES (?, ?, ?)").run(
          turnId,
          randomUUID(),
          JSON.stringify({
            query: "How should we review the Memory design before we build it?",
            candidates: [
              {
                id: ids.preview,
                score: 0.032,
                keyword: 1,
                terms: 3,
                semantic: 0.91,
              },
              {
                id: ids.verify,
                score: 0.031,
                keyword: 2,
                terms: 2,
                semantic: 0.84,
              },
              { id: ids.motion, score: 0.016, keyword: 3, terms: 1 },
            ],
            injected: [
              { id: ids.preview, rev: 1 },
              { id: ids.verify, rev: 1 },
            ],
            tokens: 264,
            latency: 82,
            prompt: "",
          }),
        );
      } finally {
        miraStore.close();
      }
      const nicoStore = new DatabaseSync(
        join(directory, "memory", `${ids.nico}.sqlite`),
      );
      try {
        const template = JSON.parse(
          String(nicoStore.prepare("SELECT data FROM memories").get()!.data),
        );
        const insert = nicoStore.prepare(
          "INSERT INTO memories(id,rev,data) VALUES(?,1,?)",
        );
        const fts = nicoStore.prepare("INSERT INTO memory_fts VALUES(?,?,?,?)");
        const load = Array.from(
          { length: 1499 },
          (_, i) => `mem-${(0x10000000 + i).toString(16)}`,
        );
        nicoStore.exec("BEGIN");
        load.forEach((id, i) => {
          const title = `Load test memory ${i + 1}`;
          const links = [
            load[(i * 7 + 3) % load.length],
            load[(i * 13 + 5) % load.length],
          ]
            .filter((target) => target !== id)
            .map((target) => ({ id: target, type: "relates_to" }));
          insert.run(
            id,
            JSON.stringify({
              ...template,
              id,
              title,
              kind: ["fact", "decision", "convention", "procedure"][i % 4],
              scope: "private",
              content: `Synthetic entry ${i + 1} for the graph load test.`,
              links,
            }),
          );
          fts.run(
            id,
            title,
            `Synthetic entry ${i + 1} for the graph load test.`,
            "",
          );
        });
        nicoStore.exec("COMMIT");
      } finally {
        nicoStore.close();
      }

      app = await launch(directory);
      page = await app.firstWindow();
      const cspErrors: string[] = [];
      page.on("console", (message) => {
        if (
          message.type() === "error" &&
          /content.security.policy/i.test(message.text())
        )
          cspErrors.push(message.text());
      });
      await page.emulateMedia({ reducedMotion: "no-preference" });
      await resize(app, 1440, 960);
      const sidebar = page.getByRole("complementary", {
        name: "AgentOS sidebar",
      });
      await expect(
        sidebar.getByRole("button", { name: "Open Mira" }),
      ).toBeVisible();

      await test.step("opens the global Memory page from the sidebar, without breadcrumbs", async () => {
        await sidebar
          .getByRole("button", { name: "Memory", exact: true })
          .click();
        await expect(
          page.getByRole("heading", { name: "Memory", level: 1 }),
        ).toBeVisible();
        await expect(
          sidebar.getByRole("button", { name: "Memory", exact: true }),
        ).toHaveAttribute("data-active", "true");
        await expect(
          page.getByRole("navigation", { name: /breadcrumb/i }),
        ).toHaveCount(0);
        const strip = page.getByRole("status", { name: "Memory activity" });
        await expect(strip).toHaveAttribute("data-activity", "quiet");
        await expect(strip).toContainText("Memory is quiet");
        const list = page.getByRole("list", { name: "Memories across agents" });
        await expect(list.getByRole("listitem")).toHaveCount(100);
        await expect(
          page.getByText("1503 memories", { exact: true }),
        ).toBeVisible();
        await page
          .getByRole("group", { name: "Filter by agent" })
          .getByRole("button", { name: "Mira" })
          .click();
        await expect(list.getByRole("listitem")).toHaveCount(3);
        await capture(app!, info, "01-library");
      });

      await test.step("filters, opens a memory with provenance and connections, and edits it", async () => {
        const list = page.getByRole("list", { name: "Memories across agents" });
        await page
          .getByRole("searchbox", { name: "Search memories" })
          .fill("running app");
        await expect(list.getByRole("listitem")).toHaveCount(1);
        await list
          .getByRole("button", { name: /Verify the UI in the running app/ })
          .click();
        const detail = page.getByRole("article", { name: "Memory detail" });
        await expect(
          detail.getByRole("heading", {
            name: "Verify the UI in the running app",
          }),
        ).toBeVisible();
        await expect(
          detail.getByRole("region", { name: "Provenance" }),
        ).toContainText("You · Direct instruction");
        await expect(
          detail.getByRole("region", { name: "Recall usage" }),
        ).toContainText("Recalled 1 time");
        await detail
          .getByRole("region", { name: "Connections" })
          .getByRole("button", { name: /Preview interface changes/ })
          .click();
        await expect(
          detail.getByRole("heading", {
            name: "Preview interface changes before implementation",
          }),
        ).toBeVisible();
        await expect(detail.getByText("Why it matters")).toBeVisible();
        await detail.getByRole("button", { name: "Pin", exact: true }).click();
        await expect(
          detail.getByText("Pinned.", { exact: true }),
        ).toBeVisible();
        await expect(
          detail.getByRole("button", { name: "Unpin" }),
        ).toBeVisible();
        // The finished save shows in the strip, then it settles back to quiet.
        const strip = page.getByRole("status", { name: "Memory activity" });
        await expect(strip).toContainText(/Updated for Mira|Memory is quiet/);
        await expect(strip).toHaveAttribute("data-activity", "quiet", {
          timeout: 6000,
        });
        await detail.getByRole("button", { name: "Edit", exact: true }).click();
        await detail
          .getByRole("textbox", { name: "Title" })
          .fill("Preview interface changes first");
        await detail.getByRole("button", { name: "Save changes" }).click();
        await expect(
          detail.getByRole("heading", {
            name: "Preview interface changes first",
          }),
        ).toBeVisible();
        await detail.getByRole("button", { name: /Revisions/ }).click();
        await expect(
          detail.getByRole("list", { name: "Revisions" }).getByRole("listitem"),
        ).toHaveCount(3);
        await page.getByRole("searchbox", { name: "Search memories" }).fill("");
        await capture(app!, info, "02-detail");
        // An agent's update while the form is open is not overwritten: the
        // save goes out against the revision the edit started from.
        await detail.getByRole("button", { name: "Edit", exact: true }).click();
        await detail
          .getByRole("textbox", { name: "Title" })
          .fill("A stale title from an old draft");
        const api = await shell(page);
        await api.evaluate(
          (shell, id) =>
            shell.memory({
              kind: "tool",
              agentId: id.mira,
              name: "memory_update",
              args: {
                id: id.preview,
                expected_rev: 3,
                patch: { content: "Updated by an agent meanwhile." },
                change_note: "Concurrent update",
              },
            }),
          ids,
        );
        // The open detail has received the agent's revision before the save.
        await expect(
          detail.getByRole("button", { name: /Revisions/ }),
        ).toContainText("v4");
        await detail.getByRole("button", { name: "Save changes" }).click();
        await expect(detail.getByRole("alert")).toHaveText(
          "This memory changed in the meantime. Reload it and try again.",
        );
        await detail.getByRole("button", { name: "Cancel" }).click();
        await expect(
          detail.getByText("Updated by an agent meanwhile."),
        ).toBeVisible();
        await expect(
          detail.getByRole("heading", {
            name: "Preview interface changes first",
          }),
        ).toBeVisible();
      });

      await test.step("animates the activity strip only while an operation runs", async () => {
        const strip = page.getByRole("status", { name: "Memory activity" });
        const event = (phase: MemoryActivity["phase"]): MemoryActivity => ({
          id: "e2e-activity",
          operation: "recall",
          phase,
          agentId: ids.mira,
          at: Date.now(),
          ...(phase === "completed" && { latency: 82, injected: 2 }),
        });
        // Engine operations finish in milliseconds here, so the test holds one
        // open by sending its start the way the host does, then its end.
        const send = (value: MemoryActivity) =>
          app!.evaluate(({ BrowserWindow }, value) => {
            BrowserWindow.getAllWindows()[0]!.webContents.send(
              "shell:memory-activity",
              value,
            );
          }, value);
        await expect(strip.locator("[style*='transform']")).toHaveCount(0);
        await send(event("started"));
        await expect(strip).toHaveAttribute("data-activity", "running");
        await expect(strip).toContainText("Recalling for Mira");
        await expect(strip.locator("span[style*='transform']")).toHaveCount(1);
        await capture(app!, info, "03-activity-running");
        await send(event("completed"));
        await expect(strip).toHaveAttribute("data-activity", "finished");
        await expect(strip).toContainText(
          "Recalled 2 memories for Mira · 82 ms",
        );
        await expect(strip.locator("span[style*='transform']")).toHaveCount(0);
        await expect(strip).toHaveAttribute("data-activity", "quiet", {
          timeout: 6000,
        });
      });

      await test.step("draws 1,500 memories as a graph that settles and stops painting", async () => {
        await page
          .getByRole("group", { name: "Filter by agent" })
          .getByRole("button", { name: "All agents" })
          .click();
        await page.getByRole("button", { name: "Graph", exact: true }).click();
        const graph = page.getByRole("region", { name: "Memory connections" });
        await expect(graph.locator("[data-graph-state]")).toHaveAttribute(
          "data-graph-state",
          "ready",
          {
            timeout: 20_000,
          },
        );
        const canvas = graph.locator("canvas");
        await expect(canvas).toBeVisible();
        await expect(
          graph.getByText("1503 memories", { exact: false }),
        ).toBeVisible();
        // No idle repaint: once the layout settles, the frame count stops.
        const frames = () => canvas.getAttribute("data-frames").then(Number);
        let last = -1;
        await expect
          .poll(
            async () => {
              const now = await frames();
              const still = now === last && now > 0;
              last = now;
              return still;
            },
            { intervals: [700], timeout: 20_000 },
          )
          .toBe(true);
        await expect(graph.getByText(/^Nico 1500$/)).toBeVisible();
        await capture(app!, info, "04-graph-1500");
        // Drag the background and zoom: painting resumes, then stops again.
        const box = (await canvas.boundingBox())!;
        await page.mouse.move(box.x + 30, box.y + 30);
        await page.mouse.down();
        await page.mouse.move(box.x + 160, box.y + 90, { steps: 6 });
        await page.mouse.up();
        await canvas.focus();
        await page.keyboard.press("+");
        await page.keyboard.press("+");
        expect(await frames()).toBeGreaterThan(last);
        await graph
          .getByRole("group", { name: "Group the graph" })
          .getByRole("button", { name: "By scope" })
          .click();
        await expect(graph.getByText(/^Private 1503$/)).toBeVisible();
        await page
          .getByRole("searchbox", { name: "Search memories" })
          .fill("reporting");
        await expect(graph.getByText(/1 matching/)).toBeVisible();
        await graph.getByRole("button", { name: "Inspect" }).click();
        await expect(
          page.getByRole("article", { name: "Memory detail" }),
        ).toBeVisible();
        await capture(app!, info, "05-graph-search");
        await page.getByRole("searchbox", { name: "Search memories" }).fill("");
        await page.getByRole("button", { name: "List", exact: true }).click();
      });

      await test.step("shows the recall log and health", async () => {
        await page.getByRole("tab", { name: "Recall log" }).click();
        const card = page.getByRole("article", { name: "Recall for one turn" });
        await expect(card).toContainText("2 injected");
        await expect(card).toContainText("82 ms");
        await expect(
          card.getByRole("region", { name: "Injected" }),
        ).toContainText("Preview interface changes first");
        await page.getByRole("tab", { name: "Health" }).click();
        await expect(
          page.getByRole("region", { name: "Counts" }),
        ).toContainText("Nico · Private");
        await capture(app!, info, "06-health");
        await page.getByRole("tab", { name: "Inbox" }).click();
        await expect(
          page.getByRole("heading", { name: "Inbox clear" }),
        ).toBeVisible();
      });

      await test.step("opens an agent with tabs under its name and its own memories only", async () => {
        await sidebar.getByRole("button", { name: "Open Mira" }).click();
        await expect(
          page.getByRole("heading", { name: "Mira", level: 1 }),
        ).toBeVisible();
        await expect(
          page.getByRole("navigation", { name: "Agent page" }),
        ).toHaveCount(0);
        const tabs = page.getByRole("tablist", { name: "Mira page" });
        await expect(tabs.getByRole("tab")).toHaveText([
          "Projects",
          "Tasks",
          "Schedule",
          "Memory",
          "Overview",
        ]);
        await tabs.getByRole("tab", { name: "Memory" }).click();
        await expect(
          page.getByRole("heading", { name: "Mira’s memory" }),
        ).toBeVisible();
        const list = page.getByRole("list", { name: "Mira’s memories" });
        await expect(list.getByRole("listitem")).toHaveCount(3);
        await expect(list).not.toContainText("Reporting workspace");
        await expect(
          page.getByRole("region", { name: "Conversation with Mira" }),
        ).toBeVisible();
        await page.getByRole("tab", { name: "Profile" }).click();
        await page.getByRole("button", { name: "Edit profile" }).click();
        await page
          .getByRole("textbox", { name: "Profile" })
          .fill("Bogdan prefers short, direct answers.");
        await page.getByRole("button", { name: "Save profile" }).click();
        await expect(page.getByText("Profile saved.")).toBeVisible();
        await expect(
          page.getByRole("article", { name: "Mira’s profile" }),
        ).toContainText("Bogdan prefers short, direct answers.");
        await page.getByRole("tab", { name: "Memories" }).click();
        await capture(app!, info, "07-agent-memory");
      });

      await test.step("shows a trace with the recalled memories before the reply", async () => {
        const chat = page.getByRole("region", {
          name: "Conversation with Mira",
        });
        await expect(chat.getByText("Memory used")).toHaveCount(0);
        const reply = chat.getByRole("article", { name: "Reply from Mira" });
        const trace = reply.getByRole("button", { name: /^Trace/ });
        await expect(trace).toContainText("2 recalled · 1 tool call · 1.4 s");
        await trace.click();
        const steps = reply.getByRole("list", { name: "Steps for this reply" });
        await expect(steps).toContainText("Recall");
        await expect(steps).toContainText("2 found");
        // Recall stays collapsed until opened.
        await expect(steps).not.toContainText(
          "Preview interface changes first",
        );
        await steps.getByRole("button", { name: /Recall/ }).click();
        await expect(steps).toContainText("Preview interface changes first");
        await expect(steps).toContainText("0.91");
        await expect(steps).toContainText(
          "Matched 3 query terms and a strong semantic match (0.91)",
        );
        await expect(steps).toContainText("Read project notes");
        await capture(app!, info, "08-trace");
        await steps
          .getByRole("button", { name: "Open full recall log" })
          .click();
        const card = page.getByRole("article", { name: "Recall for one turn" });
        await expect(card).toBeVisible();
        await expect(
          card.getByRole("button", { name: /Considered, not injected/ }),
        ).toBeVisible();
        await card.getByRole("button", { name: "View reply" }).click();
        await expect(reply).toBeFocused();
      });

      await test.step("keeps the chat beside every tab, also in a small window", async () => {
        await resize(app!, 760, 900);
        await page.getByRole("tab", { name: "Memory", exact: true }).click();
        await expect(
          page.getByRole("heading", { name: "Mira’s memory" }),
        ).toBeVisible();
        await expect(
          page.getByRole("region", { name: "Conversation with Mira" }),
        ).toBeVisible();
        await expect(
          page.getByRole("separator", { name: "Resize chat panel" }),
        ).toBeVisible();
        await capture(app!, info, "09-agent-small");
        await page.getByRole("tab", { name: "Overview", exact: true }).click();
        await expect(
          page.getByRole("region", { name: "Conversation with Mira" }),
        ).toBeVisible();
        await capture(app!, info, "10-chat-small");
      });

      await test.step("respects Reduce Motion in the graph", async () => {
        await resize(app!, 1440, 960);
        await page.emulateMedia({ reducedMotion: "reduce" });
        await sidebar
          .getByRole("button", { name: "Memory", exact: true })
          .click();
        await page.getByRole("tab", { name: "Memories" }).click();
        await page.getByRole("button", { name: "Graph", exact: true }).click();
        const graph = page.getByRole("region", { name: "Memory connections" });
        await expect(graph.locator("[data-graph-state]")).toHaveAttribute(
          "data-graph-state",
          "ready",
        );
        await expect(
          graph.getByRole("button", { name: "Pause motion" }),
        ).toHaveCount(0);
        const canvas = graph.locator("canvas");
        // The layout is settled before the first paint, so painting stops at once.
        await expect
          .poll(() => canvas.getAttribute("data-frames").then(Number))
          .toBeGreaterThan(0);
        const first = Number(await canvas.getAttribute("data-frames"));
        expect(first).toBeLessThan(10);
      });

      await test.step("moves a private memory to the scope every agent reads", async () => {
        await page.getByRole("button", { name: "List", exact: true }).click();
        await page
          .getByRole("searchbox", { name: "Search memories" })
          .fill("Keep motion brief");
        await page
          .getByRole("list", { name: "Memories across agents" })
          .getByRole("button", { name: /Keep motion brief and optional/ })
          .click();
        const detail = page.getByRole("article", { name: "Memory detail" });
        await expect(detail).toContainText("Mira · Private");
        await detail.getByRole("button", { name: "Move", exact: true }).click();
        const form = detail.getByRole("form", { name: "Move memory" });
        await expect(
          form.getByRole("combobox", { name: "Move to" }),
        ).toHaveText("Shared · Everyone");
        await expect(form).toContainText(
          "Every agent with access to “Everyone” will see it.",
        );
        await form
          .getByRole("textbox", { name: "Why move it?" })
          .fill("Every agent should know this");
        await form.getByRole("button", { name: "Move memory" }).click();
        await expect(detail).toContainText("Shared · Everyone");
        await expect(
          detail.getByRole("heading", {
            name: "Keep motion brief and optional",
          }),
        ).toBeVisible();
        await capture(app!, info, "11-moved-to-everyone");
        // The operator's own move needs no approval: no pending state, no
        // share-request card, and the Inbox stays empty.
        await expect(detail).not.toContainText(/waiting for approval/i);
        await expect(
          page.getByRole("group", { name: /^Share request:/ }),
        ).toHaveCount(0);
        await expect(
          page.getByRole("tab", { name: "Inbox", exact: true }),
        ).toBeVisible();
        // The original stays in history as obsolete, pointing at the move.
        const moved = await (
          await shell(page)
        ).evaluate(
          (shell, id) =>
            shell.memory({
              kind: "tool",
              agentId: id.mira,
              name: "memory_get",
              args: { ids: [id.motion] },
            }),
          ids,
        );
        expect(moved).toMatchObject({
          memories: [{ status: "obsolete", superseded_by: expect.any(String) }],
        });
      });

      expect(cspErrors).toEqual([]);
      await expect(page.locator("style")).toHaveCount(0);
    } finally {
      await app?.close();
      await rm(directory, { recursive: true, force: true });
    }
  },
);
