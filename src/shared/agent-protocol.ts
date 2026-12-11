import { z } from "zod";
import { chatRequest, compactionNote, turnEvent } from "./chat";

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

const absolute = z
  .string()
  .min(1)
  .max(4096)
  .regex(/^\/[^\0]*$/);
/** What a main agent's chat runtime needs from the kernel at startup. */
export const chatSettings = z.strictObject({
  agentId: z.uuid(),
  /** The app data folder (agent homes, runtime state). */
  data: absolute,
  /** The user's home folder, for the Seatbelt policy. */
  home: absolute,
  /** The app bundle or checkout, write-protected in the Seatbelt policy. */
  app: absolute,
  tempDir: absolute,
  executableDirs: z.array(absolute).max(64),
  /** Default workspace parent when an agent has no granted folder. */
  workspaceRoot: absolute,
  /** The `agentos` MCP stdio helper, or absent when tools are off. */
  toolHelper: absolute.optional(),
  /** Whether the kernel serves memory (recall and the memory tools). */
  memory: z.boolean().optional(),
});
export type ChatSettings = z.infer<typeof chatSettings>;

export const agentRequest = z.discriminatedUnion("type", [
  z.strictObject({
    type: z.literal("start"),
    settings: runSettings,
    chat: chatSettings.optional(),
  }),
  z.strictObject({
    type: z.literal("turn.start"),
    request: chatRequest,
    /** Whether the kernel's Seatbelt check passed. */
    sandbox: z.boolean(),
  }),
  /** Compacts a chat (see runCompaction); events go out as turn `turnId`. */
  z.strictObject({
    type: z.literal("compact.start"),
    request: chatRequest.pick({ agentId: true, chatId: true, turnId: true }),
    sandbox: z.boolean(),
  }),
  z.strictObject({ type: z.literal("turn.cancel"), turnId: z.uuid() }),
  /** A one-shot chat title: the kernel picks the account and hands over its
   *  launch target; the host runs the CLI under Seatbelt and parses it. */
  z.strictObject({
    type: z.literal("title"),
    message: z.string().min(1).max(65536),
    accountId: z.uuid(),
    bin: absolute,
    env: z.record(z.string(), z.string()),
  }),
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
  z.strictObject({ type: z.literal("turn.done") }),
  /** A compaction's note; the kernel then swaps the chat's session. */
  compactionNote.extend({ type: z.literal("compaction") }),
  z.strictObject({
    type: z.literal("title"),
    title: z.string().max(120).nullable(),
  }),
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
export const runStatus = z.strictObject({
  subagents: z.array(subagentStatus).max(16),
  queued: z.number().int().min(0).max(128),
});
export type RunStatus = z.infer<typeof runStatus>;
export const agentEvent = z.union([
  runStatus,
  z.strictObject({
    type: z.literal("turn"),
    turnId: z.uuid(),
    event: turnEvent,
  }),
]);
export type AgentEvent = z.infer<typeof agentEvent>;
export type TurnRelay = Extract<AgentEvent, { type: "turn" }>;
