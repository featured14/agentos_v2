import {
  notificationRepository,
  notificationsSchema,
  pruneNotifications,
} from "../notifications/storage";
import { closeSync, mkdirSync, openSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { parentPort, workerData, type MessagePort } from "node:worker_threads";
import { z } from "zod";
import { agentRegistrySchema } from "../agent-registry/migrations";
import { registryRepository } from "../agent-registry/repository";
import { Bus } from "../core/bus";
import { runtimeSchema } from "../runtimes/migrations";
import { runtimeRepository } from "../runtimes/storage";
import { projectsSchema, tasksSchema } from "../tasks/migrations";
import { taskRepository } from "../tasks/repository";
import { scheduleSchema } from "../scheduler/migrations";
import { scheduleRepository } from "../scheduler/repository";
import { usageRepository, usageSchema } from "../usage/storage";
import { migrate, snapshot } from "./migrations";
import { storageEvent, storageReply, storageRequest } from "./protocol";

function start(port: MessagePort) {
  const path = z.string().min(1).parse(workerData);
  const directory = dirname(path);
  const backups = join(directory, "storage-backups");
  const bus = new Bus(
    (frame) => port.postMessage(frame),
    storageRequest,
    storageReply,
    storageEvent,
  );
  let db: DatabaseSync | undefined;
  let failure: "startup-failed" | "integrity-failed" = "startup-failed";
  try {
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    closeSync(openSync(path, "a", 0o600));
    db = new DatabaseSync(path, { enableForeignKeyConstraints: true });
    const connection = db;
    connection.exec("PRAGMA busy_timeout = 1500");
    failure = "integrity-failed";
    const check = connection.prepare("PRAGMA quick_check").all();
    if (check.length !== 1 || check[0]?.quick_check !== "ok")
      throw new Error("SQLite quick_check failed");

    failure = "startup-failed";
    if (
      connection.prepare("PRAGMA journal_mode = WAL").get()?.journal_mode !==
      "wal"
    )
      throw new Error("Could not enable WAL");
    connection.exec("PRAGMA synchronous = FULL");
    migrate(
      connection,
      [
        agentRegistrySchema,
        projectsSchema,
        tasksSchema,
        runtimeSchema,
        scheduleSchema,
        notificationsSchema,
        usageSchema,
      ],
      backups,
    );
    const registry = registryRepository(connection);
    const runtimes = runtimeRepository(connection);
    const tasks = taskRepository(connection);
    const usage = usageRepository(connection);
    const schedules = scheduleRepository(connection);
    const notifications = notificationRepository(connection);
    let revision = -1;
    let warnedAboutUnread = false;
    const unreadOverLimit = connection.prepare(
      "SELECT 1 FROM notifications_inbox WHERE read = 0 LIMIT 1 OFFSET 5000",
    );
    const publishInbox = () => {
      const next = Number(
        connection
          .prepare("SELECT revision FROM notifications_changes WHERE id = 1")
          .get()!.revision,
      );
      if (next !== revision) {
        revision = next;
        const overLimit = Boolean(unreadOverLimit.get());
        if (overLimit && !warnedAboutUnread)
          console.warn("Notification inbox has more than 5,000 unread items.");
        warnedAboutUnread = overLimit;
        bus.emit("inbox-changed");
      }
    };
    pruneNotifications(connection);
    const maintenance = setInterval(() => {
      pruneNotifications(connection);
      publishInbox();
    }, 60_000);
    maintenance.unref();
    // Coalesce all trigger changes, including cascaded deletions and read retention.
    let publishPending = false;
    bus.onRequest = (request) => {
      if (request.type !== "storage.close" && !publishPending) {
        publishPending = true;
        setImmediate(() => {
          publishPending = false;
          if (db) publishInbox();
        });
      }
      switch (request.type) {
        case "notifications.inbox":
        case "notifications.notice":
        case "notifications.delivered":
          return notifications(request);
        case "storage.snapshot":
          return { path: snapshot(connection, backups) };
        case "storage.close":
          clearInterval(maintenance);
          db = undefined;
          connection.close();
          setImmediate(() => port.close());
          return null;
        case "usage.history":
        case "usage.latest":
        case "usage.observe":
        case "usage.prune":
          return usage.request(request);
        case "runtime.chat.page":
        case "runtime.chat.turn":
        case "runtime.chat.search":
        case "runtime.chat.times":
        case "runtime.chat.get":
        case "runtime.chat.list":
        case "runtime.chat.create":
        case "runtime.chat.info":
        case "runtime.chat.ofTurn":
        case "runtime.chat.rename":
        case "runtime.chat.discard":
        case "runtime.chat.read":
        case "runtime.chat.unread":
        case "runtime.chat.record":
        case "runtime.chat.save":
        case "runtime.chat.compact":
        case "runtime.chat.continuation":
        case "runtime.list":
        case "runtime.save":
        case "runtime.delete":
        case "runtime.default":
          return runtimes(request);
        case "project.list":
        case "project.create":
        case "project.archive":
        case "project.restore":
        case "task.board":
        case "task.archive":
        case "task.get":
        case "task.create":
        case "task.update":
        case "task.comment":
        case "task.find":
        case "task.archiveDue":
        case "task.feed":
          return tasks(request);
        case "schedule.create":
        case "schedule.continue":
        case "schedule.list":
        case "schedule.get":
        case "schedule.edit":
        case "schedule.pause":
        case "schedule.resume":
        case "schedule.cancel":
        case "schedule.runNow":
        case "schedule.history":
        case "schedule.limits":
        case "schedule.marks":
        case "schedule.notes":
        case "schedule.due":
        case "schedule.advance":
        case "schedule.expire":
        case "schedule.pending":
        case "schedule.begin":
        case "schedule.release":
        case "schedule.deliver":
        case "schedule.finish":
        case "schedule.unblock":
        case "schedule.nextWake":
        case "schedule.recover":
        case "schedule.isWake":
        case "schedule.running":
          // Validated against scheduleReplies by the caller.
          return schedules(request) as z.infer<typeof storageReply>;
        default:
          return registry(request);
      }
    };
    port.on("message", (frame: unknown) => void bus.receive(frame));
    bus.emit("ready");
    publishInbox();
  } catch (error) {
    console.error(
      "Storage startup failed",
      error instanceof Error ? error.message : String(error),
    );
    db?.close();
    bus.emit(failure);
    port.close();
  }
}

if (!parentPort) throw new Error("Storage must start in a worker");
start(parentPort);
