import type { Manifest, Module } from "../core/modules";
import type { loadStorage } from "../storage/module";

export const tasksManifest: Manifest = {
  id: "tasks",
  version: "0.1.0",
  dependencies: ["storage"],
  provides: [],
  requires: ["runtime.storage"],
};

/** How often due tasks are archived. */
const archiveEveryMs = 60_000;

/**
 * The tasks module's lifecycle work: Done and Won't Do tasks archive after
 * 24 hours. Checked once a minute and right after start, so time asleep is
 * caught up at once. The UPDATE runs in the storage worker; `archived` is
 * told when tasks moved. `boardsChanged` is told once storage is first
 * healthy (boards changed before this start, or before the recall index
 * followed them) and whenever archiving moved tasks: every board may have
 * changed.
 */
export function loadTasks(
  storage: Pick<ReturnType<typeof loadStorage>, "health" | "tasks">,
  archived: () => void,
  boardsChanged: () => void,
): Module {
  let timer: NodeJS.Timeout | undefined;
  let caughtUp = false;
  const archiveDue = () => {
    if (storage.health() !== "healthy") return;
    if (!caughtUp) {
      caughtUp = true;
      boardsChanged();
    }
    void storage
      .tasks({ type: "task.archiveDue", now: Date.now() })
      .then((count) => {
        if (!count || !timer) return;
        boardsChanged();
        archived();
      })
      .catch(() => undefined);
  };
  return {
    start() {
      if (timer) return;
      timer = setInterval(archiveDue, archiveEveryMs);
      archiveDue();
    },
    stop() {
      clearInterval(timer);
      timer = undefined;
    },
    health: () => "healthy",
  };
}
