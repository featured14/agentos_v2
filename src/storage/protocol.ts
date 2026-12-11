import { z } from "zod";
import { chatPage, historyHits } from "../shared/chat";
import { registryReplies, registryRequest } from "../agent-registry/protocol";

import { taskReplies, taskRequest } from "../tasks/storage";
import { scheduleReplies, scheduleRequest } from "../scheduler/storage";
import { chatInfo } from "../shared/tasks";
import {
  chatChanged,
  chatContinuation,
  chatCreated,
  chatList,
  chatSession,
  chatTimes,
  chatTurn,
  runtimeRequest,
  runtimeList,
  runtimeWrite,
  unreadCount,
} from "../runtimes/storage";

export const storageRequest = z.union([
  registryRequest,
  runtimeRequest,
  taskRequest,
  scheduleRequest,
  z.strictObject({ type: z.literal("storage.snapshot") }),
  z.strictObject({ type: z.literal("storage.close") }),
]);
export type StorageRequest = z.infer<typeof storageRequest>;
export const snapshotReply = z.strictObject({ path: z.string() });
export const storageReply = z.union([
  ...Object.values(registryReplies),
  snapshotReply,
  runtimeList,
  runtimeWrite,
  chatSession,
  chatPage,
  chatTurn,
  historyHits,
  chatTimes,
  chatList,
  chatCreated,
  chatInfo,
  chatChanged,
  chatContinuation,
  unreadCount,
  ...Object.values(taskReplies),
  ...Object.values(scheduleReplies),
  z.null(),
]);
export const storageEvent = z.enum([
  "ready",
  "integrity-failed",
  "startup-failed",
]);
