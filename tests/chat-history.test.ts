import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { SavedChatTurn } from "../src/shared/chat";
import { loadStorage } from "../src/storage/module";

let root: string;
let path: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "agentos-history-"));
  path = join(root, "agentos.db");
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const open = () => loadStorage(resolve("out/storage/worker.js"), path);
/** Each test agent's one chat, in its General project. */
const chats = new Map<string, string>();
const chatOf = (agentId: string) => chats.get(agentId) ?? randomUUID();
const day = 86_400_000;
const at = Date.parse("2026-12-01T12:00:00.000Z");
function turn(index: number, extra: Partial<SavedChatTurn> = {}) {
  return {
    turnId: randomUUID(),
    prompt: `Question ${index}`,
    text: `Answer ${index}`,
    sentAt: at + index * day,
    repliedAt: at + index * day + 1000,
    activities: [],
    ...extra,
  } satisfies SavedChatTurn;
}

async function withAgents<T>(
  count: number,
  run: (storage: ReturnType<typeof open>, ids: string[]) => Promise<T>,
) {
  const storage = open();
  await storage.start();
  try {
    const ids = Array.from({ length: count }, () => randomUUID());
    for (const agentId of ids)
      await storage.registry.create({
        author: "owner",
        reason: "initial",
        agentId,
        revisionId: randomUUID(),
        definition: { name: "Agent", kind: "main", keychainRef: randomUUID() },
      });
    for (const agentId of ids) {
      const [general] = await storage.tasks({ type: "project.list", agentId });
      const chatId = randomUUID();
      await storage.chats.create(agentId, chatId, general!.id);
      chats.set(agentId, chatId);
    }
    return await run(storage, ids);
  } finally {
    await storage.stop();
  }
}

const record = (
  storage: ReturnType<typeof open>,
  agentId: string,
  value: SavedChatTurn,
  retryId?: string,
) =>
  storage.runtimes.write({
    type: "runtime.chat.record",
    agentId,
    chatId: chatOf(agentId),
    turn: value,
    ...(retryId && { retryId }),
  });

describe("chat history pages", () => {
  it("serves the newest page first, oldest turn first, with stable cursors", async () => {
    await withAgents(2, async (storage, [agentId, otherId]) => {
      const turns = [1, 2, 3, 4, 5, 6, 7].map((i) =>
        turn(i, i === 3 ? { state: "failed", error: "Failed" } : {}),
      );
      for (const value of turns) await record(storage, agentId!, value);
      await record(storage, otherId!, turn(99));

      const newest = await storage.chatPage(agentId!, chatOf(agentId!), {
        limit: 3,
      });
      expect(newest.turns).toEqual(turns.slice(4));
      expect(newest.before).not.toBeNull();

      // A reply sent and a failed turn retried while the user scrolls back
      // move no turn across a page boundary.
      await record(storage, agentId!, turn(8));
      const retried = turn(3, { prompt: "Question 3", text: "Retried" });
      await record(storage, agentId!, retried, turns[2]!.turnId);

      const middle = await storage.chatPage(agentId!, chatOf(agentId!), {
        limit: 3,
        before: newest.before!,
      });
      expect(middle.turns.map((t) => t.text)).toEqual([
        "Answer 2",
        "Retried",
        "Answer 4",
      ]);
      const first = await storage.chatPage(agentId!, chatOf(agentId!), {
        limit: 3,
        before: middle.before!,
      });
      expect(first).toEqual({
        turns: [turns[0]],
        before: null,
        compactions: [],
      });
      // Exactly one page: no cursor to an empty older page.
      expect(
        await storage.chatPage(otherId!, chatOf(otherId!), { limit: 1 }),
      ).toMatchObject({
        before: null,
      });
      expect(
        await storage.chatPage(randomUUID(), randomUUID(), { limit: 3 }),
      ).toEqual({
        turns: [],
        before: null,
        compactions: [],
        context: null,
      });
    });
  });

  it("reads remembered turns by key for the agent's own tools", async () => {
    await withAgents(2, async (storage, [agentId, otherId]) => {
      const kept = turn(1);
      const optedOut = turn(2, { noMemory: true });
      await record(storage, agentId!, kept);
      await record(storage, agentId!, optedOut);
      expect(
        await storage.chatPage(agentId!, chatOf(agentId!), {
          limit: 1,
          remembered: true,
        }),
      ).toEqual({ turns: [kept], before: null });
      expect(
        await storage.chatTurn(agentId!, kept.turnId, { remembered: true }),
      ).toEqual(kept);
      expect(
        await storage.chatTurn(agentId!, optedOut.turnId, { remembered: true }),
      ).toBeNull();
      // The kernel's own fallback reads any turn.
      expect(await storage.chatTurn(agentId!, optedOut.turnId)).toEqual(
        optedOut,
      );
      // Never another agent's turn.
      expect(await storage.chatTurn(otherId!, kept.turnId)).toBeNull();
    });
  });

  it("searches remembered messages in the worker, newest first", async () => {
    await withAgents(2, async (storage, [agentId, otherId]) => {
      await record(storage, agentId!, turn(1, { prompt: "Deploy the canary" }));
      await record(
        storage,
        agentId!,
        turn(2, { text: "The CANARY deploy is done" }),
      );
      await record(
        storage,
        agentId!,
        turn(3, { prompt: "canary deploy", noMemory: true }),
      );
      await record(
        storage,
        agentId!,
        turn(4, { prompt: "Café déploiement canary" }),
      );
      await record(
        storage,
        agentId!,
        turn(5, { prompt: "canary token=sk-secretsecretsecret deploy" }),
      );
      await record(storage, otherId!, turn(6, { prompt: "canary deploy" }));
      const search = (query: string, extra = {}) =>
        storage.chatSearch(agentId!, { query, limit: 10, ...extra });

      const hits = await search("deploy canary");
      expect(hits.map((hit) => hit.snippet)).toEqual([
        "canary [redacted] deploy",
        "The CANARY deploy is done",
        "Deploy the canary",
      ]);
      expect(hits[1]).toEqual({
        source: expect.stringMatching(/^message:[a-f0-9-]{36}:assistant$/),
        kind: "message",
        date: new Date(at + 2 * day + 1000).toISOString(),
        snippet: "The CANARY deploy is done",
      });
      expect(await search("deploy canary", { limit: 1 })).toHaveLength(1);
      // Non-ASCII terms match exactly as before (case-folded in JS).
      expect((await search("CAFÉ")).map((hit) => hit.snippet)).toEqual([
        "Café déploiement canary",
      ]);
      // Secrets are redacted before matching.
      expect(await search("secretsecretsecret")).toEqual([]);
      expect((await search("redacted")).map((hit) => hit.snippet)).toEqual([
        "canary [redacted] deploy",
      ]);
      // Date bounds are whole UTC days, inclusive.
      const dates = (extra: object) =>
        search("canary", extra).then((found) =>
          found.map((hit) => hit.date.slice(0, 10)),
        );
      expect(await dates({ since: "2026-12-05", until: "2026-12-05" })).toEqual(
        ["2026-12-05"],
      );
      expect(await dates({ until: "2026-12-03" })).toEqual([
        "2026-12-03",
        "2026-12-02",
      ]);
      expect(await search("the of and")).toEqual([]);
    });
  });

  it("never narrows away a message the exact match would find", async () => {
    await withAgents(1, async (storage, [agentId]) => {
      // JavaScript lowercases the Kelvin sign to "k" and the dotted capital
      // I to "i" (plus a combining dot); SQLite's lower() leaves both.
      await record(storage, agentId!, turn(1, { prompt: "300 \u212aELVIN" }));
      await record(storage, agentId!, turn(2, { prompt: "Take a TAX\u0130" }));
      // A clock change can leave a reply stamped before its prompt.
      await record(
        storage,
        agentId!,
        turn(3, {
          prompt: "Clock skew canary",
          text: "Clock skew reply",
          sentAt: Date.parse("2026-12-20T12:00:00Z"),
          repliedAt: Date.parse("2026-12-18T12:00:00Z"),
        }),
      );
      const search = (query: string, extra = {}) =>
        storage.chatSearch(agentId!, { query, limit: 10, ...extra });
      expect(await search("kelvin")).toHaveLength(1);
      // Redaction inserts "[redacted]": part of it matches, as before.
      await record(
        storage,
        agentId!,
        turn(4, { prompt: "token=sk-secretsecretsecret here" }),
      );
      expect((await search("dact")).map((hit) => hit.snippet)).toEqual([
        "[redacted] here",
      ]);
      expect(await search("taxi")).toHaveLength(1);
      const skewed = async (extra: object) =>
        (await search("clock skew", extra)).map((hit) => hit.date.slice(0, 10));
      expect(await skewed({ since: "2026-12-19" })).toEqual(["2026-12-20"]);
      expect(await skewed({ until: "2026-12-19" })).toEqual(["2026-12-18"]);
    });
  });
});

