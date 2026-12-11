import type { MemoryService } from "../memory/service";
import type { loadStorage } from "../storage/module";
import type { TaskRequest } from "../tasks/storage";

type Tasks = ReturnType<typeof loadStorage>["tasks"];

/** Board writes that change what recall may show. */
const writes = new Set<TaskRequest["type"]>([
  "task.create",
  "task.update",
  "task.comment",
  "project.archive",
  "project.restore",
]);
const pageSize = 25;

/**
 * Keeps each agent's recall index (in its memory store) in step with its
 * task board. The kernel only relays pages: the storage worker reads them,
 * the memory writer indexes them (recall embeds). One sync per agent at a time;
 * a change during a sync runs one more.
 */
export function taskRecallSync(
  tasks: Tasks,
  memory: Pick<MemoryService, "call">,
) {
  const running = new Map<string, Promise<void>>();
  const again = new Set<string>();

  async function sync(agentId: string) {
    // The board's change numbers, not the clock, so no write is missed.
    let after = await memory.call<number>({ kind: "taskCursor", agentId });
    for (;;) {
      const feed = await tasks({
        type: "task.feed",
        agentId,
        after,
        limit: pageSize,
      });
      // Every agent has a General project: none means the agent is gone.
      if (!feed.projects.length) return;
      await memory.call({ kind: "taskIndex", agentId, feed });
      if (feed.tasks.length < pageSize) return;
      after = feed.cursor;
    }
  }

  function changed(agentId: string) {
    if (running.has(agentId)) {
      again.add(agentId);
      return;
    }
    running.set(
      agentId,
      sync(agentId)
        .catch(() => undefined)
        .finally(() => {
          running.delete(agentId);
          if (again.delete(agentId)) changed(agentId);
        }),
    );
  }

  return {
    changed,
    /** `changed` for every agent, paging the registry (`list` as
     *  `registry.list`). For the startup catch-up and after archiving,
     *  which moves tasks on many boards at once. */
    async all(
      list: (
        after: string | undefined,
        limit: number,
      ) => Promise<{ id: string }[]>,
    ) {
      for (let after: string | undefined; ;) {
        const agents = await list(after, 100);
        for (const { id } of agents) changed(id);
        if (agents.length < 100) return;
        after = agents.at(-1)!.id;
      }
    },
    /** `tasks`, telling the index about every successful board write. */
    tasks: (async (request) => {
      const reply = await tasks(request);
      if (
        writes.has(request.type) &&
        "agentId" in request &&
        !(reply && typeof reply === "object" && "error" in reply)
      )
        changed(request.agentId);
      return reply;
    }) as Tasks,
    /** Resolves once no sync runs (for tests and shutdown). */
    async idle() {
      while (running.size) await Promise.all(running.values());
    },
  };
}
