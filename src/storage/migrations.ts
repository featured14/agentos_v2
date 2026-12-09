import { createHash, randomUUID } from "node:crypto";
import {
  closeSync,
  fsyncSync,
  mkdirSync,
  openSync,
  renameSync,
  rmSync,
} from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";

export interface Schema {
  id: string;
  dependencies: readonly string[];
  // Each entry is one version, starting at 1. Append only.
  migrations: readonly string[];
}

export function transaction<T>(db: DatabaseSync, run: () => T): T {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = run();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

export function snapshot(db: DatabaseSync, directory: string): string {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const path = join(directory, `snapshot-${randomUUID()}.db`);
  const partial = `${path}.partial`;
  closeSync(openSync(partial, "wx", 0o600));
  try {
    db.prepare("VACUUM INTO ?").run(partial);
    const file = openSync(partial, "r+");
    try {
      fsyncSync(file);
    } finally {
      closeSync(file);
    }
    renameSync(partial, path);
    return path;
  } finally {
    rmSync(partial, { force: true });
  }
}

export function migrate(
  db: DatabaseSync,
  schemas: readonly Schema[],
  backupDirectory: string,
): void {
  const byId = new Map<string, Schema>();
  for (const schema of schemas) {
    if (!/^[a-z][a-z0-9_]*$/.test(schema.id) || byId.has(schema.id))
      throw new Error("Invalid storage schema ID");
    byId.set(schema.id, schema);
  }
  const visiting = new Set<string>();
  const ordered = new Set<Schema>();
  function visit(id: string) {
    const schema = byId.get(id);
    if (!schema || visiting.has(id))
      throw new Error("Invalid schema dependencies");
    if (ordered.has(schema)) return;
    visiting.add(id);
    schema.dependencies.forEach(visit);
    visiting.delete(id);
    ordered.add(schema);
  }
  byId.forEach(({ id }) => visit(id));

  const ledgers = new Set(
    db
      .prepare(
        "SELECT name FROM sqlite_schema WHERE type = 'table' AND name GLOB 'schema_migrations_*'",
      )
      .all()
      .map((row) => row.name),
  );
  const pending = [...ordered].map(({ id, migrations }) => {
    const ledger = `schema_migrations_${id}`;
    const applied = ledgers.delete(ledger)
      ? db
          .prepare(`SELECT version, checksum FROM ${ledger} ORDER BY version`)
          .all()
      : [];
    const versions = migrations.map((sql, index) => ({
      sql,
      version: index + 1,
      checksum: createHash("sha256").update(sql).digest("hex"),
    }));
    if (
      applied.some(
        (row, i) =>
          row.version !== versions[i]?.version ||
          row.checksum !== versions[i]?.checksum,
      )
    )
      throw new Error("Applied migration is missing or has changed");
    return { ledger, versions: versions.slice(applied.length) };
  });
  if (ledgers.size) throw new Error("Database has an unknown schema");
  if (!pending.some(({ versions }) => versions.length)) return;

  snapshot(db, backupDirectory);
  transaction(db, () => {
    for (const { ledger, versions } of pending) {
      if (!versions.length) continue;
      db.exec(`CREATE TABLE IF NOT EXISTS ${ledger} (
        version INTEGER PRIMARY KEY, checksum TEXT NOT NULL
      ) STRICT`);
      const record = db.prepare(`INSERT INTO ${ledger} VALUES (?, ?)`);
      for (const { sql, version, checksum } of versions) {
        db.exec(sql);
        record.run(version, checksum);
      }
    }
    if (db.prepare("PRAGMA foreign_key_check").get())
      throw new Error("Migration violated foreign keys");
  });
}
