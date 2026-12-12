import {
  inboxItem,
  inboxReplies,
  type InboxRequest,
  type NoticeInput,
  type SoundSettings,
} from "../shared/notifications";
import { quota, usageHistory } from "../shared/usage";
import { usageObservation } from "../usage/storage";
import { Worker } from "node:worker_threads";
import { z } from "zod";
import {
  registryReplies,
  type RegistryRequest,
} from "../agent-registry/protocol";
import { Bus } from "../core/bus";
import { chatPage, historyHits, type HistoryQuery } from "../shared/chat";
import type { Manifest } from "../core/modules";
import {
  snapshotReply,
  storageEvent,
  storageReply,
  storageRequest,
} from "./protocol";

import { taskReplies, type TaskRequest } from "../tasks/storage";
import {
  scheduleReplies,
  type ScheduleStorageRequest,
} from "../scheduler/storage";
import { chatInfo } from "../shared/tasks";
import {
  chatChanged,
  chatContinuation,
  chatCreated,
  chatList,
  chatSession,
  chatTimes,
  chatTurn,
  runtimeList,
  runtimeWrite,
  unreadCount,
  type RuntimeRequest,
} from "../runtimes/storage";

export const storageManifest: Manifest = {
  id: "storage",
  version: "0.1.0",
  dependencies: [],
  provides: ["agent.registry", "runtime.storage"],
  requires: [],
};

