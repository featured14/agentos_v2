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
    migrate(connection, [agentRegistrySchema, runtimeSchema], backups);
    const registry = registryRepository(connection);
    const runtimes = runtimeRepository(connection);
    bus.onRequest = (request) => {
      switch (request.type) {
        case "storage.snapshot":
          return { path: snapshot(connection, backups) };
        case "storage.close":
          connection.close();
          setImmediate(() => port.close());
          return null;
        case "runtime.chat.page":
        case "runtime.chat.turn":
        case "runtime.chat.search":
        case "runtime.chat.times":
        case "runtime.chat.get":
        case "runtime.chat.record":
        case "runtime.chat.save":
        case "runtime.list":
        case "runtime.save":
        case "runtime.delete":
        case "runtime.default":
          return runtimes(request);
        default:
          return registry(request);
      }
    };
    port.on("message", (frame: unknown) => void bus.receive(frame));
    bus.emit("ready");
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
