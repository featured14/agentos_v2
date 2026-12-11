import { quota, turnTelemetry } from "../shared/usage";
import { z } from "zod";
import type { Recall } from "../memory/store";
import { contextUsage, historyQuery, savedChatTurn } from "../shared/chat";
import { runtimeId, selection } from "../shared/runtimes";
import { taskOp } from "../tasks/tools";
import { toolOp as scheduleOp } from "../scheduler/protocol";

/** The turn's chat. The kernel checks it is the connection's agent's and
 *  derives the project from it, never from the host. */
const chatId = z.uuid();

/** A memory identity as an agent host may claim it: always its own agent,
 *  never an operator. The kernel checks the agent ID against the connection. */
export const agentIdentity = z.strictObject({
  agentId: z.uuid(),
  turnId: z.uuid(),
  session: z.uuid(),
  origin: z.enum(["user", "system", "untrusted"]),
  runtime: z.string().min(1).max(64),
  model: z.string().min(1).max(256),
  grants: z
    .array(
      z.strictObject({ scope: z.string().min(1).max(64), write: z.boolean() }),
    )
    .max(16),
  delegated: z.boolean().optional(),
});

const memoryId = z.string().regex(/^mem-[a-f0-9]{8}$/);
const score = z.number().finite();
/** A recall result the host logs for its turn (see Recall in memory/store). */
export const recallLog = z.strictObject({
  query: z.string().max(65536),
  candidates: z
    .array(
      z.strictObject({
        id: memoryId,
        score,
        keyword: score.optional(),
        terms: z.number().int().nonnegative().optional(),
        semantic: score.optional(),
      }),
    )
    // The store keeps up to 40 keyword and 40 semantic hits for each of the
    // private scope and up to 16 granted scopes: at most 17 * 80 = 1360.
    .max(1360),
  injected: z
    .array(z.strictObject({ id: memoryId, rev: z.number().int().positive() }))
    .max(50),
  /** Board tasks injected: task ID and the hash of the indexed entry. */
  tasks: z
    .array(
      z.strictObject({ id: z.uuid(), rev: z.string().regex(/^[a-f0-9]{64}$/) }),
    )
    .max(2)
    .optional(),
  reviews: z
    .array(z.string().regex(/^mem-[a-f0-9]{8}:(?:approved|rejected)$/))
    .max(20)
    .optional(),
  tokens: z.number().int().nonnegative(),
  latency: z.number().nonnegative(),
  profile: z.string().max(65536).optional(),
  prompt: z.string().max(200_000),
  timedOut: z.boolean().optional(),
  skipped: z.literal("deadline").optional(),
}) satisfies z.ZodType<Recall>;

/**
 * Requests an agent host sends to the kernel. Every request acts on the
 * connection's own agent; the kernel adds the agent ID, so a host can never
 * name another agent's storage or memory.
 */
export const hostRequest = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("agent.get") }),
  z.strictObject({ type: z.literal("chat.info"), chatId }),
  z.strictObject({
    type: z.literal("chat.session"),
    chatId,
    binding: z.string().max(8192),
  }),
  z.strictObject({ type: z.literal("chat.last"), chatId }),
  z.strictObject({ type: z.literal("chat.turn"), chatId, turnId: z.uuid() }),
  historyQuery.extend({ type: z.literal("chat.search"), chatId }),
  z.strictObject({ type: z.literal("task.op"), chatId, op: taskOp }),
  /** A schedule tool call; the kernel adds the agent, project, turn and
   *  whether the turn may create wake-ups. */
  z.strictObject({ type: z.literal("schedule.op"), chatId, op: scheduleOp }),
  z.strictObject({
    type: z.literal("chat.save"),
    chatId,
    binding: z.string().max(8192),
    sessionId: z.uuid(),
    turn: savedChatTurn,
    retryId: z.uuid().optional(),
    context: contextUsage.optional(),
    telemetry: turnTelemetry.optional(),
  }),
  z.strictObject({
    type: z.literal("chat.continuation"),
    chatId,
    memoryOff: z.boolean(),
  }),
  z.strictObject({
    type: z.literal("chat.record"),
    telemetry: turnTelemetry.optional(),
    chatId,
    turn: savedChatTurn,
    retryId: z.uuid().optional(),
  }),
  selection.extend({
    type: z.literal("runtime.launch"),
    runtime: runtimeId,
    accountId: z.uuid(),
  }),
  z.strictObject({
    type: z.literal("memory.recall"),
    chatId,
    who: agentIdentity,
    query: z.string().max(65536),
    prior: z.string().max(1_000_000),
  }),
  z.strictObject({
    type: z.literal("memory.tool"),
    chatId,
    who: agentIdentity,
    name: z.string().min(1).max(64),
    args: z.unknown(),
  }),
  z.strictObject({
    type: z.literal("memory.log"),
    who: agentIdentity,
    value: recallLog.optional(),
  }),
]);
export type HostRequest = z.infer<typeof hostRequest>;

/** The runtime command target the kernel resolves (with its credentials). */
export const launchTarget = z
  .strictObject({
    bin: z.string().min(1).max(4096),
    env: z.record(z.string(), z.string()),
    usageReadings: z.array(quota).max(2).optional(),
    waitUntil: z.number().int().positive().optional(),
  })
  .nullable();
