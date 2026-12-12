import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import {
  defaultSounds,
  soundSettings,
  inboxItem,
  inboxRequest,
  noticeInput,
  notificationSource,
  type InboxItem,
} from "../shared/notifications";
import { runtimes } from "../shared/runtimes";
import { scheduleTitle } from "../shared/schedule";
import { transaction, type Schema } from "../storage/migrations";

const readRetentionMs = 7 * 24 * 60 * 60 * 1000;
const expiredReadRows =
  "DELETE FROM notifications_inbox WHERE read = 1 AND at <";
const capReadRows = `DELETE FROM notifications_inbox WHERE id IN (
  SELECT id FROM notifications_inbox WHERE read = 1 ORDER BY at DESC, id DESC LIMIT -1 OFFSET 100
)`;

export const notificationsSchema: Schema = {
  id: "notifications",
  dependencies: ["agent_registry", "schedule"],
  migrations: [
    `
    CREATE TABLE notifications_inbox (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      event_key TEXT NOT NULL UNIQUE,
      source TEXT NOT NULL,
      title TEXT NOT NULL,
      preview TEXT NOT NULL,
      at INTEGER NOT NULL,
      late INTEGER NOT NULL DEFAULT 0,
      read INTEGER NOT NULL DEFAULT 0
    ) STRICT;
    CREATE TABLE notifications_settings (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      muted INTEGER NOT NULL
    ) STRICT;
    CREATE TABLE notifications_attempts (
      schedule_id TEXT PRIMARY KEY REFERENCES schedule_items(id) ON DELETE CASCADE,
      incident_run_id TEXT NOT NULL,
      attempts INTEGER NOT NULL
    ) STRICT;
    CREATE TRIGGER notifications_reminder
    AFTER UPDATE OF state ON schedule_runs
    WHEN NEW.state = 'delivered' AND OLD.state <> 'delivered'
    BEGIN
      INSERT INTO notifications_inbox (event_key, source, title, preview, at, late)
      SELECT
        'reminder:' || NEW.agent_id || ':' || NEW.schedule_id || ':' || NEW.id,
        json_object('kind', 'reminder', 'agentId', NEW.agent_id,
          'chatId', NEW.chat_id, 'runId', NEW.id),
        '', coalesce(NEW.payload, s.payload), NEW.ended_at, NEW.late
      FROM schedule_items AS s
      WHERE s.id = NEW.schedule_id AND s.agent_id = NEW.agent_id AND s.action = 'notify'
      ON CONFLICT(event_key) DO NOTHING;
      DELETE FROM notifications_attempts WHERE schedule_id = NEW.schedule_id;
    END;
    `,
    `
    DELETE FROM notifications_inbox
      WHERE json_extract(source, '$.agentId') IS NOT NULL
        AND NOT EXISTS (
          SELECT 1 FROM agents WHERE id = json_extract(source, '$.agentId')
        );
    CREATE TRIGGER notifications_delete_agent
    AFTER DELETE ON agents
    BEGIN
      DELETE FROM notifications_inbox WHERE json_extract(source, '$.agentId') = OLD.id;
    END;
    `,
    `
    ALTER TABLE notifications_settings ADD COLUMN notification_sound TEXT NOT NULL DEFAULT 'wood-tap';
    ALTER TABLE notifications_settings ADD COLUMN message_sound TEXT NOT NULL DEFAULT 'message-chime';
    ALTER TABLE notifications_settings ADD COLUMN message_enabled INTEGER NOT NULL DEFAULT 1;
    `,
    `
    CREATE INDEX notifications_order ON notifications_inbox(at DESC, id DESC);
    CREATE INDEX notifications_unread ON notifications_inbox(read, at DESC, id DESC);
    CREATE TABLE notifications_changes (id INTEGER PRIMARY KEY CHECK(id = 1), revision INTEGER NOT NULL) STRICT;
    INSERT INTO notifications_changes VALUES (1, 0);
    CREATE TRIGGER notifications_inserted AFTER INSERT ON notifications_inbox BEGIN
      UPDATE notifications_changes SET revision = revision + 1 WHERE id = 1;
    END;
    CREATE TRIGGER notifications_deleted AFTER DELETE ON notifications_inbox BEGIN
      UPDATE notifications_changes SET revision = revision + 1 WHERE id = 1;
    END;
    CREATE TRIGGER notifications_read AFTER UPDATE OF read ON notifications_inbox
    WHEN NEW.read <> OLD.read BEGIN
      UPDATE notifications_changes SET revision = revision + 1 WHERE id = 1;
    END;
    `,
    // Future retention policy changes belong in a new migration or runtime pruning.
    `
    DELETE FROM notifications_inbox WHERE read = 1 AND at < CAST(unixepoch('subsec') * 1000 AS INTEGER) - 604800000;
    DELETE FROM notifications_inbox WHERE id IN (
  SELECT id FROM notifications_inbox WHERE read = 1 ORDER BY at DESC, id DESC LIMIT -1 OFFSET 100
);
    DROP TRIGGER notifications_delete_agent;
    CREATE TRIGGER notifications_delete_agent
    AFTER DELETE ON agents
    BEGIN
      DELETE FROM notifications_inbox WHERE read = 1 AND json_extract(source, '$.agentId') = OLD.id;
    END;
    CREATE TRIGGER notifications_cap_read AFTER INSERT ON notifications_inbox
    WHEN NEW.read = 1
    BEGIN
      DELETE FROM notifications_inbox WHERE read = 1 AND at < CAST(unixepoch('subsec') * 1000 AS INTEGER) - 604800000;
      DELETE FROM notifications_inbox WHERE id IN (
  SELECT id FROM notifications_inbox WHERE read = 1 ORDER BY at DESC, id DESC LIMIT -1 OFFSET 100
);
    END;
    `,
  ],
};

