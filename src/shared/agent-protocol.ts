import { z } from "zod";

export const runSettings = z.strictObject({
  concurrent: z.number().int().min(1).max(16),
  queued: z.number().int().min(0).max(128),
  termGraceMs: z.number().int().min(1).max(60_000).default(3000),
});
export type RunSettings = z.infer<typeof runSettings>;

export const agentSettings = runSettings.extend({
  maxRestarts: z.number().int().min(0).max(32).default(2),
});
export type AgentSettingsInput = z.input<typeof agentSettings>;
export type AgentSettings = z.output<typeof agentSettings>;

export const wallTime = z.number().int().min(100).max(300_000);
const agentId = z.string().min(1).max(128);
const runId = z.uuid();
export const controlCommand = z.discriminatedUnion("type", [
  z.strictObject({
    type: z.literal("stopAgent"),
    agentId,
  }),
  z.strictObject({ type: z.literal("restartAgent"), agentId }),
  z.strictObject({
    type: z.literal("stopSubagent"),
    agentId,
    runId,
  }),
]);
export const shellCommand = z.union([
  controlCommand,
  z.strictObject({
    type: z.literal("demoRun"),
    agentId,
    wallMs: wallTime.optional(),
  }),
]);
export type ShellCommand = z.infer<typeof shellCommand>;

export const agentRequest = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("start"), settings: runSettings }),
  z.strictObject({ type: z.literal("echo"), text: z.string().max(4096) }),
  z.strictObject({ type: z.literal("stopSubagent"), runId }),
  z.strictObject({
    type: z.literal("run"),
    count: z.number().int().min(1).max(32),
    work: z.enum(["idle", "cpu", "tree"]),
    durationMs: z.number().int().min(1).max(300_000),
    wallMs: wallTime.optional(),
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
