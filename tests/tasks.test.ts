import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { agentRegistrySchema } from "../src/agent-registry/migrations";
import { agentServices } from "../src/main/agent-services";
import { runtimeSchema } from "../src/runtimes/migrations";
import type { SavedChatTurn } from "../src/shared/chat";
import {
  archiveAfterMs,
  defaultArchiveStatuses,
  type TaskDetail,
  type TaskDraft,
} from "../src/shared/tasks";
import { migrate } from "../src/storage/migrations";
import { loadStorage } from "../src/storage/module";

let root: string;
let path: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "agentos-tasks-"));
  path = join(root, "agentos.db");
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

type Storage = ReturnType<typeof open>;
const open = () => loadStorage(resolve("out/storage/worker.js"), path);
const hour = 3_600_000;
const t0 = Date.parse("2026-12-01T09:00:00.000Z");

async function withStorage<T>(run: (storage: Storage) => Promise<T>) {
  const storage = open();
  await storage.start();
  try {
    return await run(storage);
  } finally {
    await storage.stop();
  }
}

async function addAgent(storage: Storage) {
  const agentId = randomUUID();
  await storage.registry.create({
    author: "owner",
    reason: "initial",
    agentId,
    revisionId: randomUUID(),
    definition: { name: "Agent", kind: "main", keychainRef: randomUUID() },
  });
  const [general] = await storage.tasks({ type: "project.list", agentId });
  return { agentId, general: general!.id };
}

/** The value of a reply that may carry a broken rule. */
function ok<T>(value: T | { error: string }): T {
  if (value && typeof value === "object" && "error" in value)
    throw new Error(value.error);
  return value as T;
}
function rule(value: unknown) {
  expect(value).toMatchObject({ error: expect.any(String) });
  return (value as { error: string }).error;
}

async function addProject(storage: Storage, agentId: string, name: string) {
  return ok(
    await storage.tasks({
      type: "project.create",
      agentId,
      projectId: randomUUID(),
      name,
    }),
  ).id;
}

async function addTask(
  storage: Storage,
  agentId: string,
  projectId: string,
  draft: Partial<TaskDraft> = {},
  options: { actor?: "user" | "agent"; status?: "idea" | "todo" } = {},
) {
  return ok(
    await storage.tasks({
      type: "task.create",
      agentId,
      taskId: randomUUID(),
      actor: options.actor ?? "user",
      reporter: options.actor ?? "user",
      status: options.status ?? "idea",
      draft: {
        projectId,
        title: "A task",
        description: "",
        priority: "medium",
        links: {},
        ...draft,
      },
      now: t0,
    }),
  );
}

const update = (
  storage: Storage,
  agentId: string,
  taskId: string,
  patch: Record<string, unknown>,
  options: { actor?: "user" | "agent"; now?: number; projectId?: string } = {},
) =>
  storage.tasks({
    type: "task.update",
    agentId,
    taskId,
    actor: options.actor ?? "user",
    patch,
    now: options.now ?? t0,
    ...(options.projectId && { projectId: options.projectId }),
  });

/** Moves a task to To Do (as the agent) and then to `status`. */
async function move(
  storage: Storage,
  agentId: string,
  taskId: string,
  status: "todo" | "in_progress" | "done" | "wont_do",
  now = t0,
) {
  ok(
    await update(
      storage,
      agentId,
      taskId,
      { status: "todo" },
      { actor: "agent", now },
    ),
  );
  if (status === "todo") return;
  ok(
    await update(
      storage,
      agentId,
      taskId,
      { status, ...(status === "wont_do" && { reason: "Not needed" }) },
      { now },
    ),
  );
}

const get = async (storage: Storage, agentId: string, taskId: string) =>
  (await storage.tasks({ type: "task.get", agentId, taskId }))!;

