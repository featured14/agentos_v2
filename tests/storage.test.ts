import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { buildSync } from "esbuild";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  migrate,
  snapshot,
  transaction,
  type Schema,
} from "../src/storage/migrations";
import { agentRegistrySchema } from "../src/agent-registry/migrations";
import { runtimeSchema } from "../src/runtimes/migrations";
import { projectsSchema } from "../src/tasks/migrations";
import { loadStorage } from "../src/storage/module";

const base: Schema = {
  id: "base",
  dependencies: [],
  migrations: [
    "CREATE TABLE base_source (value TEXT)",
    "INSERT INTO base_source VALUES ('base')",
  ],
};
const dependent: Schema = {
  id: "dependent",
  dependencies: ["base"],
  migrations: ["CREATE TABLE dependent_copy AS SELECT value FROM base_source"],
};

let root: string;
let path: string;
let backups: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "agentos-storage-"));
  path = join(root, "agentos.db");
  backups = join(root, "storage-backups");
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function tables(db: DatabaseSync) {
  return db
    .prepare(
      "SELECT name FROM sqlite_schema WHERE type = 'table' ORDER BY name",
    )
    .all()
    .map((row) => row.name);
}

describe("storage migrations", () => {
  it("snapshots committed WAL state before migrations and applies dependencies once", () => {
    const db = new DatabaseSync(path);
    try {
      db.exec(
        "PRAGMA journal_mode = WAL; CREATE TABLE original (value TEXT); INSERT INTO original VALUES ('saved')",
      );
      migrate(db, [dependent, base], backups);
      migrate(db, [dependent, base], backups);
      expect(db.prepare("SELECT value FROM dependent_copy").all()).toEqual([
        { value: "base" },
      ]);
      const copies = readdirSync(backups);
      expect(copies).toHaveLength(1);
      const [copy] = copies;
      if (!copy) throw new Error("Missing snapshot");
      const backup = new DatabaseSync(join(backups, copy), { readOnly: true });
      try {
        expect(tables(backup)).toEqual(["original"]);
        expect(backup.prepare("SELECT value FROM original").get()).toEqual({
          value: "saved",
        });
      } finally {
        backup.close();
      }
    } finally {
      db.close();
    }
  });

  it("refuses changed checksums before snapshotting or migrating", () => {
    const db = new DatabaseSync(path);
    try {
      migrate(db, [base], backups);
      expect(() =>
        migrate(
          db,
          [
            {
              ...base,
              migrations: [...base.migrations.slice(0, 1), "SELECT 1"],
            },
            dependent,
          ],
          backups,
        ),
      ).toThrow("Applied migration is missing or has changed");
      expect(readdirSync(backups)).toHaveLength(1);
      expect(tables(db)).not.toContain("dependent_copy");
    } finally {
      db.close();
    }
  });

  it.each([
    {
      schemas: [{ ...base, migrations: base.migrations.slice(0, 1) }],
      error: "Applied migration is missing or has changed",
    },
    {
      schemas: [dependent, base],
      error: "Database has an unknown schema",
      unknown: true,
    },
  ])("refuses incompatible ledgers: $error", ({ schemas, error, unknown }) => {
    const db = new DatabaseSync(path);
    try {
      migrate(db, [base], backups);
      if (unknown)
        db.exec("CREATE TABLE schema_migrations_unknown (version INTEGER)");
      expect(() => migrate(db, schemas, backups)).toThrow(error);
      expect(readdirSync(backups)).toHaveLength(1);
      expect(tables(db)).not.toContain("dependent_copy");
    } finally {
      db.close();
    }
  });

  it("rolls back migrations that create a table outside the module prefix", () => {
    const db = new DatabaseSync(path);
    try {
      expect(() =>
        migrate(
          db,
          [
            base,
            {
              ...dependent,
              migrations: ["CREATE TABLE base_unowned (value TEXT)"],
            },
          ],
          backups,
        ),
      ).toThrow("Migration for dependent created an unowned table");
      expect(tables(db)).toEqual([]);
    } finally {
      db.close();
    }
  });

  it("keeps the newest five pre-migration snapshots and leaves manual snapshots alone", () => {
    const db = new DatabaseSync(path);
    try {
      const manual = snapshot(db, backups);
      const migrations = [...base.migrations];
      migrate(db, [{ ...base, migrations }], backups);
      const oldest = readdirSync(backups).find((name) =>
        name.startsWith("pre-migration-"),
      );
      expect(oldest).toBeDefined();
      for (let i = 0; i < 6; i++) {
        migrations.push("INSERT INTO base_source VALUES ('next')");
        migrate(db, [{ ...base, migrations }], backups);
      }
      const files = readdirSync(backups);
      expect(files).not.toContain(oldest);
      const retained = files
        .filter((name) => name.startsWith("pre-migration-"))
        .sort();
      expect(retained).toHaveLength(5);
      const latest = retained.at(-1);
      if (!latest) throw new Error("Missing snapshot");
      const copy = new DatabaseSync(join(backups, latest), { readOnly: true });
      try {
        expect(
          copy.prepare("SELECT count(*) AS total FROM base_source").get(),
        ).toEqual({ total: 6 });
      } finally {
        copy.close();
      }
      expect(files.some((name) => join(backups, name) === manual)).toBe(true);
    } finally {
      db.close();
    }
  });

  it("preserves the original error after SQLite rolls back the transaction", () => {
    const db = new DatabaseSync(path);
    try {
      db.exec("CREATE TABLE example (id INTEGER PRIMARY KEY)");
      expect(() =>
        transaction(db, () =>
          db.exec("INSERT OR ROLLBACK INTO example VALUES (1), (1)"),
        ),
      ).toThrow("UNIQUE constraint failed");
    } finally {
      db.close();
    }
  });

  it("rolls back the batch when the writer process dies mid-migration", () => {
    const crash = join(root, "crash.cjs");
    buildSync({
      stdin: {
        resolveDir: process.cwd(),
        contents: `
          const { DatabaseSync } = require("node:sqlite");
          const { migrate } = require("./src/storage/migrations");
          const [path, backups] = process.argv.slice(2);
          const db = new DatabaseSync(path);
          db.exec("PRAGMA journal_mode = WAL");
          db.function("crash", () => process.kill(process.pid, "SIGKILL"));
          migrate(db, [{ id: "base", dependencies: [], migrations: [
            "CREATE TABLE base_source (value TEXT)",
            "INSERT INTO base_source VALUES ('partial'); SELECT crash()"
          ] }], backups);
        `,
      },
      bundle: true,
      platform: "node",
      outfile: crash,
    });
    const result = spawnSync(process.execPath, [crash, path, backups], {
      timeout: 5000,
    });
    expect(result.signal, result.stderr?.toString()).toBe("SIGKILL");
    expect(readdirSync(backups)).toHaveLength(1);
    const db = new DatabaseSync(path);
    try {
      expect(db.prepare("PRAGMA quick_check").get()).toEqual({
        quick_check: "ok",
      });
      expect(tables(db)).toEqual([]);
      migrate(db, [base], backups);
      expect(db.prepare("SELECT value FROM base_source").all()).toEqual([
        { value: "base" },
      ]);
    } finally {
      db.close();
    }
  });
});

