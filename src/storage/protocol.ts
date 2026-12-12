import { inboxItem, inboxReplies } from "../shared/notifications";
import { notificationStorageRequest } from "../notifications/storage";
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

import { quota, usageHistory } from "../shared/usage";
import { usageRequest } from "../usage/storage";

export const storageRequest = z.union([
  registryRequest,
  runtimeRequest,
  taskRequest,
  scheduleRequest,
  notificationStorageRequest,
  usageRequest,
  z.strictObject({ type: z.literal("storage.snapshot") }),
  z.strictObject({ type: z.literal("storage.close") }),
]);
export type StorageRequest = z.infer<typeof storageRequest>;
export const snapshotReply = z.strictObject({ path: z.string() });
export const storageReply = z.union([
  ...Object.values(registryReplies),
  snapshotReply,
  usageHistory,
  z.array(quota).max(2),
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
  inboxItem,
  z.boolean(),
  ...Object.values(inboxReplies),
  z.null(),
]);
export const storageEvent = z.enum([
  "ready",
  "inbox-changed",
  "integrity-failed",
  "startup-failed",
]);
