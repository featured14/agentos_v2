import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { agentRegistrySchema } from "../src/agent-registry/migrations";
import { taskRecallSync } from "../src/main/task-recall";
import { hostRequest } from "../src/agent/protocol";
import type { Identity } from "../src/memory/protocol";
import { Store } from "../src/memory/store";
import type { Operation } from "../src/memory/worker";
import type { TaskDetail, TaskFeed, TaskStatus } from "../src/shared/tasks";
import { migrate } from "../src/storage/migrations";
import { loadStorage } from "../src/storage/module";
import { projectsSchema, tasksSchema } from "../src/tasks/migrations";
import { loadTasks } from "../src/tasks/module";

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "agentos-task-recall-"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const who = (agentId: string, project?: string): Identity => ({
  agentId,
  turnId: randomUUID(),
  session: randomUUID(),
  model: "fake",
  runtime: "codex",
  origin: "user",
  grants: [],
  ...(project && { project }),
});

let clock = Date.parse("2026-12-01T09:00:00.000Z");
function task(
  projectId: string,
  number: number,
  title: string,
  description: string,
  status: TaskStatus = "idea",
  thread: { kind: "comment" | "wont_do_reason"; body: string }[] = [],
): TaskDetail {
  const at = ++clock;
  return {
    id: randomUUID(),
    number,
    projectId,
    title,
    description,
    status,
    priority: "medium",
    reporter: "user",
    links: {},
    originChatId: null,
    createdAt: at,
    updatedAt: at,
    closedAt: status === "done" || status === "wont_do" ? at : null,
    closedFrom: null,
    dueAt: null,
    archivedAt: null,
    projectArchivedAt: null,
    comments: thread.length,
    thread: thread.map((c) => ({
      id: randomUUID(),
      author: "user",
      createdAt: at,
      ...c,
    })),
    history: [],
  };
}

/** The items recall injected, parsed from its prompt. */
function injected(prompt: string) {
  const json = prompt.split("\n")[2];
  return json
    ? (JSON.parse(json) as {
        items: unknown[];
        tasks?: Record<string, unknown>[];
      })
    : { items: [], tasks: undefined };
}

