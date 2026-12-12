import { z } from "zod";
import { runtimeId } from "../../shared/runtimes";
import {
  runtimeUpdateAction,
  type RuntimeInstall,
} from "../../shared/runtime-updates";
import { stableVersion } from "./catalog";
import { networkRequest, networkReply } from "./network";

const version = z.strictObject({ version: stableVersion });
const installed = version.extend({
  path: z.string().min(1).max(4096),
  target: z.string().regex(/^[A-Za-z0-9-]{1,80}$/),
  verifiedAt: z.iso.datetime(),
  quarantined: z.boolean(),
  source: z.url().max(4096),
});
const message = z.string().max(4096);
export const installStatus: z.ZodType<RuntimeInstall> = z.strictObject({
  runtime: runtimeId,
  phase: z.enum(["missing", "installing", "ready", "repairing", "error"]),
  current: installed.optional(),
  previous: version.optional(),
  channel: z.literal("stable"),
  checking: z.boolean().optional(),
  setupRequired: z.boolean().optional(),
  update: version
    .extend({
      phase: z.enum(["downloading", "verifying", "ready", "retry", "failed"]),
      progress: z.number().min(0).max(1).optional(),
      error: message.optional(),
    })
    .optional(),
  waiting: version.optional(),
  latestVersion: stableVersion.optional(),
  lastCheckedAt: z.iso.datetime().optional(),
  checkError: message.optional(),
  error: message.optional(),
  newerThanTested: z.boolean().optional(),
  rolledBack: z.boolean().optional(),
  diskBytes: z.number().int().nonnegative(),
  activeTurns: z.number().int().nonnegative(),
});
export const retainedVersions = z.strictObject({
  claude: z.array(stableVersion).max(1000),
  codex: z.array(stableVersion).max(1000),
});
export type RetainedVersions = z.infer<typeof retainedVersions>;
export const kernelRequest = z.discriminatedUnion("type", [
  z.strictObject({
    type: z.literal("retire"),
    runtime: runtimeId,
    version: stableVersion,
  }),
  ...networkRequest.options,
]);
export const kernelReply = z.union([
  z.strictObject({ retired: z.boolean() }),
  networkReply,
]);
export type KernelRequest = z.infer<typeof kernelRequest>;
export type KernelReply = z.infer<typeof kernelReply>;
export const managedRequest = z.discriminatedUnion("type", [
  z.strictObject({
    type: z.literal("start"),
    data: z.string().min(1).max(4096),
    retained: retainedVersions,
    published: retainedVersions,
  }),
  z.strictObject({ type: z.literal("action"), action: runtimeUpdateAction }),
  z.strictObject({ type: z.literal("retained"), retained: retainedVersions }),
]);
export const managedReply = z.strictObject({ type: z.enum(["ready", "ok"]) });
export const managedEvent = z.strictObject({
  type: z.literal("status"),
  status: z.strictObject({ claude: installStatus, codex: installStatus }),
  initialized: z.strictObject({ claude: z.boolean(), codex: z.boolean() }),
});
export type ManagedRequest = z.infer<typeof managedRequest>;
export type ManagedReply = z.infer<typeof managedReply>;
export type ManagedEvent = z.infer<typeof managedEvent>;
