import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, expect, it } from "vitest";
import { agentRegistrySchema } from "../src/agent-registry/migrations";
import { runtimeSchema } from "../src/runtimes/migrations";
import { scheduleSchema } from "../src/scheduler/migrations";
import { projectsSchema, tasksSchema } from "../src/tasks/migrations";
import { migrate, transaction } from "../src/storage/migrations";
import {
  notificationRepository,
  notificationsSchema,
  pruneNotifications,
} from "../src/notifications/storage";
import { inboxReplies } from "../src/shared/notifications";

let root: string;
let db: DatabaseSync;
const schemas = [
  agentRegistrySchema,
  projectsSchema,
  tasksSchema,
  runtimeSchema,
  scheduleSchema,
];
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "agentos-inbox-"));
  db = new DatabaseSync(join(root, "test.db"));
});
afterEach(() => {
  db.close();
  rmSync(root, { force: true, recursive: true });
});
function install(version = notificationsSchema.migrations.length) {
  migrate(
    db,
    [
      ...schemas,
      {
        ...notificationsSchema,
        migrations: notificationsSchema.migrations.slice(0, version),
      },
    ],
    join(root, "backups"),
  );
}
function seed(
  count: number,
  at: number,
  read = false,
  preview = "😀".repeat(500),
) {
  const insert = db.prepare(
    `INSERT INTO notifications_inbox(event_key, source, title, preview, at, read) VALUES (?, '{"kind":"update"}', 'Update', ?, ?, ?)`,
  );
  transaction(db, () => {
    for (let i = 0; i < count; i++)
      insert.run(`${at}:${read}:${i}`, preview, at, Number(read));
  });
}
function page(unread = false, before?: { at: number; id: number }) {
  return inboxReplies.list.parse(
    notificationRepository(db)({
      type: "notifications.inbox",
      request: { kind: "list", unread, ...(before && { before }) },
    }),
  );
}
it("pages stable timestamp/id cursors, counts unread independently and loads full text only by ID", () => {
  install();
  const at = Date.now();
  seed(130, at);
  const first = page();
  expect(first.items).toHaveLength(50);
  expect(first.unread).toBe(130);
  expect(first.items.every((item) => item.preview.length <= 280)).toBe(true);
  const repo = notificationRepository(db);
  const full = inboxReplies.detail.parse(
    repo({
      type: "notifications.inbox",
      request: { kind: "detail", id: first.items[0]!.id },
    }),
  );
  expect(full!.preview).toBe("😀".repeat(500));
  seed(1, at + 1);
  repo({
    type: "notifications.inbox",
    request: { kind: "read", id: first.items[49]!.id },
  });
  const second = page(false, first.before!);
  expect(second.items).toHaveLength(50);
  expect(
    second.items.some((item) => first.items.some((old) => old.id === item.id)),
  ).toBe(false);
  expect(second.unread).toBe(130);
  expect(page(true).items.every((item) => !item.read)).toBe(true);
  repo({
    type: "notifications.inbox",
    request: { kind: "readThrough", through: first.through },
  });
  expect(page(true).items).toHaveLength(1);
  expect(page().unread).toBe(1);
});
it("migrates a bloated old inbox, preserves other module data, preserves unread and prunes old read items", () => {
  install(3);
  const at = Date.now();
  seed(6_000, at, false, "x");
  seed(2_500, at + 1, true, "x");
  seed(20, at - 31 * 86400_000, true, "old");
  const otherTables = db
    .prepare(
      "SELECT name, sql FROM sqlite_schema WHERE name NOT LIKE 'notifications_%' AND name NOT LIKE 'schema_migrations_notifications' ORDER BY name",
    )
    .all();
  install();
  expect(
    db.prepare("SELECT count(*) AS total FROM notifications_inbox").get()!
      .total,
  ).toBe(8_000);
  expect(
    db
      .prepare(
        "SELECT count(*) AS total FROM notifications_inbox WHERE read = 1",
      )
      .get()!.total,
  ).toBe(2_000);
  expect(
    db
      .prepare(
        "SELECT count(*) AS total FROM notifications_inbox WHERE preview = 'old'",
      )
      .get()!.total,
  ).toBe(0);
  seed(100, at + 2, false, "new");
  expect(
    db.prepare("SELECT count(*) AS total FROM notifications_inbox").get()!
      .total,
  ).toBe(8_100);
  notificationRepository(db)({
    type: "notifications.inbox",
    request: { kind: "readThrough", through: page().through },
  });
  expect(
    db.prepare("SELECT count(*) AS total FROM notifications_inbox").get()!
      .total,
  ).toBe(2_000);
  expect(Number(pruneNotifications(db, at + 32 * 86400_000))).toBe(2_000);
  expect(page().items).toHaveLength(0);
  expect(
    db
      .prepare(
        "SELECT name, sql FROM sqlite_schema WHERE name NOT LIKE 'notifications_%' AND name NOT LIKE 'schema_migrations_notifications' ORDER BY name",
      )
      .all(),
  ).toEqual(otherTables);
  expect(db.prepare("PRAGMA integrity_check").get()!.integrity_check).toBe(
    "ok",
  );
  expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
  install();
  expect(page().items).toHaveLength(0);
});

it("upgrades the prior retention migration and drops the unread cap", () => {
  install(4);
  const at = Date.now();
  // Model the prior ledger and trigger together; the rest of the schema is unchanged.
  db.prepare(
    "UPDATE schema_migrations_notifications SET checksum = ? WHERE version = ?",
  ).run(notificationsSchema.priorChecksums![2]!, 2);
  db.prepare(
    "UPDATE schema_migrations_notifications SET checksum = ? WHERE version = ?",
  ).run(notificationsSchema.priorChecksums![4]!, 4);
  db.exec(`CREATE TRIGGER notifications_cap AFTER INSERT ON notifications_inbox
    BEGIN
      DELETE FROM notifications_inbox WHERE id IN (
        SELECT id FROM notifications_inbox ORDER BY at DESC, id DESC LIMIT -1 OFFSET 5000
      );
    END;`);
  seed(5_000, at);
  install();
  seed(1, at + 1);
  expect(page().unread).toBe(5_001);
  expect(db.prepare("PRAGMA integrity_check").get()!.integrity_check).toBe(
    "ok",
  );
  expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
});