it("prunes orphan chat sessions during migration and cascades agent deletion", () => {
  const db = new DatabaseSync(path);
  try {
    migrate(
      db,
      [
        agentRegistrySchema,
        {
          ...runtimeSchema,
          dependencies: [],
          migrations: runtimeSchema.migrations.slice(0, 2),
        },
      ],
      backups,
    );
    db.exec(`
      INSERT INTO agents (id) VALUES ('present');
      INSERT INTO runtime_chat_sessions VALUES ('present', 'binding', 'session');
      INSERT INTO runtime_chat_sessions VALUES ('orphan', 'binding', 'old');
    `);
    migrate(db, [runtimeSchema, projectsSchema, agentRegistrySchema], backups);
    const sessions = db.prepare("SELECT * FROM runtime_chat_sessions");
    expect(sessions.all()).toEqual([
      {
        chat_id: expect.any(String),
        agent_id: "present",
        binding: "binding",
        session_id: "session",
        context_tokens: null,
        context_window: null,
      },
    ]);
    // Projects (and so chats) go only with a whole-agent deletion.
    expect(() => db.exec("DELETE FROM agents WHERE id = 'present'")).toThrow(
      "Projects cannot be deleted",
    );
    db.exec("INSERT INTO agent_deletions VALUES ('present')");
    db.exec("DELETE FROM agents WHERE id = 'present'");
    expect(sessions.all()).toEqual([]);
  } finally {
    db.close();
  }
});