export const notificationStorageRequest = z.discriminatedUnion("type", [
  z.strictObject({
    type: z.literal("notifications.inbox"),
    request: inboxRequest,
  }),
  z.strictObject({
    type: z.literal("notifications.notice"),
    notice: noticeInput,
    at: z.number().int(),
  }),
  z.strictObject({
    type: z.literal("notifications.delivered"),
    agentId: z.uuid(),
    scheduleId: z.uuid(),
    runId: z.string().min(1).max(200),
  }),
]);

export function notificationRepository(db: DatabaseSync) {
  function item(row: Record<string, unknown>): InboxItem {
    const source = notificationSource.parse(JSON.parse(String(row.source)));
    return inboxItem.parse({
      id: row.id,
      source,
      title:
        source.kind === "reminder"
          ? scheduleTitle(String(row.preview))
          : row.title,
      preview: row.preview,
      at: row.at,
      late: row.late === 1,
      read: row.read === 1,
    });
  }

  function sounds() {
    const row = db
      .prepare("SELECT * FROM notifications_settings WHERE id = 1")
      .get();
    if (!row) return defaultSounds;
    return soundSettings.parse({
      notificationSound: row.notification_sound,
      notificationEnabled: row.muted !== 1,
      messageSound: row.message_sound,
      messageEnabled: row.message_enabled === 1,
    });
  }
  return (input: z.infer<typeof notificationStorageRequest>) => {
    switch (input.type) {
      case "notifications.delivered": {
        const row = db
          .prepare(
            "SELECT id, source, substr(title, 1, 160) AS title, substr(preview, 1, 280) AS preview, at, late, read FROM notifications_inbox WHERE event_key = ?",
          )
          .get(`reminder:${input.agentId}:${input.scheduleId}:${input.runId}`);
        return row
          ? item({ ...row, preview: String(row.preview).slice(0, 280) })
          : null;
      }
      case "notifications.notice":
        return transaction(db, () => {
          const { notice, at } = input;
          const update = notice.kind === "update";
          let key: string;
          if (update)
            key = notice.runtime
              ? `update:${notice.runtime}:${notice.version}`
              : `update:${notice.version}`;
          else {
            const attempt = db
              .prepare(
                `
              INSERT INTO notifications_attempts (schedule_id, incident_run_id, attempts)
              SELECT r.schedule_id, r.id, 1
              FROM schedule_runs AS r JOIN schedule_items AS s
                ON s.id = r.schedule_id AND s.agent_id = r.agent_id
              WHERE r.id = ? AND r.schedule_id = ? AND r.agent_id = ?
                AND r.state = 'started' AND s.action = 'notify'
              ON CONFLICT(schedule_id) DO UPDATE SET attempts = min(attempts + 1, 3)
              RETURNING attempts, incident_run_id
            `,
              )
              .get(notice.runId, notice.scheduleId, notice.agentId);
            if (attempt?.attempts !== 3) return null;
            key = `delivery:${notice.agentId}:${notice.scheduleId}:${attempt.incident_run_id}`;
          }
          const source = update
            ? {
                kind: "update",
                ...(notice.runtime && { runtime: notice.runtime }),
              }
            : {
                kind: "delivery",
                agentId: notice.agentId,
                scheduleId: notice.scheduleId,
              };
          const row = db
            .prepare(
              `
            INSERT INTO notifications_inbox (event_key, source, title, preview, at)
            VALUES (?, ?, ?, ?, ?) ON CONFLICT(event_key) DO NOTHING RETURNING *
          `,
            )
            .get(
              key,
              JSON.stringify(source),
              update ? "New version available" : "Reminder delivery blocked",
              update
                ? notice.runtime
                  ? `${runtimes[notice.runtime].label} ${notice.version} is ready to install.`
                  : `AgentOS ${notice.version} is available.`
                : "Check the reminder’s destination in Schedule.",
              at,
            );
          return row ? item(row) : null;
        });
      case "notifications.inbox": {
        const { request } = input;
        switch (request.kind) {
          case "list": {
            const { before, unread } = request;
            const rows = db
              .prepare(
                `
              SELECT id, source, substr(title, 1, 160) AS title, substr(preview, 1, 280) AS preview, at, late, read
              FROM notifications_inbox
              WHERE ${unread ? "read = 0" : "1"}
                ${before ? "AND (at, id) < (?, ?)" : ""}
              ORDER BY at DESC, id DESC LIMIT 51
            `,
              )
              .all(...(before ? [before.at, before.id] : []));
            const more = rows.length > 50;
            const items = rows
              .slice(0, 50)
              .map((row) =>
                item({ ...row, preview: String(row.preview).slice(0, 280) }),
              );
            const last = items.at(-1);
            return {
              items,
              before: more && last ? { at: last.at, id: last.id } : null,
              unread: Number(
                db
                  .prepare(
                    "SELECT count(*) AS total FROM notifications_inbox WHERE read = 0",
                  )
                  .get()!.total,
              ),
              through: Number(
                db
                  .prepare(
                    "SELECT coalesce(max(id), 0) AS id FROM notifications_inbox",
                  )
                  .get()!.id,
              ),
            };
          }
          case "detail": {
            const row = db
              .prepare("SELECT * FROM notifications_inbox WHERE id = ?")
              .get(request.id);
            return row ? item(row) : null;
          }
          case "sounds":
            return sounds();
          case "setSounds":
            return transaction(db, () => {
              const next = { ...sounds(), ...request.settings };
              db.prepare(
                `INSERT INTO notifications_settings
                  (id, muted, notification_sound, message_sound, message_enabled)
                VALUES (1, ?, ?, ?, ?)
                ON CONFLICT(id) DO UPDATE SET
                  muted = excluded.muted,
                  notification_sound = excluded.notification_sound,
                  message_sound = excluded.message_sound,
                  message_enabled = excluded.message_enabled`,
              ).run(
                Number(!next.notificationEnabled),
                next.notificationSound,
                next.messageSound,
                Number(next.messageEnabled),
              );
              return next;
            });
          case "open": {
            const row = db
              .prepare("SELECT source FROM notifications_inbox WHERE id = ?")
              .get(request.id);
            return row
              ? notificationSource.parse(JSON.parse(String(row.source)))
              : null;
          }
          case "read":
          case "readThrough":
            return transaction(db, () => {
              db.prepare(
                `UPDATE notifications_inbox SET read = 1 WHERE ${request.kind === "read" ? "id = ?" : "id <= ?"} AND read = 0`,
              ).run(request.kind === "read" ? request.id : request.through);
              // Prune once per transaction, including bulk reads.
              pruneNotifications(db);
              db.exec(capReadRows);
              return null;
            });
        }
      }
    }
  };
}

/** Expires read rows in the storage worker during maintenance and read updates. */
export function pruneNotifications(db: DatabaseSync, now = Date.now()) {
  return db.prepare(`${expiredReadRows} ?`).run(now - readRetentionMs).changes;
}