describe("a long chat", () => {
  /** The longest the event loop went without running a 2 ms timer. */
  function stall() {
    let last = performance.now();
    let longest = 0;
    const timer = setInterval(() => {
      const now = performance.now();
      longest = Math.max(longest, now - last);
      last = now;
    }, 2);
    return () => {
      clearInterval(timer);
      return longest;
    };
  }

  it("opens and searches 20,000 turns without blocking the caller's event loop", async () => {
    const agentId = await withAgents(1, async (_storage, [id]) => id!);
    const db = new DatabaseSync(path);
    try {
      const insert = db.prepare(
        "INSERT INTO runtime_chat_turns (turn_id, agent_id, data, chat_id) VALUES (?, ?, ?, ?)",
      );
      const filler = "lorem ipsum dolor sit amet ".repeat(60);
      db.exec("BEGIN");
      for (let i = 0; i < 20_000; i++) {
        const value = turn(i, {
          prompt: `Question ${i} ` + filler.slice(0, 200),
          text: `Answer ${i} ` + filler,
          sentAt: at + i * 1000,
          repliedAt: at + i * 1000 + 500,
        });
        insert.run(
          value.turnId,
          agentId,
          JSON.stringify(value),
          chatOf(agentId),
        );
      }
      db.exec("COMMIT");
    } finally {
      db.close();
    }
    const storage = open();
    await storage.start();
    try {
      let stop = stall();
      const page = await storage.chatPage(agentId, chatOf(agentId), {
        limit: 50,
      });
      expect(stop()).toBeLessThan(50);
      expect(page.turns).toHaveLength(50);
      expect(page.turns.at(-1)?.prompt).toMatch(/^Question 19999 /);

      // A search that matches nothing scans every turn, in the worker.
      stop = stall();
      const started = performance.now();
      expect(
        await storage.chatSearch(agentId, { query: "ipsum nowhere", limit: 5 }),
      ).toEqual([]);
      const took = performance.now() - started;
      const longest = stop();
      expect(longest).toBeLessThan(50);
      expect(longest).toBeLessThan(took);
    } finally {
      await storage.stop();
    }
  });
});
