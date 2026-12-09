import { z } from "zod";

export const limitsSchema = z.strictObject({
  concurrent: z.number().int().min(1).max(16),
  queued: z.number().int().min(0).max(128),
  rssMiB: z.number().positive(),
  cpuPercent: z.number().positive(),
  wallMs: z.number().int().min(100).max(300_000),
  heapMiB: z.number().int().min(16).max(1024),
});

export const agentRequest = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("start"), limits: limitsSchema }),
  z.strictObject({ type: z.literal("echo"), text: z.string().max(4096) }),
  z.strictObject({
    type: z.literal("run"),
    count: z.number().int().min(1).max(32),
    work: z.enum(["idle", "cpu", "memory"]),
    durationMs: z.number().int().min(1).max(300_000),
  }),
]);
export type AgentRequest = z.infer<typeof agentRequest>;
export const agentReply = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("ready") }),
  z.strictObject({ type: z.literal("echo"), text: z.string().max(4096) }),
  z.strictObject({
    type: z.literal("accepted"),
    count: z.number().int().nonnegative(),
  }),
]);
export const agentEvent = z.strictObject({
  active: z.number().int().nonnegative(),
  queued: z.number().int().nonnegative(),
  wallExpired: z.number().int().nonnegative(),
});
export type AgentEvent = z.infer<typeof agentEvent>;