describe("task recall index", () => {
  it("recalls a rejected idea with its reason, only in its own project and agent", async () => {
    const store = new Store(root);
    const mira = randomUUID();
    const nico = randomUUID();
    const home = randomUUID();
    const work = randomUUID();
    const rejected = task(
      home,
      3,
      "Cache full chat transcripts in the prompt",
      "Keep every transcript in each turn.",
      "wont_do",
      [{ kind: "wont_do_reason", body: "It would crowd the context window." }],
    );
    const feed: TaskFeed = {
      cursor: 2,
      projects: [
        { id: home, archived: false },
        { id: work, archived: false },
      ],
      tasks: [
        rejected,
        task(
          work,
          4,
          "Cache transcripts for the release notes",
          "Release cache transcripts.",
        ),
      ],
    };
    expect((await store.indexTasks(mira, feed)).indexed).toBe(2);

    const query = "Should we cache the chat transcripts in the prompt?";
    const recall = await store.recall(who(mira, home), query, "");
    const tasks = injected(recall.prompt).tasks;
    expect(tasks).toEqual([
      expect.objectContaining({
        task: 3,
        status: "wont_do",
        wont_do_reason: "It would crowd the context window.",
      }),
    ]);
    expect(recall.prompt).toContain("rejected for the reason given");
    expect(recall.tasks).toEqual([
      { id: rejected.id, rev: expect.any(String) },
    ]);

    // Another project of the same agent sees only its own task.
    const other = injected(
      (await store.recall(who(mira, work), query, "")).prompt,
    ).tasks;
    expect(other?.map((t) => t.task)).toEqual([4]);
    // A turn without a project, and another agent, see no task at all.
    expect(
      injected((await store.recall(who(mira), query, "")).prompt).tasks,
    ).toBeUndefined();
    expect(
      injected((await store.recall(who(nico, home), query, "")).prompt).tasks,
    ).toBeUndefined();
    // Neither do delegated or untrusted turns.
    expect(
      (await store.recall({ ...who(mira, home), delegated: true }, query, ""))
        .prompt,
    ).toBe("");
    expect(
      (
        await store.recall(
          { ...who(mira, home), origin: "untrusted" },
          query,
          "",
        )
      ).prompt,
    ).toBe("");
    store.close();
  });

  it("leaves out an archived project's tasks until it is restored, and keeps archived tasks", async () => {
    const store = new Store(root);
    const agent = randomUUID();
    const project = randomUUID();
    const done = {
      ...task(
        project,
        1,
        "Ship the planning checklist",
        "Planning checklist shipped.",
        "done",
      ),
      archivedAt: clock,
    };
    await store.indexTasks(agent, {
      cursor: ++clock,
      projects: [{ id: project, archived: true }],
      tasks: [done],
    });
    const ask = () =>
      store.recall(who(agent, project), "planning checklist status", "");
    expect(injected((await ask()).prompt).tasks).toBeUndefined();
    // Restored: an empty page still carries the project states.
    await store.indexTasks(agent, {
      cursor: ++clock,
      projects: [{ id: project, archived: false }],
      tasks: [],
    });
    expect(injected((await ask()).prompt).tasks?.map((t) => t.task)).toEqual([
      1,
    ]);
    // The kernel's own archived flag wins over a stale index.
    expect(
      injected(
        (
          await store.recall(
            { ...who(agent, project), projectArchived: true },
            "planning checklist status",
            "",
          )
        ).prompt,
      ).tasks,
    ).toBeUndefined();
    store.close();
  });

  it("injects at most two tasks, once per session until a task changes", async () => {
    const store = new Store(root);
    const agent = randomUUID();
    const project = randomUUID();
    const tasks = [1, 2, 3].map((n) =>
      task(project, n, `Deploy pipeline step ${n}`, "Deploy pipeline work."),
    );
    await store.indexTasks(agent, {
      cursor: ++clock,
      projects: [{ id: project, archived: false }],
      tasks,
    });
    const turn = who(agent, project);
    const first = await store.recall(turn, "deploy pipeline", "");
    expect(injected(first.prompt).tasks).toHaveLength(2);
    // The next turn of the session gets the one not shown yet.
    const second = await store.recall(
      { ...turn, turnId: randomUUID() },
      "deploy pipeline",
      "",
    );
    expect(injected(second.prompt).tasks).toHaveLength(1);
    // A comment changes the task, so it may be recalled again.
    const changed = {
      ...tasks[0]!,
      updatedAt: ++clock,
      thread: [
        {
          id: randomUUID(),
          author: "subagent:QA" as const,
          kind: "comment" as const,
          body: "Deploy pipeline finding: the cache step is flaky.",
          createdAt: clock,
        },
      ],
    };
    expect(
      (
        await store.indexTasks(agent, {
          cursor: ++clock,
          projects: [{ id: project, archived: false }],
          tasks: [changed, tasks[1]!],
        })
      ).indexed,
    ).toBe(1);
    const third = await store.recall(
      { ...turn, turnId: randomUUID() },
      "deploy pipeline",
      "",
    );
    expect(injected(third.prompt).tasks).toEqual([
      expect.objectContaining({
        task: 1,
        latest_comment: "Deploy pipeline finding: the cache step is flaky.",
      }),
    ]);
    store.close();
  });

  it("logs task recall through the host bus and dedupes on it", async () => {
    const store = new Store(root);
    const agent = randomUUID();
    const project = randomUUID();
    await store.indexTasks(agent, {
      cursor: ++clock,
      projects: [{ id: project, archived: false }],
      tasks: [task(project, 1, "Release train notes", "Release train notes.")],
    });
    const turn = who(agent, project);
    const first = await store.recall(
      turn,
      "release train notes",
      "",
      false,
      400,
      false,
    );
    expect(first.tasks).toHaveLength(1);
    // The agent host logs the turn's recall through the kernel.
    const request = hostRequest.parse({
      type: "memory.log",
      who: {
        agentId: turn.agentId,
        turnId: turn.turnId,
        session: turn.session,
        origin: turn.origin,
        runtime: turn.runtime,
        model: turn.model,
        grants: [],
      },
      value: first,
    });
    if (request.type !== "memory.log") throw new Error("Wrong request");
    store.log(turn, request.value);
    const next = await store.recall(
      { ...turn, turnId: randomUUID() },
      "release train notes",
      "",
    );
    expect(injected(next.prompt).tasks).toBeUndefined();
    store.close();
  });

  it("shortens a long task to fit the budget instead of dropping it", async () => {
    const store = new Store(root);
    const agent = randomUUID();
    const project = randomUUID();
    const long = (word: string) =>
      Array(150)
        .fill(word + "longword")
        .join(" ");
    await store.indexTasks(agent, {
      cursor: ++clock,
      projects: [{ id: project, archived: false }],
      tasks: [
        task(
          project,
          1,
          "Mirror every repository nightly",
          long("desc"),
          "wont_do",
          [
            { kind: "wont_do_reason", body: long("reason") },
            { kind: "comment", body: long("comment") },
          ],
        ),
      ],
    });
    const recall = await store.recall(
      who(agent, project),
      "mirror repository nightly",
      "",
    );
    const [item] = injected(recall.prompt).tasks ?? [];
    expect(item).toMatchObject({ task: 1, status: "wont_do" });
    expect(item?.wont_do_reason).toEqual(
      expect.stringContaining("reasonlongword"),
    );
    expect(item?.latest_comment).toBeUndefined();
    store.close();
  });

  it("keeps a long reason without spaces, cut to the budget", async () => {
    const store = new Store(root);
    const agent = randomUUID();
    const project = randomUUID();
    const reason = "電池の消費が大きすぎるため".repeat(40).slice(0, 500);
    await store.indexTasks(agent, {
      cursor: ++clock,
      projects: [{ id: project, archived: false }],
      tasks: [
        task(
          project,
          1,
          "Nightly mirror sync",
          "毎晩すべてのリポジトリを同期する".repeat(30),
          "wont_do",
          [{ kind: "wont_do_reason", body: reason }],
        ),
      ],
    });
    const recall = await store.recall(
      who(agent, project),
      "nightly mirror sync",
      "",
    );
    const [item] = injected(recall.prompt).tasks ?? [];
    expect(item).toMatchObject({ task: 1, status: "wont_do" });
    expect(String(item?.wont_do_reason)).toMatch(/^電池の消費が.+…$/);
    expect(recall.tokens).toBeLessThanOrEqual(700);
    store.close();
  });

  it("redacts secrets before they reach the index", async () => {
    const store = new Store(root);
    const agent = randomUUID();
    const project = randomUUID();
    await store.indexTasks(agent, {
      cursor: ++clock,
      projects: [{ id: project, archived: false }],
      tasks: [
        task(
          project,
          1,
          "Rotate the staging deploy key",
          "Staging deploy uses api_key=abc123secretvalue for now.",
        ),
      ],
    });
    const recall = await store.recall(
      who(agent, project),
      "staging deploy key rotation",
      "",
    );
    expect(recall.prompt).toContain("Rotate the staging deploy key");
    expect(recall.prompt).not.toContain("abc123secretvalue");
    store.close();
  });
});