describe("projects", () => {
  it("gives every new agent a permanent General project and refuses duplicates", async () => {
    await withStorage(async (storage) => {
      const { agentId, general } = await addAgent(storage);
      expect(await storage.tasks({ type: "project.list", agentId })).toEqual([
        {
          id: general,
          name: "General",
          general: true,
          createdAt: expect.any(Number),
          archivedAt: null,
        },
      ]);
      rule(
        await storage.tasks({
          type: "project.archive",
          agentId,
          projectId: general,
          actor: "user",
          changes: [],
          now: t0,
        }),
      );
      await addProject(storage, agentId, "Home planning");
      expect(
        rule(
          await storage.tasks({
            type: "project.create",
            agentId,
            projectId: randomUUID(),
            name: "  home PLANNING ",
          }),
        ),
      ).toMatch(/already exists/);
      // The same name on another agent is a separate project.
      const other = await addAgent(storage);
      await addProject(storage, other.agentId, "Home planning");
    });
    const db = new DatabaseSync(path);
    try {
      expect(() => db.exec("DELETE FROM projects")).toThrow(
        "Projects cannot be deleted",
      );
      expect(() =>
        db.exec("UPDATE projects SET archived_at = 1 WHERE general = 1"),
      ).toThrow();
    } finally {
      db.close();
    }
  });

  it("moves an existing single chat into General when migrating an old database", async () => {
    const agentId = randomUUID();
    const sessionId = randomUUID();
    const turns = [1, 2, 3].map((i) => ({
      turnId: randomUUID(),
      prompt: `Question ${i}`,
      text: `Answer ${i}`,
      sentAt: t0 + i,
      repliedAt: t0 + i + 1,
      activities: [],
    }));
    const old = new DatabaseSync(path);
    try {
      migrate(
        old,
        [
          agentRegistrySchema,
          {
            ...runtimeSchema,
            dependencies: ["agent_registry"],
            migrations: runtimeSchema.migrations.slice(0, 4),
          },
        ],
        join(root, "storage-backups"),
      );
      old.prepare("INSERT INTO agents (id) VALUES (?)").run(agentId);
      // Rowids out of insertion order are kept: they are the page cursor.
      for (const [index, turn] of turns.entries())
        old
          .prepare(
            "INSERT INTO runtime_chat_turns (rowid, turn_id, agent_id, data) VALUES (?, ?, ?, ?)",
          )
          .run(10 + index * 10, turn.turnId, agentId, JSON.stringify(turn));
      old
        .prepare("INSERT INTO runtime_chat_sessions VALUES (?, ?, ?)")
        .run(agentId, "binding", sessionId);
    } finally {
      old.close();
    }
    await withStorage(async (storage) => {
      const [general] = await storage.tasks({ type: "project.list", agentId });
      expect(general).toMatchObject({ name: "General", general: true });
      const chats = await storage.chats.list(agentId);
      expect(chats).toEqual([
        expect.objectContaining({
          projectId: general!.id,
          title: "Earlier chat",
        }),
      ]);
      const chatId = chats[0]!.id;
      expect(
        (await storage.chatPage(agentId, chatId, { limit: 50 })).turns,
      ).toEqual(turns);
      const older = await storage.chatPage(agentId, chatId, {
        limit: 50,
        before: 20,
      });
      expect(older.turns).toEqual([turns[0]]);
      expect(await storage.chatSession(agentId, chatId, "binding")).toBe(
        sessionId,
      );
    });
  });
});

describe("chats", () => {
  it("titles a chat from its first message without private text, and finds a turn's chat", async () => {
    await withStorage(async (storage) => {
      const { agentId, general } = await addAgent(storage);
      const chatId = randomUUID();
      ok(await storage.chats.create(agentId, chatId, general));
      const turnId = randomUUID();
      await storage.runtimes.write({
        type: "runtime.chat.record",
        agentId,
        chatId,
        turn: {
          turnId,
          prompt: "Token <private>hunter2-secret</private> rotation plan",
          text: "Done",
          sentAt: t0,
          repliedAt: t0 + 1,
          activities: [],
        },
      });
      const [chat] = await storage.chats.list(agentId);
      expect(chat!.title).not.toContain("hunter2");
      expect(chat!.title).toContain("rotation plan");
      expect(await storage.chats.ofTurn(agentId, turnId)).toBe(chatId);
      const other = await addAgent(storage);
      expect(await storage.chats.ofTurn(other.agentId, turnId)).toBeNull();
    });
  });
});

