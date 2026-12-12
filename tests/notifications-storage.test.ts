import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, expect, it } from "vitest";
import { agentRegistrySchema } from "../src/agent-registry/migrations";
import { registryRepository } from "../src/agent-registry/repository";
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
const dayMs = 24 * 60 * 60 * 1000;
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
it("preserves the published retention migration checksum", () => {
  install(5);
  expect(
    db
      .prepare(
        "SELECT checksum FROM schema_migrations_notifications WHERE version = 5",
      )
      .get(),
  ).toEqual({
    checksum:
      "6f515e169ebec96b57dd1d38646b8de0de637856af7762104353261f6b530371",
  });
});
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
  seed(6_000, at - 8 * dayMs, false, "old unread");
  seed(2_500, at + 1, true, "x");
  seed(20, at - 8 * dayMs, true, "old");
  const otherTables = db
    .prepare(
      "SELECT name, sql FROM sqlite_schema WHERE name NOT LIKE 'notifications_%' AND name NOT LIKE 'schema_migrations_notifications' ORDER BY name",
    )
    .all();
  install();
  expect(
    db.prepare("SELECT count(*) AS total FROM notifications_inbox").get()!
      .total,
  ).toBe(6_100);
  expect(
    db
      .prepare(
        "SELECT count(*) AS total FROM notifications_inbox WHERE read = 1",
      )
      .get()!.total,
  ).toBe(100);
  expect(page().items[0]!.id).toBe(8_500);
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
  ).toBe(6_200);
  notificationRepository(db)({
    type: "notifications.inbox",
    request: { kind: "readThrough", through: page().through },
  });
  expect(
    db.prepare("SELECT count(*) AS total FROM notifications_inbox").get()!
      .total,
  ).toBe(100);
  expect(page().items.every((item) => item.preview === "new")).toBe(true);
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
  expect(
    db.prepare("SELECT count(*) AS total FROM notifications_inbox").get()!
      .total,
  ).toBe(100);
});

it("expires read items after seven days from delivery and leaves old unread items alone", () => {
  install();
  const at = Date.now();
  seed(1, at - 8 * dayMs, true, "expired on insert");
  expect(page().items).toEqual([]);
  seed(1, at - 8 * dayMs, false, "expired when read");
  seed(1, at, true, "recent read");
  expect(Number(pruneNotifications(db, at + 7 * dayMs))).toBe(0);
  expect(Number(pruneNotifications(db, at + 7 * dayMs + 1))).toBe(1);
  const unread = page();
  expect(unread.items.map((item) => item.preview)).toEqual([
    "expired when read",
  ]);
  notificationRepository(db)({
    type: "notifications.inbox",
    request: { kind: "read", id: unread.items[0]!.id },
  });
  expect(page().items).toEqual([]);
});

it("keeps the newest 100 read inserts even when they share a delivery timestamp", () => {
  install();
  const at = Date.now();
  seed(101, at, true, "recent");
  seed(1, at - 1, true, "older");
  const rows = db
    .prepare("SELECT id FROM notifications_inbox ORDER BY id")
    .all();
  expect(rows).toEqual(Array.from({ length: 100 }, (_, i) => ({ id: i + 2 })));
});

it("keeps the published checksum and preserves unread items when their agent is deleted", () => {
  install(4);
  const at = Date.now();
  expect(
    db
      .prepare(
        "SELECT checksum FROM schema_migrations_notifications WHERE version = 2",
      )
      .get()!.checksum,
  ).toBe("cbc0e836f332dc81298ac164ad713fdeba9c1c6f5280a7b3163e97846127c055");
  db.exec("INSERT INTO agents (id) VALUES ('present')");
  db.prepare(
    `
    INSERT INTO notifications_inbox(event_key, source, title, preview, at, read)
    VALUES ('unread', '{"agentId":"present"}', '', '', ?, 0),
           ('read', '{"agentId":"present"}', '', '', ?, 1)
  `,
  ).run(at, at);
  seed(1, at - 8 * dayMs, true, "expired before migration");
  install();
  expect(
    db.prepare("SELECT event_key FROM notifications_inbox ORDER BY id").all(),
  ).toEqual([{ event_key: "unread" }, { event_key: "read" }]);
  registryRepository(db)({ type: "registry.delete", agentId: "present" });
  expect(db.prepare("SELECT event_key FROM notifications_inbox").all()).toEqual(
    [{ event_key: "unread" }],
  );
  expect(db.prepare("PRAGMA integrity_check").get()!.integrity_check).toBe(
    "ok",
  );
  expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
});
