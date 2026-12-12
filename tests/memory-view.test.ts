import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { BrowserWindow, IpcMainInvokeEvent, WebContents } from "electron";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { shellAuthorization } from "../src/main/agent-ipc";
import { installMemoryIpc } from "../src/main/memory-ipc";
import {
  recallReason,
  recallUsage,
  shapeHealth,
  shapeLibrary,
  shapeRecall,
  shapeReviews,
  type LogRow,
} from "../src/memory/view";
import { memoryService, type MemoryService } from "../src/memory/service";
import { Store, type Memory, type Recall } from "../src/memory/store";
import type { Identity } from "../src/memory/protocol";
import {
  memoryGrants,
  type MemoryActivity,
  type MemoryAgentSummary,
  type MemoryLibrary,
  type RecallEntry,
  type ShareReview,
} from "../src/shared/memory";
import { channels } from "../src/shared/shell";

const { handlers } = vi.hoisted(() => ({
  handlers: new Map<
    string,
    (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown
  >(),
}));
vi.mock("electron", () => ({
  ipcMain: { handle: handlers.set.bind(handlers) },
}));

const operator = (
  agentId: string,
  grants: Identity["grants"] = [],
): Identity => ({
  agentId,
  turnId: randomUUID(),
  session: randomUUID(),
  origin: "user",
  operator: true,
  runtime: "app",
  model: "none",
  grants,
});

function memory(fields: Partial<Memory> & { id: string }): Memory {
  return {
    title: "Title " + fields.id,
    content: "Content",
    kind: "fact",
    scope: "private",
    rev: 1,
    status: "active",
    importance: 0.5,
    pinned: false,
    shareable: false,
    valid_from: "2026-12-01T00:00:00.000Z",
    updated: "2026-12-01T00:00:00.000Z",
    confirmed: "2026-12-01T00:00:00.000Z",
    links: [],
    provenance: {
      author: "user",
      runtime: "app",
      model: "none",
      session: "s",
      turn: "t",
      origin: "user_explicit",
      turn_origin: "user",
      created: "2026-12-01T00:00:00.000Z",
      sources: [],
    },
    ...fields,
  };
}

const recall = (fields: Partial<Recall>): Recall => ({
  query: "visual review design",
  candidates: [],
  injected: [],
  tokens: 0,
  latency: 12.4,
  prompt: "",
  ...fields,
});

describe("recall shaping", () => {
  it("explains why candidates were or were not injected", () => {
    expect(
      recallReason({ id: "a", score: 1, keyword: 1, terms: 3 }, true, 3),
    ).toBe("Matched 3 query terms");
    expect(
      recallReason(
        { id: "a", score: 1, keyword: 1, terms: 2, semantic: 0.71 },
        true,
        3,
      ),
    ).toBe("Matched 2 query terms and a strong semantic match (0.71)");
    expect(recallReason({ id: "a", score: 1, semantic: 0.64 }, true, 3)).toBe(
      "Strong semantic match (0.64)",
    );
    expect(
      recallReason(
        { id: "a", score: 1, keyword: 2, terms: 1, semantic: 0.55 },
        true,
        3,
      ),
    ).toBe("Matched 1 query term with semantic support (0.55)");
    expect(
      recallReason({ id: "a", score: 1, keyword: 4, terms: 1 }, false, 3),
    ).toBe("Matched 1 query term, below the evidence threshold");
    expect(
      recallReason({ id: "a", score: 1, keyword: 1, terms: 3 }, false, 3),
    ).toBe(
      "Relevant, but not injected: already recalled in this session, past the five-item limit or over the token budget",
    );
    expect(recallReason({ id: "a", score: 1, semantic: 0.4 }, false, 3)).toBe(
      "Weak semantic match (0.40), below the threshold",
    );
  });

  it("lists injected items first in injection order, caps the rest and keeps unknown ids", () => {
    const candidates = Array.from({ length: 9 }, (_, i) => ({
      id: `mem-0000000${i}`,
      score: 1 - i / 10,
      keyword: i + 1,
      terms: 1,
    }));
    const titles = new Map([
      ["mem-00000003", { title: "Third", kind: "decision" as const }],
    ]);
    const entry = shapeRecall(
      {
        agentId: "agent",
        turn: "turn",
        recall: recall({
          candidates,
          injected: [
            { id: "mem-00000003", rev: 1 },
            { id: "mem-00000001", rev: 2 },
          ],
          timedOut: true,
          profile: "Profile",
        }),
      },
      titles,
      new Map([["turn", 42]]),
      3,
    );
    expect(entry).toMatchObject({
      at: 42,
      latency: 12,
      timedOut: true,
      skipped: false,
      profile: true,
    });
    expect(entry.items.map((item) => [item.id, item.injected])).toEqual([
      ["mem-00000003", true],
      ["mem-00000001", true],
      ["mem-00000000", false],
      ["mem-00000002", false],
      ["mem-00000004", false],
    ]);
    expect(entry.items[0]).toMatchObject({ title: "Third", kind: "decision" });
    expect(entry.items[1]!.title).toBeUndefined();
  });

  it("counts recall usage per memory with the newest turn time", () => {
    const rows: LogRow[] = [
      {
        agentId: "a",
        turn: "t1",
        recall: recall({ injected: [{ id: "m1", rev: 1 }] }),
      },
      {
        agentId: "a",
        turn: "t2",
        recall: recall({
          injected: [
            { id: "m1", rev: 2 },
            { id: "m2", rev: 1 },
          ],
        }),
      },
      {
        agentId: "a",
        turn: "gone",
        recall: recall({ injected: [{ id: "m2", rev: 1 }] }),
      },
    ];
    const usage = recallUsage(
      rows,
      new Map([
        ["t1", 10],
        ["t2", 20],
      ]),
    );
    expect(usage.get("m1")).toEqual({ count: 2, last: 20 });
    expect(usage.get("m2")).toEqual({ count: 2, last: 20 });
  });
});

describe("share review shaping", () => {
  it("shapes one agent's requests with their state, oldest first", () => {
    const agent = { id: randomUUID(), name: "Mira" };
    const by = (turn: string) => ({
      ...memory({ id: "x" }).provenance,
      author: agent.id,
      turn,
    });
    const requested = (day: number) => `2026-12-0${day}T00:00:00.000Z`;
    const stored = [
      memory({
        id: "mem-00000002",
        scope: "everyone",
        status: "pending",
        provenance: by("t2"),
        review: {
          request: "save",
          supersedes: "mem-00000009",
          requested: requested(2),
        },
      }),
      memory({
        id: "mem-00000001",
        scope: "everyone",
        status: "forgotten",
        rev: 2,
        provenance: by("t1"),
        review: {
          request: "move",
          source: { id: "mem-00000005", rev: 1 },
          requested: requested(1),
          decision: "rejected",
          decided: requested(3),
        },
      }),
      memory({
        id: "mem-00000003",
        scope: "everyone",
        status: "obsolete",
        provenance: by("t1"),
        review: { request: "copy", requested: requested(4) },
      }),
      // Another agent's request, and an entry with no request.
      memory({
        id: "mem-00000004",
        scope: "everyone",
        status: "pending",
        provenance: { ...by("t1"), author: randomUUID() },
        review: { request: "save", requested: requested(1) },
      }),
      memory({ id: "mem-00000009", scope: "everyone", title: "Old rule" }),
    ];
    expect(
      shapeReviews(agent, stored, {}).map(({ id, state }) => [id, state]),
    ).toEqual([
      ["mem-00000001", "rejected"],
      ["mem-00000002", "pending"],
      ["mem-00000003", "withdrawn"],
    ]);
    expect(shapeReviews(agent, stored, { pendingOnly: true })).toEqual([
      {
        id: "mem-00000002",
        rev: 1,
        title: "Title mem-00000002",
        content: "Content",
        kind: "fact",
        scope: "everyone",
        request: "save",
        state: "pending",
        agentId: agent.id,
        author: "Mira",
        turnId: "t2",
        requested: requested(2),
        replaces: { id: "mem-00000009", title: "Old rule", by: "user" },
      } satisfies ShareReview,
    ]);
    expect(
      shapeReviews(agent, stored, { turnIds: ["t1"] }).map(({ id }) => id),
    ).toEqual(["mem-00000001", "mem-00000003"]);
  });
});

describe("library shaping", () => {
  const mira: MemoryAgentSummary = {
    id: "mira",
    name: "Mira",
    grants: [{ scope: "team", write: false }],
  };
  const nico: MemoryAgentSummary = {
    id: "nico",
    name: "Nico",
    grants: [{ scope: "team", write: true }],
  };
  const shared = memory({
    id: "mem-000000aa",
    scope: "team",
    updated: "2026-12-03T00:00:00.000Z",
  });
  const stores = [
    {
      agentId: "mira",
      memories: [
        memory({
          id: "mem-00000001",
          provenance: {
            ...memory({ id: "x" }).provenance,
            author: "nico",
            origin: "agent_saved",
          },
        }),
        memory({ id: "mem-00000002", status: "forgotten" }),
        shared,
      ],
    },
    { agentId: "nico", memories: [memory({ id: "mem-00000003" }), shared] },
  ];

  it("lists shared entries once and lets the writer edit them", () => {
    const records = shapeLibrary([mira, nico], stores, new Map());
    expect(records.map((record) => record.id)).toEqual([
      "mem-000000aa",
      "mem-00000001",
      "mem-00000003",
    ]);
    expect(records[0]).toMatchObject({
      owner: { type: "shared", scope: "team" },
      via: "nico",
      writable: true,
    });
    expect(records[1]).toMatchObject({
      owner: { type: "agent", agentId: "mira" },
      via: "mira",
      writable: true,
      provenance: { author: "Nico" },
      recalled: { count: 0 },
    });
  });

  it("keeps a read-only grant read-only and hides other agents' names in an agent view", () => {
    const records = shapeLibrary([mira], stores.slice(0, 1), new Map());
    expect(records.map((record) => record.id)).toEqual([
      "mem-000000aa",
      "mem-00000001",
    ]);
    expect(records[0]).toMatchObject({ writable: false, via: "mira" });
    expect(records[1]!.provenance.author).toBe("Another agent");
  });

  it("summarises health from records and logs", () => {
    const records = shapeLibrary([mira, nico], stores, new Map());
    const health = shapeHealth(
      [mira, nico],
      records,
      [
        {
          agentId: "mira",
          turn: "a",
          recall: recall({
            latency: 100,
            tokens: 50,
            injected: [{ id: "x", rev: 1 }],
          }),
        },
        {
          agentId: "mira",
          turn: "b",
          recall: recall({ latency: 300, tokens: 150, timedOut: true }),
        },
        {
          agentId: "nico",
          turn: "c",
          recall: recall({ latency: 400, skipped: "deadline" }),
        },
      ],
      { embedder: "model" },
    );
    expect(health).toMatchObject({
      total: 3,
      obsolete: 0,
      agents: [
        { id: "mira", count: 1 },
        { id: "nico", count: 1 },
      ],
      shared: [{ scope: "team", count: 1 }],
      kinds: [{ kind: "fact", count: 3 }],
      recall: { turns: 3, injected: 1, p95: 300, timeouts: 1, tokens: 100 },
      engine: { embedder: "model" },
    });
  });
});

describe("memory engine views", () => {
  let path: string;
  let store: Store;
  beforeEach(() => {
    path = mkdtempSync(join(tmpdir(), "agentos-memory-view-"));
    store = new Store(path);
  });
  afterEach(() => {
    store.close();
    rmSync(path, { recursive: true, force: true });
  });

  it("lists an operator's private and granted entries without soft-deleted ones", async () => {
    const agentId = randomUUID();
    const who = operator(agentId, [{ scope: "team", write: true }]);
    const kept = await store.tool(who, "memory_save", {
      title: "Kept",
      content: "Stays in the library.",
      kind: "fact",
    });
    const gone = await store.tool(who, "memory_save", {
      title: "Gone",
      content: "Deleted from the library entirely.",
      kind: "fact",
    });
    await store.tool(who, "memory_save", {
      title: "Team",
      content: "Shared with the team scope.",
      kind: "fact",
      scope: "team",
    });
    await store.tool(who, "memory_forget", {
      id: (gone as { saved: { id: string } }).saved.id,
      reason: "Test",
      mode: "delete",
    });
    const titles = store
      .list(who)
      .map((entry) => entry.title)
      .sort();
    expect(titles).toEqual(["Kept", "Team"]);
    expect(store.list(operator(randomUUID()))).toEqual([]);
    expect(() => store.list({ ...who, operator: false })).toThrow(
      "Not an operator",
    );
    expect((kept as { saved: { id: string } }).saved.id).toMatch(/^mem-/);
    expect(store.engine()).toEqual({ embedder: undefined, rss: undefined });
  });

  it("returns the newest recall log rows first, up to the limit", async () => {
    const agentId = randomUUID();
    const who = operator(agentId);
    expect(store.logs(who, 5)).toEqual([]);
    const turns = ["a", "b", "c"].map(() => randomUUID());
    for (const turn of turns)
      store.log({ ...who, turnId: turn }, recall({ query: turn }));
    const rows = store.logs(who, 2);
    expect(rows.map((row) => row.turn)).toEqual([turns[2], turns[1]]);
    expect(rows[0]!.recall.query).toBe(rows[0]!.turn);
    // An exact lookup reaches turns behind the browsing cap.
    expect(store.logs(who, 1, [turns[0]!]).map((row) => row.turn)).toEqual([
      turns[0],
    ]);
    expect(() => store.logs({ ...who, operator: false }, 1)).toThrow(
      "Not an operator",
    );
  });
});

describe("memory IPC", () => {
  let path: string;
  let service: MemoryService;
  beforeEach(() => {
    handlers.clear();
    path = mkdtempSync(join(tmpdir(), "agentos-memory-ipc-"));
    // Keyword-only recall: never start a host embedding model in tests.
    vi.stubEnv("AGENTOS_EMBED_MODEL", join(path, "missing.gguf"));
    service = memoryService(resolve("out"), path);
  });
  afterEach(async () => {
    await service.stop();
    vi.unstubAllEnvs();
    rmSync(path, { recursive: true, force: true });
  });

  it("serves validated, per-agent views and forwards live engine activity", async () => {
    const mira = randomUUID();
    const nico = randomUUID();
    const off = randomUUID();
    const definitions: Record<
      string,
      {
        enabled: boolean;
        name: string;
        kind: string;
        grants?: Identity["grants"];
      }
    > = {
      [mira]: {
        enabled: true,
        name: "Mira",
        kind: "main",
        grants: [{ scope: "team", write: false }],
      },
      [nico]: {
        enabled: true,
        name: "Nico",
        kind: "main",
        grants: [{ scope: "team", write: true }],
      },
      [off]: { enabled: false, name: "Off", kind: "main" },
    };
    const registry = {
      list: vi.fn(async () =>
        Object.keys(definitions).map((id) => ({
          id,
          enabled: definitions[id]!.enabled,
        })),
      ),
      get: vi.fn(async (id: string) => {
        const entry = definitions[id];
        return entry
          ? {
              agent: { enabled: entry.enabled },
              revision: {
                definition: {
                  kind: entry.kind,
                  name: entry.name,
                  config: { memoryGrants: entry.grants },
                },
              },
            }
          : null;
      }),
    } as unknown as Parameters<typeof installMemoryIpc>[1];
    const turnId = randomUUID();
    const chatTimes = vi.fn(
      async (
        agentId: string,
        turnIds?: string[],
      ): Promise<[string, number][]> =>
        agentId === mira && (!turnIds || turnIds.includes(turnId))
          ? [[turnId, 1000]]
          : [],
    );
    const frame = { url: "file:///test/index.html" };
    const sent: MemoryActivity[] = [];
    const sender = {
      mainFrame: frame,
      once: vi.fn(),
      isDestroyed: () => false,
      send: (channel: string, value: MemoryActivity) => {
        if (channel === channels.memoryActivity) sent.push(value);
      },
    };
    const window = { webContents: sender } as unknown as BrowserWindow;
    const event = {
      senderFrame: frame,
      sender,
    } as unknown as IpcMainInvokeEvent;
    installMemoryIpc(
      shellAuthorization(window, frame.url),
      registry,
      service,
      chatTimes,
      sender as unknown as WebContents,
    );
    const tool = handlers.get(channels.memory)!;
    const view = handlers.get(channels.memoryView)!;
    const save = (agentId: string, args: object) =>
      tool(event, {
        kind: "tool",
        agentId,
        name: "memory_save",
        args,
      }) as Promise<{
        saved: { id: string; rev: number };
      }>;
    const own = await save(mira, {
      title: "Review in the running app",
      content: "Check the running app visually.",
      kind: "convention",
    });
    await save(nico, {
      title: "Nico private",
      content: "Only Nico sees this entry.",
      kind: "fact",
    });
    await save(nico, {
      title: "Team rule",
      content: "Team scoped visual review rule.",
      kind: "fact",
      scope: "team",
    });
    await expect
      .poll(() =>
        sent
          .filter((activity) => activity.operation === "save")
          .map((activity) => activity.phase),
      )
      .toEqual([
        "started",
        "completed",
        "started",
        "completed",
        "started",
        "completed",
      ]);
    expect(sent[1]).toMatchObject({
      agentId: mira,
      latency: expect.any(Number),
    });

    // A recall through the service logs like a chat turn does.
    const who = {
      ...operator(mira, [{ scope: "team", write: false }]),
      operator: false,
      turnId,
    };
    const recalled = await service.recall(
      who,
      "How do we review the running app visually?",
      "",
    );
    await service.call({ kind: "log", who, value: recalled });
    expect(
      sent.filter((activity) => activity.operation === "recall").at(-1),
    ).toMatchObject({
      phase: "completed",
      injected: recalled.injected.length,
    });

    const mine = (await view(event, {
      kind: "library",
      agentId: mira,
    })) as MemoryLibrary;
    expect(mine.agents.map((agent) => agent.name)).toEqual(["Mira"]);
    expect(mine.memories.map((entry) => entry.title).sort()).toEqual([
      "Review in the running app",
      "Team rule",
    ]);
    expect(
      mine.memories.find((entry) => entry.title === "Team rule"),
    ).toMatchObject({ writable: false });
    expect(recalled.injected.map((item) => item.id)).toContain(own.saved.id);
    expect(
      mine.memories.find((entry) => entry.id === own.saved.id)!.recalled,
    ).toEqual({
      count: 1,
      last: 1000,
    });
    expect(mine.profile).toBe("");

    const all = (await view(event, { kind: "library" })) as MemoryLibrary;
    expect(all.agents.map((agent) => agent.name)).toEqual(["Mira", "Nico"]);
    expect(all.memories).toHaveLength(3);
    expect(
      all.memories.find((entry) => entry.title === "Team rule"),
    ).toMatchObject({ writable: true, via: nico });

    const recalls = (await view(event, {
      kind: "recalls",
      agentId: mira,
      turnIds: [turnId],
    })) as RecallEntry[];
    expect(recalls).toHaveLength(1);
    expect(recalls[0]).toMatchObject({ agentId: mira, turnId, at: 1000 });
    expect(
      recalls[0]!.items
        .filter((item) => item.injected)
        .map((item) => item.title),
    ).toContain("Review in the running app");
    expect(await view(event, { kind: "recalls", agentId: nico })).toEqual([]);

    const revisions = await view(event, {
      kind: "revisions",
      agentId: mira,
      id: own.saved.id,
    });
    expect(revisions).toEqual([
      expect.objectContaining({
        rev: 1,
        note: "Created",
        author: "user",
        title: "Review in the running app",
      }),
    ]);
    expect(await view(event, { kind: "health" })).toMatchObject({
      total: 3,
      recall: { turns: 1 },
    });

    // Every main agent writes the common scope, so the operator can move a
    // private memory there; every agent then sees it, writable.
    expect(all.agents[0]!.grants).toEqual([
      { scope: "team", write: false },
      { scope: "everyone", write: true },
    ]);
    const moved = (await tool(event, {
      kind: "tool",
      agentId: mira,
      name: "memory_move",
      args: { id: own.saved.id, to: "everyone", reason: "Share with all" },
    })) as { moved: { id: string } };
    await expect
      .poll(() =>
        sent
          .filter((activity) => activity.operation === "move")
          .map((activity) => activity.phase),
      )
      .toEqual(["started", "completed"]);
    const nicos = (await view(event, {
      kind: "library",
      agentId: nico,
    })) as MemoryLibrary;
    expect(
      nicos.memories.find((entry) => entry.id === moved.moved.id),
    ).toMatchObject({
      owner: { type: "shared", scope: "everyone" },
      writable: true,
    });

    await expect(
      view(event, { kind: "library", agentId: off }),
    ).rejects.toThrow("Unknown memory owner");
    await expect(
      view(event, { kind: "library", agentId: "../x" }),
    ).rejects.toThrow();
    await expect(view(event, { kind: "nope" })).rejects.toThrow();
    await expect(view(event, { kind: "library" }, "extra")).rejects.toThrow(
      "Unauthorized",
    );
    const stranger = {
      ...event,
      senderFrame: { url: "https://example.test/" },
    } as unknown as IpcMainInvokeEvent;
    await expect(view(stranger, { kind: "health" })).rejects.toThrow(
      "Unauthorized",
    );
  });

  it("serves an agent's share requests and records only the user's decision", async () => {
    const mira = randomUUID();
    const registry = {
      list: vi.fn(async () => [{ id: mira, enabled: true }]),
      get: vi.fn(async (id: string) =>
        id === mira
          ? {
              agent: { enabled: true },
              revision: {
                definition: { kind: "main", name: "Mira", config: {} },
              },
            }
          : null,
      ),
    } as unknown as Parameters<typeof installMemoryIpc>[1];
    const frame = { url: "file:///test/index.html" };
    const sender = { mainFrame: frame, isDestroyed: () => false };
    const event = {
      senderFrame: frame,
      sender,
    } as unknown as IpcMainInvokeEvent;
    installMemoryIpc(
      shellAuthorization(
        { webContents: sender } as unknown as BrowserWindow,
        frame.url,
      ),
      registry,
      service,
      async () => [],
    );
    const tool = handlers.get(channels.memory)!;
    const view = handlers.get(channels.memoryView)!;
    const turnId = randomUUID();
    // The agent asks from a chat turn, through the engine as its host would.
    const asked = await service.call<{ saved: { id: string }; pending: true }>({
      kind: "tool",
      who: {
        agentId: mira,
        turnId,
        session: randomUUID(),
        origin: "user",
        runtime: "codex",
        model: "fixture",
        grants: memoryGrants(),
      },
      name: "memory_save",
      args: {
        title: "Board numbering",
        content: "Each agent's board numbers its tasks from one.",
        kind: "convention",
        scope: "everyone",
        global: true,
      },
    });
    expect(asked.pending).toBe(true);
    const id = asked.saved.id;
    expect(
      await view(event, { kind: "reviews", agentId: mira, turnIds: [turnId] }),
    ).toEqual([
      expect.objectContaining({
        id,
        rev: 1,
        state: "pending",
        request: "save",
        author: "Mira",
        agentId: mira,
        turnId,
      }),
    ]);
    expect(await view(event, { kind: "reviews", pendingOnly: true })).toEqual([
      expect.objectContaining({ id }),
    ]);
    // Only a well-formed decision passes.
    for (const bad of [
      { kind: "review", agentId: mira, id, rev: 0, decision: "approve" },
      { kind: "review", agentId: mira, id, rev: 1, decision: "publish" },
      { kind: "review", agentId: mira, id: "x", rev: 1, decision: "approve" },
    ])
      await expect(tool(event, bad)).rejects.toThrow();
    await expect(
      tool(event, {
        kind: "review",
        agentId: randomUUID(),
        id,
        rev: 1,
        decision: "approve",
      }),
    ).rejects.toThrow("Unknown memory owner");
    expect(
      await tool(event, {
        kind: "review",
        agentId: mira,
        id,
        rev: 1,
        decision: "approve",
      }),
    ).toEqual({ state: "approved" });
    expect(await view(event, { kind: "reviews", pendingOnly: true })).toEqual(
      [],
    );
    expect(await view(event, { kind: "reviews", agentId: mira })).toEqual([
      expect.objectContaining({ id, rev: 2, state: "approved" }),
    ]);
  });
});