describe("task recall sync", () => {
  const open = () =>
    loadStorage(resolve("out/storage/worker.js"), join(root, "agentos.db"));

  it("follows board writes, paging and project archive and restore", async () => {
    const storage = open();
    await storage.start();
    const store = new Store(join(root, "memory"));
    const memory = {
      call: async <T>(op: Operation): Promise<T> => {
        if (op.kind === "taskCursor") return store.taskCursor(op.agentId) as T;
        if (op.kind === "taskIndex")
          return (await store.indexTasks(op.agentId, op.feed)) as T;
        throw new Error("Unexpected memory call");
      },
    };
    try {
      const agentId = randomUUID();
      await storage.registry.create({
        author: "owner",
        reason: "initial",
        agentId,
        revisionId: randomUUID(),
        definition: { name: "Agent", kind: "main", keychainRef: randomUUID() },
      });
      const other = randomUUID();
      await storage.registry.create({
        author: "owner",
        reason: "initial",
        agentId: other,
        revisionId: randomUUID(),
        definition: { name: "Other", kind: "main", keychainRef: randomUUID() },
      });
      const sync = taskRecallSync(storage.tasks, memory);
      const tasks = sync.tasks;
      const project = await tasks({
        type: "project.create",
        agentId,
        projectId: randomUUID(),
        name: "Planning",
      });
      if ("error" in project) throw new Error(project.error);
      const now = Date.now();
      // More than one feed page of tasks.
      for (let i = 0; i < 30; i++)
        await tasks({
          type: "task.create",
          agentId,
          taskId: randomUUID(),
          actor: "user",
          reporter: "user",
          status: "idea",
          draft: {
            projectId: project.id,
            title: `Filler idea ${i}`,
            description: `marker${i}`,
            priority: "low",
            links: {},
          },
          now: now + i,
        });
      const created = await tasks({
        type: "task.create",
        agentId,
        taskId: randomUUID(),
        actor: "user",
        reporter: "user",
        status: "idea",
        draft: {
          projectId: project.id,
          title: "Nightly vector reindex",
          description: "Rebuild every embedding each night.",
          priority: "medium",
          links: {},
        },
        now: now + 100,
      });
      if ("error" in created) throw new Error(created.error);
      await tasks({
        type: "task.update",
        agentId,
        taskId: created.id,
        actor: "user",
        patch: {
          status: "wont_do",
          reason: "Too slow on battery; reindex on change instead.",
        },
        now: now + 200,
      });
      await sync.idle();
      const ask = () =>
        store.recall(
          who(agentId, project.id),
          "Could we add a nightly vector reindex job?",
          "",
        );
      expect(injected((await ask()).prompt).tasks).toEqual([
        expect.objectContaining({
          title: "Nightly vector reindex",
          wont_do_reason: "Too slow on battery; reindex on change instead.",
        }),
      ]);
      // Reopened and rejected again, stamped before the first rejection
      // (the clock went back): the reason written last is the current one.
      for (const [status, at] of [
        ["idea", now + 250],
        ["wont_do", now - 7_200_000],
      ] as const)
        await tasks({
          type: "task.update",
          agentId,
          taskId: created.id,
          actor: "user",
          patch: {
            status,
            ...(status === "wont_do" && {
              reason: "Drains the battery overnight.",
            }),
          },
          now: at,
        });
      await sync.idle();
      expect(injected((await ask()).prompt).tasks).toEqual([
        expect.objectContaining({
          wont_do_reason: "Drains the battery overnight.",
        }),
      ]);
      // Every filler idea was indexed across pages.
      expect(
        injected(
          (await store.recall(who(agentId, project.id), "filler marker29", ""))
            .prompt,
        ).tasks?.[0],
      ).toMatchObject({ title: "Filler idea 29" });
      // The other agent's store holds nothing of it.
      expect(store.taskCursor(other)).toBe(0);

      expect(
        await tasks({
          type: "project.archive",
          agentId,
          projectId: project.id,
          actor: "user",
          changes: [],
          now: now + 300,
        }),
      ).toBe(true);
      await sync.idle();
      expect(injected((await ask()).prompt).tasks).toBeUndefined();
      await tasks({
        type: "project.restore",
        agentId,
        projectId: project.id,
        now: now + 400,
      });
      await sync.idle();
      expect(injected((await ask()).prompt).tasks).toHaveLength(1);

      // A write stamped earlier than the last one (the clock went back) is
      // still indexed: the feed follows change numbers, not time.
      const [filler] = await tasks({
        type: "task.find",
        agentId,
        projectId: project.id,
        query: "marker3",
        includeArchived: false,
        limit: 1,
      });
      await tasks({
        type: "task.comment",
        agentId,
        taskId: filler!.id,
        actor: "agent",
        body: "Rollback canary finding.",
        now: now - 3_600_000,
      });
      await sync.idle();
      expect(
        injected(
          (
            await store.recall(
              who(agentId, project.id),
              "rollback canary finding",
              "",
            )
          ).prompt,
        ).tasks?.[0],
      ).toMatchObject({ latest_comment: "Rollback canary finding." });
    } finally {
      store.close();
      await storage.stop();
    }
  });

  it("catches every board up once storage is healthy, and again after archiving", async () => {
    const storage = open();
    const store = new Store(join(root, "memory"));
    const memory = {
      call: async <T>(op: Operation): Promise<T> => {
        if (op.kind === "taskCursor") return store.taskCursor(op.agentId) as T;
        if (op.kind === "taskIndex")
          return (await store.indexTasks(op.agentId, op.feed)) as T;
        throw new Error("Unexpected memory call");
      },
    };
    const sync = taskRecallSync(storage.tasks, memory);
    // Wired as the app wires it.
    const module = loadTasks(
      storage,
      () => undefined,
      () =>
        void sync.all((after, limit) => storage.registry.list(after, limit)),
    );
    // The app starts the tasks module even when storage is not up yet.
    await module.start();
    await storage.start();
    try {
      const agents = [randomUUID(), randomUUID()];
      const boards: { agentId: string; projectId: string }[] = [];
      for (const agentId of agents) {
        await storage.registry.create({
          author: "owner",
          reason: "initial",
          agentId,
          revisionId: randomUUID(),
          definition: {
            name: "Agent",
            kind: "main",
            keychainRef: randomUUID(),
          },
        });
        const project = await storage.tasks({
          type: "project.create",
          agentId,
          projectId: randomUUID(),
          name: "Planning",
        });
        if ("error" in project) throw new Error(project.error);
        boards.push({ agentId, projectId: project.id });
      }
      // Writes the sync never heard of (the board before this start).
      const write = async (
        { agentId, projectId }: (typeof boards)[number],
        title: string,
      ) => {
        const taskId = randomUUID();
        await storage.tasks({
          type: "task.create",
          agentId,
          taskId,
          actor: "user",
          reporter: "user",
          status: "idea",
          draft: {
            projectId,
            title,
            description: "",
            priority: "low",
            links: {},
          },
          now: Date.now(),
        });
        // Done two days ago: due to archive.
        await storage.tasks({
          type: "task.update",
          agentId,
          taskId,
          actor: "user",
          patch: { status: "done" },
          now: Date.now() - 2 * 86_400_000,
        });
      };
      for (const board of boards) await write(board, "Pre-existing idea");
      const lag = async () => {
        await sync.idle();
        const pending = await Promise.all(
          agents.map(
            async (agentId) =>
              (
                await storage.tasks({
                  type: "task.feed",
                  agentId,
                  after: store.taskCursor(agentId),
                  limit: 100,
                })
              ).tasks.length,
          ),
        );
        return pending.reduce((a, b) => a + b, 0);
      };
      expect(await lag()).toBeGreaterThan(0);

      // A restart of the module: its first healthy tick catches every board
      // up, including what archiving moved.
      await module.stop();
      await module.start();
      await vi.waitFor(async () => expect(await lag()).toBe(0));

      // Later archiving alone (no catch-up left) still syncs every board.
      await module.stop();
      for (const board of boards) await write(board, "Later idea");
      expect(await lag()).toBeGreaterThan(0);
      await module.start();
      await vi.waitFor(async () => expect(await lag()).toBe(0));
    } finally {
      await module.stop();
      await sync.idle();
      store.close();
      await storage.stop();
    }
  });

  it("numbers the changes of tasks saved before the upgrade", async () => {
    const path = join(root, "agentos.db");
    const agentId = randomUUID();
    const ids = [randomUUID(), randomUUID()];
    const old = new DatabaseSync(path);
    try {
      migrate(
        old,
        [
          agentRegistrySchema,
          projectsSchema,
          { ...tasksSchema, migrations: tasksSchema.migrations.slice(0, 2) },
        ],
        join(root, "storage-backups"),
      );
      old.prepare("INSERT INTO agents (id) VALUES (?)").run(agentId);
      const general = String(
        old.prepare("SELECT id FROM projects WHERE agent_id = ?").get(agentId)
          ?.id,
      );
      for (const [index, id] of ids.entries())
        old
          .prepare(
            `INSERT INTO task_items (id, agent_id, number, project_id, title, description,
              status, priority, reporter, links, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, '', 'idea', 'medium', 'user', '{}', 0, 0)`,
          )
          .run(id, agentId, index + 1, general, `Old idea ${index + 1}`);
    } finally {
      old.close();
    }
    const storage = loadStorage(resolve("out/storage/worker.js"), path);
    await storage.start();
    try {
      const first = await storage.tasks({
        type: "task.feed",
        agentId,
        after: 0,
        limit: 25,
      });
      expect(first.tasks.map((t) => t.id)).toEqual(ids);
      expect(first.cursor).toBeGreaterThan(0);
      await storage.tasks({
        type: "task.comment",
        agentId,
        taskId: ids[0]!,
        actor: "user",
        body: "Still relevant.",
        now: 0,
      });
      const next = await storage.tasks({
        type: "task.feed",
        agentId,
        after: first.cursor,
        limit: 25,
      });
      expect(next.tasks.map((t) => t.id)).toEqual([ids[0]]);
      expect(next.cursor).toBeGreaterThan(first.cursor);
      // Nothing changed since: an empty page keeps the cursor.
      expect(
        await storage.tasks({
          type: "task.feed",
          agentId,
          after: next.cursor,
          limit: 25,
        }),
      ).toMatchObject({ tasks: [], cursor: next.cursor });
    } finally {
      await storage.stop();
    }
  });
});
