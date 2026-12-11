import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { taskRecallSync } from "../src/main/task-recall";
import type { Identity } from "../src/memory/protocol";
import { Store } from "../src/memory/store";
import type { Operation } from "../src/memory/worker";
import type { TaskDetail, TaskFeed, TaskStatus } from "../src/shared/tasks";
import { loadStorage } from "../src/storage/module";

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
      projects: [{ id: project, archived: true }],
      tasks: [done],
    });
    const ask = () =>
      store.recall(who(agent, project), "planning checklist status", "");
    expect(injected((await ask()).prompt).tasks).toBeUndefined();
    // Restored: an empty page still carries the project states.
    await store.indexTasks(agent, {
      projects: [{ id: project, archived: false }],
      tasks: [],
    });
    expect(injected((await ask()).prompt).tasks?.map((t) => t.task)).toEqual([
      1,
    ]);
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

  it("redacts secrets before they reach the index", async () => {
    const store = new Store(root);
    const agent = randomUUID();
    const project = randomUUID();
    await store.indexTasks(agent, {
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
      // Every filler idea was indexed across pages.
      expect(
        injected(
          (await store.recall(who(agentId, project.id), "filler marker29", ""))
            .prompt,
        ).tasks?.[0],
      ).toMatchObject({ title: "Filler idea 29" });
      // The other agent's store holds nothing of it.
      expect(store.taskCursor(other)).toEqual({ since: 0 });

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
    } finally {
      store.close();
      await storage.stop();
    }
  });
});
