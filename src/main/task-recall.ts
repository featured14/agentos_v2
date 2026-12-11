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
// The first page reaches back this far, in case the clock moved back
// between two writes; unchanged tasks are skipped by the indexer.
const overlapMs = 60_000;

/**
 * Keeps each agent's recall index (in its memory store) in step with its
 * task board. The kernel only relays pages: the storage worker reads them,
 * the memory writer indexes and embeds them. One sync per agent at a time;
 * a change during a sync runs one more.
 */
export function taskRecallSync(
  tasks: Tasks,
  memory: Pick<MemoryService, "call">,
) {
  const running = new Map<string, Promise<void>>();
  const again = new Set<string>();

  async function sync(agentId: string) {
    let cursor = await memory.call<{ since: number; after?: string }>({
      kind: "taskCursor",
      agentId,
    });
    cursor = { since: Math.max(0, cursor.since - overlapMs) };
    for (;;) {
      const feed = await tasks({
        type: "task.feed",
        agentId,
        since: cursor.since,
        ...(cursor.after && { after: cursor.after }),
        limit: pageSize,
      });
      // Every agent has a General project: none means the agent is gone.
      if (!feed.projects.length) return;
      await memory.call({ kind: "taskIndex", agentId, feed });
      const last = feed.tasks.at(-1);
      if (!last || feed.tasks.length < pageSize) return;
      cursor = { since: last.updatedAt, after: last.id };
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