describe("task rules", () => {
  it("starts user work as an Idea that only the agent's tools must promote", async () => {
    await withStorage(async (storage) => {
      const { agentId, general } = await addAgent(storage);
      rule(
        await storage.tasks({
          type: "task.create",
          agentId,
          taskId: randomUUID(),
          actor: "user",
          reporter: "user",
          status: "todo",
          draft: {
            projectId: general,
            title: "Skip the queue",
            description: "",
            priority: "high",
            links: {},
          },
          now: t0,
        }),
      );
      const idea = await addTask(storage, agentId, general, {
        title: "Recall sources",
        links: { branch: "feature/x", pr: "", artifacts: ["", "a.md"] },
      });
      expect(idea).toMatchObject({
        number: 1,
        status: "idea",
        reporter: "user",
        links: { branch: "feature/x", artifacts: ["a.md"] },
      });
      // The agent does not skip To Do.
      for (const status of ["in_progress", "done"])
        rule(
          await update(
            storage,
            agentId,
            idea.id,
            { status },
            { actor: "agent" },
          ),
        );
      expect(
        ok(
          await update(
            storage,
            agentId,
            idea.id,
            { status: "todo" },
            { actor: "agent" },
          ),
        ).status,
      ).toBe("todo");
      // Once promoted, the agent never returns it to Idea.
      rule(
        await update(
          storage,
          agentId,
          idea.id,
          { status: "idea" },
          { actor: "agent" },
        ),
      );
      const agentTodo = await addTask(
        storage,
        agentId,
        general,
        {},
        { actor: "agent", status: "todo" },
      );
      expect(agentTodo).toMatchObject({
        number: 2,
        status: "todo",
        reporter: "agent",
      });
    });
  });

  it("needs a reason for Won't Do and stores it as a comment in the same write", async () => {
    await withStorage(async (storage) => {
      const { agentId, general } = await addAgent(storage);
      const idea = await addTask(storage, agentId, general);
      expect(
        rule(await update(storage, agentId, idea.id, { status: "wont_do" })),
      ).toMatch(/reason/);
      expect((await get(storage, agentId, idea.id)).status).toBe("idea");
      const closed = ok(
        await update(storage, agentId, idea.id, {
          status: "wont_do",
          reason: "Would crowd the context window",
        }),
      );
      expect(closed).toMatchObject({
        status: "wont_do",
        closedAt: t0,
        closedFrom: "idea",
        dueAt: t0 + archiveAfterMs,
        comments: 1,
        thread: [
          expect.objectContaining({
            author: "user",
            kind: "wont_do_reason",
            body: "Would crowd the context window",
          }),
        ],
      });
      // Closed straight from Idea: it reopens as an Idea only.
      rule(
        await update(
          storage,
          agentId,
          idea.id,
          { status: "todo" },
          { actor: "agent" },
        ),
      );
      const reopened = ok(
        await update(
          storage,
          agentId,
          idea.id,
          { status: "idea" },
          { actor: "agent" },
        ),
      );
      expect(reopened).toMatchObject({
        status: "idea",
        closedAt: null,
        dueAt: null,
      });
    });
  });

  it("lets the user move any task to any status and records every change", async () => {
    await withStorage(async (storage) => {
      const { agentId, general } = await addAgent(storage);
      const idea = await addTask(storage, agentId, general);
      expect(idea.history).toEqual([]);
      const path: [string, number][] = [
        ["in_progress", t0 + 1],
        ["idea", t0 + 2],
        ["done", t0 + 3],
        ["todo", t0 + 4],
      ];
      for (const [status, now] of path)
        expect(
          ok(await update(storage, agentId, idea.id, { status }, { now }))
            .status,
        ).toBe(status);
      const closed = ok(
        await update(
          storage,
          agentId,
          idea.id,
          { status: "wont_do", reason: "Covered elsewhere" },
          { actor: "agent", now: t0 + 5 },
        ),
      );
      expect(closed.history).toEqual([
        expect.objectContaining({
          from: "idea",
          to: "in_progress",
          actor: "user",
          reason: null,
          createdAt: t0 + 1,
        }),
        expect.objectContaining({
          from: "in_progress",
          to: "idea",
          createdAt: t0 + 2,
        }),
        expect.objectContaining({
          from: "idea",
          to: "done",
          createdAt: t0 + 3,
        }),
        expect.objectContaining({
          from: "done",
          to: "todo",
          createdAt: t0 + 4,
        }),
        expect.objectContaining({
          from: "todo",
          to: "wont_do",
          actor: "agent",
          reason: "Covered elsewhere",
          createdAt: t0 + 5,
        }),
      ]);
      // A refused change and an edit without a status change record nothing.
      ok(await update(storage, agentId, idea.id, { title: "Renamed" }));
      expect((await get(storage, agentId, idea.id)).history).toHaveLength(5);
    });
  });

  it("lets the user change an archived task's status, reopening it out of the archive", async () => {
    await withStorage(async (storage) => {
      const { agentId, general } = await addAgent(storage);
      const done = await addTask(storage, agentId, general);
      await move(storage, agentId, done.id, "done", t0);
      await storage.tasks({
        type: "task.archiveDue",
        now: t0 + archiveAfterMs,
      });
      // Only the status, and only by the user.
      rule(
        await update(storage, agentId, done.id, { status: "todo", title: "X" }),
      );
      rule(
        await update(
          storage,
          agentId,
          done.id,
          { status: "in_progress" },
          { actor: "agent" },
        ),
      );
      // Between Done and Won't Do it stays archived, with no timer.
      expect(
        ok(
          await update(
            storage,
            agentId,
            done.id,
            { status: "wont_do", reason: "Superseded" },
            { now: t0 + archiveAfterMs + 1 },
          ),
        ),
      ).toMatchObject({
        status: "wont_do",
        archivedAt: t0 + archiveAfterMs,
        dueAt: null,
      });
      const reopened = ok(
        await update(
          storage,
          agentId,
          done.id,
          { status: "in_progress" },
          { now: t0 + archiveAfterMs + 2 },
        ),
      );
      expect(reopened).toMatchObject({
        status: "in_progress",
        archivedAt: null,
        closedAt: null,
        dueAt: null,
      });
      expect(reopened.history.map((change) => change.to)).toEqual([
        "todo",
        "done",
        "wont_do",
        "in_progress",
      ]);
      const board = await storage.tasks({
        type: "task.board",
        agentId,
        filters: {},
      });
      expect(board.map((task) => task.id)).toEqual([done.id]);
    });
  });

  it("keeps a task's project and owner for life", async () => {
    let taskId = "";
    let other = "";
    await withStorage(async (storage) => {
      const { agentId, general } = await addAgent(storage);
      other = await addProject(storage, agentId, "Other");
      taskId = (await addTask(storage, agentId, general)).id;
    });
    const db = new DatabaseSync(path);
    try {
      expect(() =>
        db
          .prepare("UPDATE task_items SET project_id = ? WHERE id = ?")
          .run(other, taskId),
      ).toThrow("A task keeps its owner and project");
      expect(() =>
        db.prepare("DELETE FROM task_items WHERE id = ?").run(taskId),
      ).toThrow("Tasks cannot be deleted");
    } finally {
      db.close();
    }
  });

  it("archives Done and Won't Do after 24 hours, catching up at once, and keeps them read-only", async () => {
    await withStorage(async (storage) => {
      const { agentId, general } = await addAgent(storage);
      const done = await addTask(storage, agentId, general, {
        title: "Done one",
      });
      const rejected = await addTask(storage, agentId, general, {
        title: "Rejected",
      });
      const later = await addTask(storage, agentId, general, {
        title: "Later",
      });
      await addTask(storage, agentId, general, { title: "Open" });
      await move(storage, agentId, done.id, "done", t0);
      await move(storage, agentId, rejected.id, "wont_do", t0 + hour);
      await move(storage, agentId, later.id, "done", t0 + 10 * hour);

      const archive = (now: number) =>
        storage.tasks({ type: "task.archiveDue", now });
      expect(await archive(t0 + archiveAfterMs - 1)).toBe(0);
      // Asleep for a day and a half: both due tasks archive on wake-up,
      // dated when they were due.
      expect(await archive(t0 + archiveAfterMs + 2 * hour)).toBe(2);
      expect(await get(storage, agentId, done.id)).toMatchObject({
        archivedAt: t0 + archiveAfterMs,
      });
      expect((await get(storage, agentId, later.id)).archivedAt).toBeNull();
      const board = await storage.tasks({
        type: "task.board",
        agentId,
        filters: {},
      });
      expect(board.map((task) => task.title).sort()).toEqual(["Later", "Open"]);
      rule(await update(storage, agentId, done.id, { title: "Edited" }));
      rule(
        await storage.tasks({
          type: "task.comment",
          agentId,
          taskId: rejected.id,
          actor: "user",
          body: "Late note",
          now: t0,
        }),
      );
    });
  });
});

