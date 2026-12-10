import { z } from "zod";
import { chatHistory } from "../shared/chat";
import { registryReplies, registryRequest } from "../agent-registry/protocol";

import {
  chatSession,
  chatTimes,
  runtimeRequest,
  runtimeList,
  runtimeWrite,
} from "../runtimes/storage";

export const storageRequest = z.union([
  registryRequest,
  runtimeRequest,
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
  chatHistory,
  chatTimes,
  z.null(),
]);
export const storageEvent = z.enum([
  "ready",
  "integrity-failed",
  "startup-failed",
]);
