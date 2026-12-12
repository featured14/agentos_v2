import { createHash, randomUUID } from "node:crypto";
import {
  closeSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readdirSync,
  renameSync,
  rmSync,
} from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";

export interface Schema {
  id: string;
  dependencies: readonly string[];
  tablePrefix?: string;
  // Only for already published migrations that predate prefix checks.
  legacyTables?: readonly string[];
  // Exact prior checksums for migrations corrected to avoid destructive SQL.
  // An appended migration must reconcile databases that ran the prior SQL.
  priorChecksums?: Readonly<Record<number, string>>;
  // Each entry is one version, starting at 1. Append only unless corrected above.
  migrations: readonly string[];
}

export function transaction<T>(db: DatabaseSync, run: () => T): T {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = run();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    if (db.isTransaction) db.exec("ROLLBACK");
    throw error;
  }
}

export function snapshot(
  db: DatabaseSync,
  directory: string,
  filename = `snapshot-${randomUUID()}.db`,
): string {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const path = join(directory, filename);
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
  const pending = [...ordered].map((schema) => {
    const { id, migrations } = schema;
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
          (row.checksum !== versions[i]?.checksum &&
            row.checksum !== schema.priorChecksums?.[i + 1]),
      )
    )
      throw new Error("Applied migration is missing or has changed");
    return { schema, ledger, versions: versions.slice(applied.length) };
  });
  if (ledgers.size) throw new Error("Database has an unknown schema");
  if (!pending.some(({ versions }) => versions.length)) return;

  mkdirSync(backupDirectory, { recursive: true, mode: 0o700 });
  const retained = readdirSync(backupDirectory, { withFileTypes: true })
    .filter(
      (entry) =>
        entry.isFile() && /^pre-migration-[0-9]{13}\.db$/.test(entry.name),
    )
    .map((entry) => entry.name)
    .sort();
  const last = retained.at(-1);
  const timestamp = Math.max(
    Date.now(),
    last ? Number(last.slice(14, -3)) + 1 : 0,
  );
  snapshot(db, backupDirectory, `pre-migration-${timestamp}.db`);
  for (const old of retained.slice(0, -4)) rmSync(join(backupDirectory, old));

  const tableNames = db.prepare(
    "SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT GLOB 'sqlite_*'",
  );
  transaction(db, () => {
    for (const { schema, ledger, versions } of pending) {
      if (!versions.length) continue;
      db.exec(`CREATE TABLE IF NOT EXISTS ${ledger} (
        version INTEGER PRIMARY KEY, checksum TEXT NOT NULL
      ) STRICT`);
      const existing = new Set(tableNames.all().map((row) => row.name));
      const prefix = schema.tablePrefix ?? `${schema.id}_`;
      const record = db.prepare(`INSERT INTO ${ledger} VALUES (?, ?)`);
      for (const { sql, version, checksum } of versions) {
        db.exec(sql);
        for (const { name } of tableNames.all()) {
          if (
            typeof name === "string" &&
            !existing.has(name) &&
            !name.startsWith(prefix) &&
            !(version === 1 && schema.legacyTables?.includes(name))
          )
            throw new Error(
              `Migration for ${schema.id} created an unowned table`,
            );
          existing.add(name);
        }
        record.run(version, checksum);
      }
    }
    if (db.prepare("PRAGMA foreign_key_check").get())
      throw new Error("Migration violated foreign keys");
  });
}