describe("archiving a project", () => {
  async function setup(storage: Storage) {
    const { agentId } = await addAgent(storage);
    const projectId = await addProject(storage, agentId, "Home planning");
    const idea = await addTask(storage, agentId, projectId, { title: "Idea" });
    const todo = await addTask(storage, agentId, projectId, { title: "Todo" });
    const progress = await addTask(storage, agentId, projectId, {
      title: "Progress",
    });
    const done = await addTask(storage, agentId, projectId, { title: "Done" });
    await move(storage, agentId, todo.id, "todo");
    await move(storage, agentId, progress.id, "in_progress");
    await move(storage, agentId, done.id, "done", t0);
    return { agentId, projectId, idea, todo, progress, done };
  }
  const archive = (
    storage: Storage,
    agentId: string,
    projectId: string,
    changes: { taskId: string; from: string; to: string; reason?: string }[],
    now: number,
  ) =>
    storage.tasks({
      type: "project.archive",
      agentId,
      projectId,
      actor: "user",
      changes: changes as never,
      now,
    });

  it("applies only changed statuses, pauses timers and resumes them on restore", async () => {
    await withStorage(async (storage) => {
      const { agentId, projectId, idea, todo, progress, done } =
        await setup(storage);
      const at = t0 + 6 * hour;
      ok(
        await archive(
          storage,
          agentId,
          projectId,
          [
            { taskId: todo.id, from: "todo", to: "done" },
            { taskId: idea.id, from: "idea", to: "wont_do" },
          ],
          at,
        ),
      );
      expect(await get(storage, agentId, progress.id)).toMatchObject({
        status: "in_progress",
        projectArchivedAt: at,
      });
      // No reason given: the sweep does not ask for one.
      expect(await get(storage, agentId, idea.id)).toMatchObject({
        status: "wont_do",
        comments: 0,
        dueAt: null,
        history: [
          expect.objectContaining({
            from: "idea",
            to: "wont_do",
            actor: "user",
            reason: null,
            createdAt: at,
          }),
        ],
      });
      rule(await update(storage, agentId, idea.id, { status: "idea" }));
      const raw = new DatabaseSync(path, { readOnly: true });
      try {
        const paused = (id: string) =>
          raw
            .prepare("SELECT paused_ms, due_at FROM task_items WHERE id = ?")
            .get(id);
        expect(paused(done.id)).toEqual({
          paused_ms: archiveAfterMs - 6 * hour,
          due_at: null,
        });
        expect(paused(todo.id)).toEqual({
          paused_ms: archiveAfterMs,
          due_at: null,
        });
      } finally {
        raw.close();
      }
      // Paused: nothing archives while the project is archived.
      expect(
        await storage.tasks({
          type: "task.archiveDue",
          now: at + 10 * archiveAfterMs,
        }),
      ).toBe(0);
      const board = await storage.tasks({
        type: "task.board",
        agentId,
        filters: {},
      });
      expect(board).toEqual([]);
      rule(await update(storage, agentId, progress.id, { title: "x" }));

      const restoredAt = at + 5 * archiveAfterMs;
      ok(
        await storage.tasks({
          type: "project.restore",
          agentId,
          projectId,
          now: restoredAt,
        }),
      );
      expect((await get(storage, agentId, done.id)).dueAt).toBe(
        restoredAt + archiveAfterMs - 6 * hour,
      );
      // Closed in the sweep: a fresh 24 hours after restore.
      expect((await get(storage, agentId, todo.id)).dueAt).toBe(
        restoredAt + archiveAfterMs,
      );
      expect((await get(storage, agentId, progress.id)).status).toBe(
        "in_progress",
      );
      expect(
        (
          await storage.tasks({
            type: "task.board",
            agentId,
            filters: { projectId },
          })
        ).map((task) => task.title),
      ).toHaveLength(4);
    });
  });

  it("refuses a change to a task that moved meanwhile and changes nothing", async () => {
    await withStorage(async (storage) => {
      const { agentId, projectId, idea, todo } = await setup(storage);
      expect(
        rule(
          await archive(
            storage,
            agentId,
            projectId,
            [
              { taskId: idea.id, from: "idea", to: "wont_do", reason: "No" },
              { taskId: todo.id, from: "in_progress", to: "done" },
            ],
            t0,
          ),
        ),
      ).toMatch(/changed/);
      expect(await get(storage, agentId, idea.id)).toMatchObject({
        status: "idea",
        comments: 0,
        projectArchivedAt: null,
      });
      // A reason, when given, is saved as an attributed comment.
      ok(
        await archive(
          storage,
          agentId,
          projectId,
          [{ taskId: idea.id, from: "idea", to: "wont_do", reason: "No time" }],
          t0,
        ),
      );
      expect((await get(storage, agentId, idea.id)).thread).toEqual([
        expect.objectContaining({
          author: "user",
          kind: "wont_do_reason",
          body: "No time",
        }),
      ]);
    });
  });
});