export function loadStorage(workerPath: string, databasePath: string) {
  let worker: Worker | undefined;
  let bus:
    | Bus<
        z.infer<typeof storageRequest>,
        z.infer<typeof storageReply>,
        z.infer<typeof storageEvent>
      >
    | undefined;
  let failure: string | null = null;
  let ready = false;
  let startup: Promise<void> | undefined;
  let shutdown: Promise<void> | undefined;

  async function call<T>(
    request: z.infer<typeof storageRequest>,
    schema: z.ZodType<T>,
    timeoutMs?: number | null,
  ): Promise<T> {
    if (!ready || !bus || shutdown) throw new Error("Storage unavailable");
    return schema.parse(await bus.call(request, timeoutMs));
  }

  return {
    notifications: {
      sounds: () =>
        call(
          { type: "notifications.inbox", request: { kind: "sounds" } },
          inboxReplies.sounds,
        ),
      setSounds: (settings: Partial<SoundSettings>) =>
        call(
          {
            type: "notifications.inbox",
            request: { kind: "setSounds", settings },
          },
          inboxReplies.setSounds,
        ),
      list: () =>
        call(
          { type: "notifications.inbox", request: { kind: "list" } },
          inboxReplies.list,
        ),
      open: (id: number) =>
        call(
          { type: "notifications.inbox", request: { kind: "open", id } },
          inboxReplies.open,
        ),
      write: (
        request: Exclude<
          InboxRequest,
          { kind: "list" | "open" | "sounds" | "setSounds" }
        >,
      ) => call({ type: "notifications.inbox", request }, z.null()),
      notice: (notice: NoticeInput, at: number) =>
        call(
          { type: "notifications.notice", notice, at },
          inboxItem.nullable(),
        ),
      delivered: (agentId: string, scheduleId: string, runId: string) =>
        call(
          { type: "notifications.delivered", agentId, scheduleId, runId },
          inboxItem.nullable(),
        ),
    },
    latestUsage: (account: string) =>
      call({ type: "usage.latest", account }, z.array(quota)),
    usageHistory: (now: number, accounts?: string[]) =>
      call(
        { type: "usage.history", now, ...(accounts && { accounts }) },
        usageHistory,
      ),
    pruneUsage: (now: number) =>
      call({ type: "usage.prune", now }, z.boolean()),
    observeUsage: (request: z.infer<typeof usageObservation>) =>
      call({ type: "usage.observe", ...request }, z.boolean()),
    runtimes: {
      list: () => call({ type: "runtime.list" }, runtimeList),
      write: (
        request: Exclude<
          RuntimeRequest,
          {
            type:
              | "runtime.list"
              | "runtime.chat.get"
              | "runtime.chat.list"
              | "runtime.chat.create"
              | "runtime.chat.info"
              | "runtime.chat.rename"
              | "runtime.chat.discard"
              | "runtime.chat.read"
              | "runtime.chat.unread"
              | "runtime.chat.ofTurn"
              | "runtime.chat.page"
              | "runtime.chat.turn"
              | "runtime.chat.search"
              | "runtime.chat.times"
              | "runtime.chat.continuation";
          }
        >,
      ) => call(request, runtimeWrite, null),
    },
    /** A page of one of the agent's chats, newest page first: pass the
     *  previous page's `before` to get the one before it. `remembered` keeps
     *  only turns with memory on. */
    chatPage: (
      agentId: string,
      chatId: string,
      page: { before?: number; limit: number; remembered?: true },
    ) =>
      call({ type: "runtime.chat.page", agentId, chatId, ...page }, chatPage),
    /** One of the agent's turns; with `projectId`, only from that project. */
    chatTurn: (
      agentId: string,
      turnId: string,
      scope: { remembered?: true; projectId?: string } = {},
    ) =>
      call(
        {
          type: "runtime.chat.turn",
          agentId,
          turnId,
          ...(scope.remembered && { remembered: scope.remembered }),
          ...(scope.projectId && { projectId: scope.projectId }),
        },
        chatTurn,
      ),
    /** Searches the agent's remembered messages inside the storage worker,
     *  in one project's chats when `projectId` is given. */
    chatSearch: (agentId: string, query: HistoryQuery, projectId?: string) =>
      call(
        {
          type: "runtime.chat.search",
          agentId,
          ...query,
          ...(projectId && { projectId }),
        },
        historyHits,
        // A long history scan may take longer than a keyed read.
        15_000,
      ),
    /** [turn ID, sentAt] pairs of the agent's turns, or of `turnIds`. */
    chatTimes: (agentId: string, turnIds?: string[]) =>
      call(
        { type: "runtime.chat.times", agentId, ...(turnIds && { turnIds }) },
        chatTimes,
      ),
    chatSession: (agentId: string, chatId: string, binding: string) =>
      call({ type: "runtime.chat.get", agentId, chatId, binding }, chatSession),
    /** The continuation note a compaction left for the chat's next turn. */
    chatContinuation: (agentId: string, chatId: string, memoryOff: boolean) =>
      call(
        { type: "runtime.chat.continuation", agentId, chatId, memoryOff },
        chatContinuation,
      ),
    chats: {
      list: (agentId: string) =>
        call({ type: "runtime.chat.list", agentId }, chatList),
      create: (
        agentId: string,
        chatId: string,
        projectId: string,
        title = "",
      ) =>
        call(
          {
            type: "runtime.chat.create",
            agentId,
            chatId,
            projectId,
            title,
            now: Date.now(),
          },
          chatCreated,
          null,
        ),
      info: (agentId: string, chatId: string) =>
        call({ type: "runtime.chat.info", agentId, chatId }, chatInfo),
      /** Retitles a chat; with `ifTitle`, only while it has that title. */
      rename: (
        agentId: string,
        chatId: string,
        title: string,
        ifTitle?: string,
      ) =>
        call(
          {
            type: "runtime.chat.rename",
            agentId,
            chatId,
            title,
            ...(ifTitle !== undefined && { ifTitle }),
          },
          chatChanged,
          null,
        ),
      /** Removes a chat without messages (never the agent's only chat). */
      discard: (agentId: string, chatId: string) =>
        call(
          { type: "runtime.chat.discard", agentId, chatId },
          chatChanged,
          null,
        ),
      read: (agentId: string, chatId: string, after?: number) =>
        call(
          {
            type: "runtime.chat.read",
            agentId,
            chatId,
            now: Date.now(),
            after,
          },
          chatChanged,
          null,
        ),
      /** Unread replies in the agent's chats of active projects. */
      unread: (agentId: string, chatId?: string) =>
        call(
          { type: "runtime.chat.unread", agentId, ...(chatId && { chatId }) },
          unreadCount,
        ),
      /** The chat of one of the agent's turns, or null. */
      ofTurn: (agentId: string, turnId: string) =>
        call({ type: "runtime.chat.ofTurn", agentId, turnId }, chatSession),
    },
    /** Projects and the agent's task board (see src/tasks). */
    tasks: <T extends TaskRequest>(request: T) =>
      call(
        request,
        taskReplies[request.type] as unknown as z.ZodType<
          z.infer<(typeof taskReplies)[T["type"]]>
        >,
        null,
      ),
    /** The agents' schedules (see src/scheduler). */
    schedule: <T extends ScheduleStorageRequest>(request: T) =>
      call(
        request,
        scheduleReplies[request.type] as unknown as z.ZodType<
          z.infer<(typeof scheduleReplies)[T["type"]]>
        >,
        null,
      ),
    registry: {
      create: (
        input: Omit<
          Extract<RegistryRequest, { type: "registry.create" }>,
          "type"
        >,
      ) =>
        call(
          { ...input, type: "registry.create" },
          registryReplies["registry.create"],
          null,
        ),
      list: (after?: string, limit = 100) =>
        call(
          { type: "registry.list", after, limit },
          registryReplies["registry.list"],
        ),
      get: (agentId: string, revisionId?: string) =>
        call(
          { type: "registry.get", agentId, revisionId },
          registryReplies["registry.get"],
        ),
      activate: (agentId: string, revisionId: string, enabled: boolean) =>
        call(
          { type: "registry.activate", agentId, revisionId, enabled },
          registryReplies["registry.activate"],
          null,
        ),
      delete: (agentId: string) =>
        call(
          { type: "registry.delete", agentId },
          registryReplies["registry.delete"],
          null,
        ),
    },
    snapshot: () => call({ type: "storage.snapshot" }, snapshotReply, null),
    get failure() {
      return failure;
    },
    health: (): "healthy" | "degraded" => (ready ? "healthy" : "degraded"),
    async retry() {
      if (ready) return;
      await this.stop();
      startup = shutdown = undefined;
      failure = null;
      await this.start();
    },
    start() {
      startup ??= new Promise<void>((resolve) => {
        let peer: Worker;
        try {
          peer = new Worker(workerPath, { workerData: databasePath });
        } catch {
          failure = "Storage worker could not start. No writes are available.";
          resolve();
          return;
        }
        worker = peer;
        const connection = new Bus(
          (frame) => peer.postMessage(frame),
          storageRequest,
          storageReply,
          storageEvent,
        );
        bus = connection;
        peer.on("message", (frame: unknown) => void connection.receive(frame));
        // Worker errors are followed by exit, which updates health and rejects calls.
        peer.on("error", () => {});
        peer.once("exit", () => {
          ready = false;
          connection.close();
          worker = undefined;
          if (!shutdown)
            failure ??= "Storage worker exited. No writes are available.";
          resolve();
        });
        connection.onEvent = (status) => {
          if (status === "ready") ready = true;
          else
            failure =
              status === "integrity-failed"
                ? "Storage integrity check failed. Writes are disabled."
                : "Storage startup or migration failed. Writes are disabled.";
          resolve();
        };
      });
      return startup;
    },
    stop() {
      shutdown ??= (async () => {
        const peer = worker;
        if (!peer) return;
        if (ready && bus) {
          const exited = new Promise<void>((resolve) =>
            peer.once("exit", () => resolve()),
          );
          try {
            await bus.call({ type: "storage.close" });
            await exited;
            return;
          } catch {
            // If graceful shutdown fails, terminate the worker below.
          }
        }
        await peer.terminate();
      })();
      return shutdown;
    },
  };
}