describe("storage worker bus", () => {
  const definition = {
    name: "Example",
    kind: "main" as const,
    keychainRef: randomUUID(),
  };
  const draft = { author: "owner", reason: "initial", definition };
  const open = () => loadStorage(resolve("out/storage/worker.js"), path);
  /** A new chat in the agent's General project. */
  async function newChat(storage: ReturnType<typeof open>, agentId: string) {
    const [general] = await storage.tasks({ type: "project.list", agentId });
    const chatId = randomUUID();
    await storage.chats.create(agentId, chatId, general!.id);
    return chatId;
  }

  it("persists chat turns per agent and native sessions per binding across worker restarts", async () => {
    const agentId = randomUUID();
    const sessionId = randomUUID();
    const turn = {
      turnId: randomUUID(),
      prompt: "Hello",
      text: "Hello back",
      sentAt: 123,
      repliedAt: 456,
      activities: [{ id: "tool", kind: "Read", phase: "completed" as const }],
    };
    let chatId = "";
    const storage = open();
    try {
      await storage.start();
      await storage.registry.create({
        ...draft,
        agentId,
        revisionId: randomUUID(),
      });
      chatId = await newChat(storage, agentId);
      expect(await storage.chatSession(agentId, chatId, "binding")).toBeNull();
      await storage.runtimes.write({
        type: "runtime.chat.save",
        agentId,
        chatId,
        binding: "binding",
        sessionId,
        turn,
      });
    } finally {
      await storage.stop();
    }
    const reopened = open();
    try {
      await reopened.start();
      expect(
        (await reopened.chatPage(agentId, chatId, { limit: 200 })).turns,
      ).toEqual([turn]);
      expect(
        (await reopened.chatPage(randomUUID(), chatId, { limit: 200 })).turns,
      ).toEqual([]);
      // Turn times for the Memory page: all, or exactly the requested turns.
      expect(await reopened.chatTimes(agentId)).toEqual([[turn.turnId, 123]]);
      expect(await reopened.chatTimes(agentId, [randomUUID()])).toEqual([]);
      expect(await reopened.chatTimes(agentId, [turn.turnId])).toEqual([
        [turn.turnId, 123],
      ]);
      expect(await reopened.chatSession(agentId, chatId, "binding")).toBe(
        sessionId,
      );
      expect(
        await reopened.chatSession(agentId, chatId, "another binding"),
      ).toBeNull();
      const failed = {
        ...turn,
        turnId: randomUUID(),
        state: "failed" as const,
        error: "Failed",
      };
      await reopened.runtimes.write({
        type: "runtime.chat.record",
        agentId,
        chatId,
        turn: failed,
      });
      const retry = { ...turn, turnId: randomUUID(), sentAt: 789 };
      await reopened.runtimes.write({
        type: "runtime.chat.save",
        agentId,
        chatId,
        binding: "binding",
        sessionId,
        turn: retry,
        retryId: failed.turnId,
      });
      expect(
        (await reopened.chatPage(agentId, chatId, { limit: 200 })).turns,
      ).toEqual([turn, { ...retry, sentAt: failed.sentAt }]);
      await expect(
        reopened.runtimes.write({
          type: "runtime.chat.save",
          agentId,
          chatId,
          binding: "binding",
          sessionId: randomUUID(),
          turn: retry,
          retryId: turn.turnId,
        }),
      ).rejects.toThrow("Request rejected");
      expect(await reopened.chatSession(agentId, chatId, "binding")).toBe(
        sessionId,
      );
    } finally {
      await reopened.stop();
    }
  });

  it("compacts a chat in place: drops its session, marks the history and hands the note to the next session once", async () => {
    const agentId = randomUUID();
    const turn = (prompt: string) => ({
      turnId: randomUUID(),
      prompt,
      text: "Reply",
      sentAt: 1,
      repliedAt: 2,
      activities: [],
    });
    const first = turn("First");
    const second = turn("Second");
    const storage = open();
    try {
      await storage.start();
      await storage.registry.create({
        ...draft,
        agentId,
        revisionId: randomUUID(),
      });
      const chatId = await newChat(storage, agentId);
      const old = randomUUID();
      const save = (value: typeof first, sessionId: string) =>
        storage.runtimes.write({
          type: "runtime.chat.save",
          agentId,
          chatId,
          binding: "binding",
          sessionId,
          turn: value,
          context: { tokens: 180_000, window: 200_000 },
        });
      await save(first, old);
      expect(await storage.chatPage(agentId, chatId, { limit: 50 })).toEqual({
        turns: [first],
        before: null,
        compactions: [],
        context: { tokens: 180_000, window: 200_000 },
      });
      const compact = (sessionId: string) =>
        storage.runtimes.write({
          type: "runtime.chat.compact",
          agentId,
          chatId,
          sessionId,
          continuation: "Note",
          at: 500,
          memoryOff: false,
        });
      // Only the chat's current session.
      await expect(compact(randomUUID())).rejects.toThrow();
      await compact(old);
      expect(await storage.chatSession(agentId, chatId, "binding")).toBeNull();
      expect(await storage.chatContinuation(agentId, chatId, false)).toEqual({
        continuation: "Note",
      });
      // A memory-on note never opens a memory-off session (nor the reverse).
      expect(await storage.chatContinuation(agentId, chatId, true)).toEqual({
        continuation: null,
      });
      // Same chat, every turn kept; the divider follows the last one.
      expect(await storage.chatPage(agentId, chatId, { limit: 50 })).toEqual({
        turns: [first],
        before: null,
        compactions: [{ at: 500, after: first.turnId }],
        context: null,
      });
      // The fresh session's first saved turn has the note: it is cleared.
      const fresh = randomUUID();
      await save(second, fresh);
      expect(await storage.chatContinuation(agentId, chatId, false)).toEqual({
        continuation: null,
      });
      expect(await storage.chatSession(agentId, chatId, "binding")).toBe(fresh);
      expect(
        (await storage.chatPage(agentId, chatId, { limit: 50 })).compactions,
      ).toEqual([{ at: 500, after: first.turnId }]);
      // An older page carries its own dividers, and no context.
      expect(
        await storage.chatPage(agentId, chatId, { limit: 1 }),
      ).toMatchObject({ turns: [second], compactions: [] });
      const { before } = await storage.chatPage(agentId, chatId, { limit: 1 });
      expect(
        await storage.chatPage(agentId, chatId, { limit: 1, before: before! }),
      ).toEqual({
        turns: [first],
        before: null,
        compactions: [{ at: 500, after: first.turnId }],
      });
      // Other agents see nothing of it.
      expect(
        await storage.chatContinuation(randomUUID(), chatId, false),
      ).toEqual({
        continuation: null,
      });
    } finally {
      await storage.stop();
    }
  });

  it("deletes an agent with its revisions, chat sessions and turns in one go", async () => {
    const agentId = randomUUID();
    const otherId = randomUUID();
    const folders = [{ path: "/granted/project", mode: "write" as const }];
    const config = {
      preset: "blank" as const,
      color: "Teal" as const,
      persona: "",
      runtime: "claude" as const,
      model: "sonnet",
      effort: null,
      fullAccess: false,
      folders,
    };
    const turn = {
      turnId: randomUUID(),
      prompt: "Hello",
      text: "Hello back",
      sentAt: 1,
      repliedAt: 2,
      activities: [],
    };
    const storage = open();
    try {
      await storage.start();
      const first = await storage.registry.create({
        ...draft,
        agentId,
        revisionId: randomUUID(),
        definition: { name: "Doomed", kind: "main", config },
      });
      const second = await storage.registry.create({
        ...draft,
        agentId,
        revisionId: randomUUID(),
        definition: {
          name: "Doomed",
          kind: "main",
          config: { ...config, folders: [] },
        },
      });
      await storage.registry.activate(agentId, second.id, true);
      const kept = await storage.registry.create({
        ...draft,
        agentId: otherId,
        revisionId: randomUUID(),
      });
      await storage.registry.activate(otherId, kept.id, true);
      const chatIds: Record<string, string> = {};
      for (const id of [agentId, otherId]) {
        chatIds[id] = await newChat(storage, id);
        await storage.runtimes.write({
          type: "runtime.chat.save",
          agentId: id,
          chatId: chatIds[id],
          binding: "binding",
          sessionId: randomUUID(),
          turn: { ...turn, turnId: randomUUID() },
        });
      }

      const deleted = await storage.registry.delete(agentId);
      expect(new Set(deleted.revisions)).toEqual(
        new Set([first.id, second.id]),
      );
      expect(deleted.folders).toEqual(["/granted/project"]);
      expect(await storage.registry.get(agentId)).toBeNull();
      expect(await storage.registry.list()).toEqual([
        { id: otherId, enabled: true, activeRevisionId: kept.id },
      ]);
      expect(
        (await storage.chatPage(agentId, chatIds[agentId]!, { limit: 200 }))
          .turns,
      ).toEqual([]);
      expect(
        await storage.chatSession(agentId, chatIds[agentId]!, "binding"),
      ).toBeNull();
      expect(await storage.chats.list(agentId)).toEqual([]);
      expect(
        (await storage.chatPage(otherId, chatIds[otherId]!, { limit: 200 }))
          .turns,
      ).toHaveLength(1);
      expect(await storage.registry.delete(agentId)).toEqual({
        revisions: [],
        folders: [],
      });
      const { path: backupPath } = await storage.snapshot();
      const backup = new DatabaseSync(backupPath);
      try {
        // Outside a deletion, revisions stay immutable.
        expect(() =>
          backup
            .prepare("DELETE FROM agent_revisions WHERE id = ?")
            .run(kept.id),
        ).toThrow("Agent revisions are immutable");
        expect(
          backup.prepare("SELECT count(*) AS total FROM agent_deletions").get(),
        ).toEqual({ total: 0 });
      } finally {
        backup.close();
      }
    } finally {
      await storage.stop();
    }
  });

  it("serializes concurrent callers, and snapshots live state", async () => {
    const storage = open();
    try {
      await storage.start();
      expect(storage.health()).toBe("healthy");
      const agentId = randomUUID();
      const callers = Array.from(
        { length: 3 },
        () => (id: string) =>
          storage.registry.create({
            ...draft,
            agentId: id,
            revisionId: randomUUID(),
          }),
      );
      const results = await Promise.all(
        callers.flatMap((create) =>
          Array.from({ length: 8 }, () => create(agentId)),
        ),
      );
      expect(new Set(results.map((row) => row.id)).size).toBe(24);
      expect(await storage.registry.list()).toEqual([
        { id: agentId, enabled: false, activeRevisionId: null },
      ]);
      const [first] = results;
      if (!first) throw new Error("Missing revision");
      await expect(
        storage.registry.activate(randomUUID(), first.id, true),
      ).rejects.toThrow("Request rejected");
      const retry = { ...draft, agentId, revisionId: first.id };
      expect(await storage.registry.create(retry)).toEqual(first);
      await expect(
        storage.registry.create({ ...retry, reason: "different" }),
      ).rejects.toThrow("Request rejected");
      await expect(
        storage.registry.create({ ...retry, agentId: randomUUID() }),
      ).rejects.toThrow("Request rejected");
      await storage.registry.activate(agentId, first.id, true);
      expect((await storage.registry.get(agentId))?.revision).toEqual(first);
      const next = await storage.registry.create({
        ...draft,
        agentId,
        revisionId: randomUUID(),
        definition: { ...definition, name: "Next" },
      });
      expect((await storage.registry.get(agentId, next.id))?.revision).toEqual(
        next,
      );
      expect((await storage.registry.get(agentId))?.revision).toEqual(first);
      const { path: backupPath } = await storage.snapshot();
      const backup = new DatabaseSync(backupPath);
      try {
        expect(
          backup.prepare("SELECT count(*) AS total FROM agent_revisions").get(),
        ).toEqual({ total: 25 });
        expect(() =>
          backup
            .prepare("UPDATE agent_revisions SET reason = ? WHERE id = ?")
            .run("edited", next.id),
        ).toThrow("Agent revisions are immutable");
        expect(() =>
          backup
            .prepare("DELETE FROM agent_revisions WHERE id = ?")
            .run(next.id),
        ).toThrow("Agent revisions are immutable");
      } finally {
        backup.close();
      }
    } finally {
      await storage.stop();
    }
    const reopened = open();
    try {
      await reopened.start();
      expect((await reopened.registry.list())[0]?.enabled).toBe(true);
      expect(readdirSync(backups)).toHaveLength(2);
    } finally {
      await reopened.stop();
    }
  });

  it("rejects raw credential fields and malformed Keychain references before writes", async () => {
    const storage = open();
    try {
      await storage.start();
      const agentId = randomUUID();
      const extra = { ...definition, credential: "not-an-allowed-field" };
      for (const invalid of [
        extra,
        { ...definition, keychainRef: "not-an-id" },
      ]) {
        await expect(
          storage.registry.create({
            ...draft,
            agentId,
            revisionId: randomUUID(),
            definition: invalid,
          }),
        ).rejects.toThrow("Request rejected");
      }
      expect(await storage.registry.list()).toEqual([]);
    } finally {
      await storage.stop();
    }
  });

  it("rejects pending calls and degrades when the ready worker dies", async () => {
    const fixture = join(root, "disconnect.cjs");
    writeFileSync(
      fixture,
      `
      const { parentPort } = require("node:worker_threads");
      let received = 0;
      parentPort.on("message", () => {
        if (++received === 2) throw new Error("Simulated worker crash");
      });
      parentPort.postMessage({ version: 1, kind: "event", data: "ready" });
    `,
    );
    const storage = loadStorage(fixture, path);
    try {
      await storage.start();
      expect(storage.health()).toBe("healthy");
      await Promise.all([
        expect(
          storage.registry.create({
            ...draft,
            agentId: randomUUID(),
            revisionId: randomUUID(),
          }),
        ).rejects.toThrow("Peer disconnected"),
        expect(storage.snapshot()).rejects.toThrow("Peer disconnected"),
      ]);
      expect(storage.health()).toBe("degraded");
      expect(storage.failure).toMatch(/worker exited/);
    } finally {
      await storage.stop();
    }
  });

  it("reports failed integrity and refuses writes to a corrupted database", async () => {
    writeFileSync(path, Buffer.alloc(4096, 1));
    const storage = open();
    try {
      await storage.start();
      expect(storage.health()).toBe("degraded");
      expect(storage.failure).toMatch(/integrity check failed/);
      await expect(
        storage.registry.create({
          ...draft,
          agentId: randomUUID(),
          revisionId: randomUUID(),
        }),
      ).rejects.toThrow("Storage unavailable");
    } finally {
      await storage.stop();
    }
  });
  it("rechecks integrity and migrations after an unavailable store is repaired", async () => {
    writeFileSync(path, Buffer.alloc(4096, 1));
    const storage = open();
    try {
      await storage.start();
      expect(storage.health()).toBe("degraded");
      rmSync(path);
      await storage.retry();
      expect(storage.health()).toBe("healthy");
      expect(storage.failure).toBeNull();
      const entry = await storage.registry.create({
        ...draft,
        agentId: randomUUID(),
        revisionId: randomUUID(),
        definition: {
          name: "Mira",
          kind: "main",
          config: {
            preset: "personal",
            color: "Teal",
            persona: "Help with research.",
            runtime: "codex",
            model: "gpt-5.4",
            effort: "medium",
            fullAccess: false,
            folders: [{ path: root, mode: "read" }],
          },
        },
      });
      await storage.registry.activate(entry.agentId, entry.id, true);
      expect((await storage.registry.get(entry.agentId))?.revision).toEqual(
        entry,
      );
    } finally {
      await storage.stop();
    }
  });
});