describe("the task archive", () => {
  it("filters before paging, with archived projects shown by default", async () => {
    await withStorage(async (storage) => {
      const { agentId, general } = await addAgent(storage);
      const old = await addProject(storage, agentId, "v1 pilot");
      for (let i = 0; i < 25; i++)
        await addTask(storage, agentId, old, {
          title: `Pilot ${i}`,
          priority: i < 10 ? "high" : "low",
        });
      const closed = await addTask(storage, agentId, old, {
        title: "Pilot done",
      });
      await move(storage, agentId, closed.id, "done");
      ok(
        await storage.tasks({
          type: "project.archive",
          agentId,
          projectId: old,
          actor: "user",
          changes: [],
          now: t0 + hour,
        }),
      );
      const active = await addTask(storage, agentId, general, {
        title: "Active done",
        description: "Kept for search",
      });
      await move(storage, agentId, active.id, "done");
      const rejected = await addTask(storage, agentId, general, {
        title: "Board split",
      });
      ok(
        await update(storage, agentId, rejected.id, {
          status: "wont_do",
          reason: "Would crowd the context window",
        }),
      );
      await storage.tasks({
        type: "task.archiveDue",
        now: t0 + 2 * archiveAfterMs,
      });
      const query = (extra: object = {}) =>
        storage.tasks({
          type: "task.archive",
          agentId,
          query: {
            statuses: defaultArchiveStatuses,
            archivedProjects: true,
            page: 1,
            ...extra,
          },
        });

      const first = await query();
      expect(first.total).toBe(25);
      expect(first.tasks).toHaveLength(20);
      expect((await query({ page: 2 })).tasks).toHaveLength(5);
      const high = await query({ priority: "high" });
      expect(high.total).toBe(10);
      expect(high.tasks.every((task) => task.priority === "high")).toBe(true);
      // Without archived projects, open statuses have nothing archived.
      expect(await query({ archivedProjects: false })).toEqual({
        tasks: [],
        total: 0,
      });
      // Done: auto-archived tasks of active projects, plus archived projects.
      const done = await query({ statuses: ["done"] });
      expect(done.tasks.map((task) => task.title).sort()).toEqual([
        "Active done",
        "Pilot done",
      ]);
      expect(
        (
          await query({ statuses: ["done"], archivedProjects: false })
        ).tasks.map((task) => task.title),
      ).toEqual(["Active done"]);
      // Search reaches comments.
      expect(
        (
          await query({ statuses: ["wont_do"], query: "crowd CONTEXT" })
        ).tasks.map((task) => task.title),
      ).toEqual(["Board split"]);
      expect(await query({ statuses: [] })).toEqual({ tasks: [], total: 0 });
    });
  });
});

