import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ModuleRegistry } from "../src/core/modules";
import { loadTasks, tasksManifest } from "../src/tasks/module";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

function setup(archivedCount = 0) {
  let health: "healthy" | "degraded" = "healthy";
  const storage = {
    health: () => health,
    tasks: vi.fn(async () => archivedCount),
  };
  const archived = vi.fn();
  const boardsChanged = vi.fn();
  const registry = new ModuleRegistry([
    {
      manifest: {
        id: "storage",
        version: "0.1.0",
        dependencies: [],
        provides: ["runtime.storage"],
        requires: [],
      },
      load: () => ({ start() {}, stop() {}, health: () => "healthy" }),
    },
    {
      manifest: tasksManifest,
      load: () =>
        loadTasks(
          storage as unknown as Parameters<typeof loadTasks>[0],
          archived,
          boardsChanged,
        ),
    },
  ]);
  return {
    storage,
    archived,
    boardsChanged,
    registry,
    degrade: () => (health = "degraded"),
    heal: () => (health = "healthy"),
  };
}

it("archives due tasks at start and every minute until stopped", async () => {
  const { storage, archived, registry } = setup(2);
  await registry.start();
  expect(storage.tasks).toHaveBeenCalledTimes(1);
  expect(storage.tasks).toHaveBeenLastCalledWith({
    type: "task.archiveDue",
    now: expect.any(Number),
  });
  await vi.advanceTimersByTimeAsync(60_000);
  expect(storage.tasks).toHaveBeenCalledTimes(2);
  expect(archived).toHaveBeenCalledTimes(2);
  expect(registry.status.find(({ id }) => id === "tasks")?.health).toBe(
    "healthy",
  );
  await registry.stop();
  await vi.advanceTimersByTimeAsync(180_000);
  expect(storage.tasks).toHaveBeenCalledTimes(2);
});

it("reports nothing when no task moved, and skips while storage is down", async () => {
  const { storage, archived, registry, degrade } = setup(0);
  await registry.start();
  await vi.advanceTimersByTimeAsync(0);
  expect(archived).not.toHaveBeenCalled();
  degrade();
  await vi.advanceTimersByTimeAsync(60_000);
  expect(storage.tasks).toHaveBeenCalledTimes(1);
  await registry.stop();
});

it("tells boards changed once storage is first healthy, and after archiving", async () => {
  const { archived, boardsChanged, registry, degrade, heal } = setup(0);
  degrade();
  await registry.start();
  await vi.advanceTimersByTimeAsync(0);
  expect(boardsChanged).not.toHaveBeenCalled();
  heal();
  await vi.advanceTimersByTimeAsync(60_000);
  expect(boardsChanged).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(boardsChanged).toHaveBeenCalledTimes(1);
  expect(archived).not.toHaveBeenCalled();
  await registry.stop();

  const moved = setup(3);
  await moved.registry.start();
  await vi.advanceTimersByTimeAsync(0);
  // The catch-up, then the archive.
  expect(moved.boardsChanged).toHaveBeenCalledTimes(2);
  expect(moved.archived).toHaveBeenCalledTimes(1);
  await moved.registry.stop();
});
