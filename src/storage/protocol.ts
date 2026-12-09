import { z } from "zod";
import { registryReplies, registryRequest } from "../agent-registry/protocol";

export const storageRequest = z.union([
  registryRequest,
  z.strictObject({ type: z.literal("storage.snapshot") }),
  z.strictObject({ type: z.literal("storage.close") }),
]);
export type StorageRequest = z.infer<typeof storageRequest>;
export const snapshotReply = z.strictObject({ path: z.string() });
export const storageReply = z.union([
  ...Object.values(registryReplies),
  snapshotReply,
  z.null(),
]);
export const storageEvent = z.enum([
  "ready",
  "integrity-failed",
  "startup-failed",
]);