describe("isolation", () => {
  it("never lets one agent read or change another agent's board", async () => {
    await withStorage(async (storage) => {
      const a = await addAgent(storage);
      const b = await addAgent(storage);
      const task = await addTask(storage, a.agentId, a.general, {
        title: "Private",
      });
      expect(
        await storage.tasks({
          type: "task.get",
          agentId: b.agentId,
          taskId: task.id,
        }),
      ).toBeNull();
      rule(
        await update(
          storage,
          b.agentId,
          task.id,
          { title: "Stolen" },
          { actor: "agent" },
        ),
      );
      rule(
        await storage.tasks({
          type: "task.comment",
          agentId: b.agentId,
          taskId: task.id,
          actor: "agent",
          body: "Hi",
          now: t0,
        }),
      );
      expect(
        await storage.tasks({
          type: "task.board",
          agentId: b.agentId,
          filters: {},
        }),
      ).toEqual([]);
      // B's project id does not open A's task, and a task cannot be created
      // in another agent's project.
      rule(
        await addTask(storage, b.agentId, a.general).catch((error: Error) => ({
          error: error.message,
        })),
      );
      // A tool scoped to another project of the same agent sees nothing.
      const other = await addProject(storage, a.agentId, "Other");
      expect(
        await storage.tasks({
          type: "task.get",
          agentId: a.agentId,
          taskId: task.id,
          projectId: other,
        }),
      ).toBeNull();
      rule(
        await update(
          storage,
          a.agentId,
          task.id,
          { title: "x" },
          { projectId: other },
        ),
      );
      expect((await get(storage, a.agentId, task.id)).title).toBe("Private");
    });
  });

  it("scopes an agent's task tools and history to its chat's project", async () => {
    await withStorage(async (storage) => {
      const a = await addAgent(storage);
      const b = await addAgent(storage);
      const p2 = await addProject(storage, a.agentId, "Second");
      const chat1 = randomUUID();
      const chat2 = randomUUID();
      const chatB = randomUUID();
      ok(await storage.chats.create(a.agentId, chat1, a.general));
      ok(await storage.chats.create(a.agentId, chat2, p2));
      ok(await storage.chats.create(b.agentId, chatB, b.general));
      await addTask(storage, a.agentId, p2, { title: "Second project secret" });
      const changed = vi.fn();
      const serve = agentServices({
        storage,
        runtimes: { chatLaunch: vi.fn() },
        tasksChanged: changed,
      });

      const created = (await serve(a.agentId, {
        type: "task.op",
        chatId: chat1,
        op: {
          op: "create",
          title: "Found in chat",
          description: "",
          priority: "high",
          status: "todo",
          reporter: "user",
          links: {},
        },
      })) as { task: { number: number } };
      expect(changed).toHaveBeenCalledWith(a.agentId);
      const stored = (await storage.tasks({
        type: "task.get",
        agentId: a.agentId,
        number: created.task.number,
      })) as TaskDetail;
      expect(stored).toMatchObject({
        projectId: a.general,
        originChatId: chat1,
        status: "todo",
      });
      const listed = (await serve(a.agentId, {
        type: "task.op",
        chatId: chat1,
        op: { op: "list", includeArchived: true, limit: 50, query: "" },
      })) as { tasks: { title: string }[] };
      expect(listed.tasks.map((task) => task.title)).toEqual(["Found in chat"]);
      // The second project's task, by number, is not there from chat 1.
      expect(
        await serve(a.agentId, {
          type: "task.op",
          chatId: chat1,
          op: { op: "get", number: 1 },
        }),
      ).toMatchObject({ error: expect.stringMatching(/No task #1/) });
      // Another agent's chat is refused.
      await expect(
        serve(a.agentId, {
          type: "task.op",
          chatId: chatB,
          op: { op: "list", includeArchived: true, limit: 5 },
        }),
      ).rejects.toThrow("Chat not found");

      const turn = (prompt: string): SavedChatTurn => ({
        turnId: randomUUID(),
        prompt,
        text: "ok",
        sentAt: t0,
        repliedAt: t0 + 1,
        activities: [],
      });
      const first = turn("canary in the first project");
      const second = turn("canary in the second project");
      for (const [chatId, value] of [
        [chat1, first],
        [chat2, second],
      ] as const)
        await storage.runtimes.write({
          type: "runtime.chat.record",
          agentId: a.agentId,
          chatId,
          turn: value,
        });
      const hits = (await serve(a.agentId, {
        type: "chat.search",
        chatId: chat1,
        query: "canary",
        limit: 10,
      })) as { snippet: string }[];
      expect(hits.map((hit) => hit.snippet)).toEqual([first.prompt]);
      expect(
        await serve(a.agentId, {
          type: "chat.turn",
          chatId: chat1,
          turnId: second.turnId,
        }),
      ).toBeNull();
      expect(
        await serve(a.agentId, {
          type: "chat.turn",
          chatId: chat1,
          turnId: first.turnId,
        }),
      ).toEqual(first);
      // Follow-up context comes from the same chat only.
      expect(
        await serve(a.agentId, { type: "chat.last", chatId: chat2 }),
      ).toEqual(second);
      await expect(
        serve(a.agentId, {
          type: "chat.search",
          chatId: chatB,
          query: "canary",
          limit: 5,
        }),
      ).rejects.toThrow("Chat not found");
    });
  });
});
