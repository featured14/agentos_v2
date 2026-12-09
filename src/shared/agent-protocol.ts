import { z } from "zod";

export const runSettings = z.strictObject({
  concurrent: z.number().int().min(1).max(16),
  queued: z.number().int().min(0).max(128),
});
export type RunSettings = z.infer<typeof runSettings>;

const runId = z.uuid();
export const stopCommand = z.discriminatedUnion("type", [
  z.strictObject({
    type: z.literal("stopAgent"),
    agentId: z.string().min(1).max(128),
  }),
  z.strictObject({
    type: z.literal("stopSubagent"),
    agentId: z.string().min(1).max(128),
    runId,
  }),
]);
export type StopCommand = z.infer<typeof stopCommand>;

export const agentRequest = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("start"), settings: runSettings }),
  z.strictObject({ type: z.literal("echo"), text: z.string().max(4096) }),
  z.strictObject({ type: z.literal("stopSubagent"), runId }),
  z.strictObject({
    type: z.literal("run"),
    count: z.number().int().min(1).max(32),
    work: z.enum(["idle", "cpu"]),
    durationMs: z.number().int().min(1).max(300_000),
    wallMs: z.number().int().min(100).max(300_000).optional(),
  }),
]);
export type AgentRequest = z.infer<typeof agentRequest>;
export const agentReply = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("ready") }),
  z.strictObject({ type: z.literal("echo"), text: z.string().max(4096) }),
  z.strictObject({ type: z.literal("stopped"), found: z.boolean() }),
  z.strictObject({
    type: z.literal("accepted"),
    count: z.number().int().nonnegative(),
  }),
]);

const subagentStatus = z.strictObject({
  id: runId,
  pid: z.number().int().min(2),
  stopping: z.boolean(),
});
export type SubagentStatus = z.infer<typeof subagentStatus>;
export const agentEvent = z.strictObject({
  subagents: z.array(subagentStatus).max(16),
  queued: z.number().int().min(0).max(128),
});
export type AgentEvent = z.infer<typeof agentEvent>;
