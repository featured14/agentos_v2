import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { buildSync } from "esbuild";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { migrate, type Schema } from "../src/storage/migrations";
import { loadStorage } from "../src/storage/module";

const base: Schema = {
  id: "base",
  dependencies: [],
  migrations: [
    "CREATE TABLE source (value TEXT)",
    "INSERT INTO source VALUES ('base')",
  ],
};
const dependent: Schema = {
  id: "dependent",
  dependencies: ["base"],
  migrations: ["CREATE TABLE copy AS SELECT value FROM source"],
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
      expect(db.prepare("SELECT value FROM copy").all()).toEqual([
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
      expect(tables(db)).not.toContain("copy");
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
            "CREATE TABLE source (value TEXT)",
            "INSERT INTO source VALUES ('partial'); SELECT crash()"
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
      expect(db.prepare("SELECT value FROM source").all()).toEqual([
        { value: "base" },
      ]);
    } finally {
      db.close();
    }
  });
});

describe("storage worker bus", () => {
  const definition = {
    name: "Example",
    kind: "main" as const,
    keychainRef: randomUUID(),
  };
  const draft = { author: "owner", reason: "initial", definition };
  const open = () => loadStorage(resolve("out/storage/worker.js"), path);

  it("serializes concurrent callers, keeps revisions immutable, and snapshots live state", async () => {
    const storage = open();
    try {
      await storage.start();
      expect(storage.health()).toBe("healthy");
      const agentId = randomUUID();
      const callers = Array.from(
        { length: 3 },
        () => (id: string) =>
          storage.registry.create({ ...draft, agentId: id }),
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
      await storage.registry.activate(agentId, first.id, true);
      expect((await storage.registry.get(agentId))?.revision).toEqual(first);
      const next = await storage.registry.create({
        ...draft,
        agentId,
        definition: { ...definition, name: "Next" },
      });
      expect((await storage.registry.get(agentId, next.id))?.revision).toEqual(
        next,
      );
      expect((await storage.registry.get(agentId))?.revision).toEqual(first);
      const { path: backupPath } = await storage.snapshot();
      const backup = new DatabaseSync(backupPath, { readOnly: true });
      try {
        expect(
          backup.prepare("SELECT count(*) AS total FROM agent_revisions").get(),
        ).toEqual({ total: 25 });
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
          storage.registry.create({ ...draft, agentId, definition: invalid }),
        ).rejects.toThrow("Request rejected");
      }
      expect(await storage.registry.list()).toEqual([]);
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
        storage.registry.create({ ...draft, agentId: randomUUID() }),
      ).rejects.toThrow("Storage unavailable");
    } finally {
      await storage.stop();
    }
  });
});
