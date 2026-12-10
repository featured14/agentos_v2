import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Identity } from "../src/memory/protocol";
import { memoryService, type MemoryService } from "../src/memory/service";
import { Store } from "../src/memory/store";

let root: string;
let service: MemoryService | undefined;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "agentos-memory-lanes-"));
  // Keyword-only recall: never start a host embedding model in tests.
  vi.stubEnv("AGENTOS_EMBED_MODEL", join(root, "missing.gguf"));
});
afterEach(async () => {
  await service?.stop();
  service = undefined;
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

const identity = (agentId = randomUUID()): Identity => ({
  agentId,
  turnId: randomUUID(),
  session: randomUUID(),
  model: "fake",
  runtime: "codex",
  origin: "user",
  grants: [],
});

/** An agent with a few real memories, and `size` more behind them. */
async function library(size: number) {
  const who = identity();
  const store = new Store(root);
  try {
    for (const i of [1, 2, 3])
      await store.tool(who, "memory_save", {
        title: `Gadget protocol rule ${i}`,
        content: `Widgets use the gadget protocol, setting ${i}.`,
        kind: "fact",
      });
  } finally {
    store.close();
  }
  if (!size) return who;
  const db = new DatabaseSync(join(root, `${who.agentId}.sqlite`));
  try {
    const template = JSON.parse(
      String(db.prepare("SELECT data FROM memories").get()!.data),
    );
    const insert = db.prepare(
      "INSERT INTO memories(id, rev, data) VALUES (?, 1, ?)",
    );
    db.exec("BEGIN");
    for (let i = 0; i < size; i++) {
      const id = `mem-${(0x10000000 + i).toString(16)}`;
      insert.run(
        id,
        JSON.stringify({
          ...template,
          id,
          title: `Synthetic entry ${i}`,
          content: `Filler entry ${i} for the library view. `.repeat(6),
          links: [
            {
              id: `mem-${(0x10000000 + ((i * 7 + 3) % size)).toString(16)}`,
              type: "relates_to",
            },
          ],
        }),
      );
    }
    db.exec("COMMIT");
  } finally {
    db.close();
  }
  return who;
}

it("keeps recall within its deadline while heavy Memory page views run", async () => {
  // The user browses a large library on the Memory page while another
  // agent's turn recalls from its own small one.
  const browsed = await library(40_000);
  const who = await library(0);
  service = memoryService(resolve("out"), root);
  const memory = service;
  const agents = [{ id: browsed.agentId, name: "Nico", grants: [] }];
  const view = () =>
    memory.call<{ memories: unknown[] }>({
      kind: "view",
      request: { kind: "library", agentId: browsed.agentId },
      agents,
      times: [],
    });
  // Warm both lanes so the measurement is of queueing, not startup.
  let started = performance.now();
  expect((await view()).memories).toHaveLength(40_003);
  const viewMs = performance.now() - started;
  await memory.recall(who, "gadget protocol", "");

  let running = true;
  const views = (async () => {
    let count = 0;
    while (running) {
      await view();
      count++;
    }
    return count;
  })();
  const latencies: number[] = [];
  try {
    for (let i = 0; i < 12; i++) {
      started = performance.now();
      const recalled = await memory.recall(
        { ...who, turnId: randomUUID() },
        "gadget protocol widgets",
        "",
      );
      latencies.push(performance.now() - started);
      expect(recalled.skipped).toBeUndefined();
      expect(recalled.injected.length).toBeGreaterThan(0);
      await new Promise((done) => setTimeout(done, 20));
    }
  } finally {
    running = false;
  }
  expect(await views).toBeGreaterThan(0);
  latencies.sort((a, b) => a - b);
  const p95 = latencies[Math.ceil(latencies.length * 0.95) - 1]!;
  console.info(
    `library view ${Math.round(viewMs)} ms; recall p95 under views ${Math.round(p95)} ms`,
  );
  expect(p95).toBeLessThan(380);
});

it("reads views from the writer until it has created and migrated the store", async () => {
  service = memoryService(resolve("out"), root);
  const who = identity();
  const agents = [{ id: who.agentId, name: "Mira", grants: [] }];
  const library = () =>
    service!.call<{ memories: unknown[]; profile?: string }>({
      kind: "view",
      request: { kind: "library", agentId: who.agentId },
      agents,
      times: [],
    });
  // No store yet: the reader never creates one, the writer answers.
  expect(await library()).toMatchObject({ memories: [], profile: "" });
  await service.call({
    kind: "tool",
    who,
    name: "memory_save",
    args: { title: "A fact", content: "A fact to keep.", kind: "fact" },
  });
  expect((await library()).memories).toHaveLength(1);
  // Deleting the agent releases the reader's handle first; a later store
  // under the same ID starts empty.
  await service.call({ kind: "remove", agentId: who.agentId });
  expect((await library()).memories).toHaveLength(0);
  // Views racing a removal never reopen the deleted store: after it, a new
  // store under the same ID shows only what was saved since.
  await service.call({
    kind: "tool",
    who,
    name: "memory_save",
    args: {
      title: "Old fact",
      content: "An old fact to forget.",
      kind: "fact",
    },
  });
  await library();
  const racing = Array.from({ length: 8 }, () => library());
  const removed = service.call({ kind: "remove", agentId: who.agentId });
  const after = Array.from({ length: 8 }, () => library());
  await Promise.all([...racing, removed, ...after]);
  for (const view of await Promise.all(after))
    expect(view.memories).toHaveLength(0);
  await service.call({
    kind: "tool",
    who,
    name: "memory_save",
    args: { title: "New fact", content: "A new fact to keep.", kind: "fact" },
  });
  expect(
    (await library()).memories.map(
      (memory) => (memory as { title: string }).title,
    ),
  ).toEqual(["New fact"]);
  // Health reports the writer's embedder, not the reader's.
  expect(
    await service.call({
      kind: "view",
      request: { kind: "health" },
      agents,
      times: [],
    }),
  ).toBeTruthy();
});

it("starts no worker for a read queued just before stop", async () => {
  const memory = memoryService(resolve("out"), root);
  const who = identity();
  const read = memory.call({
    kind: "view",
    request: { kind: "library", agentId: who.agentId },
    agents: [{ id: who.agentId, name: "Mira", grants: [] }],
    times: [],
  });
  await memory.stop();
  await expect(read).rejects.toThrow("Memory is stopped");
});

it("starts no worker for a removal queued just before stop", async () => {
  const memory = memoryService(resolve("out"), root);
  const removal = memory.call({ kind: "remove", agentId: randomUUID() });
  await memory.stop();
  await expect(removal).rejects.toThrow("Memory is stopped");
});
