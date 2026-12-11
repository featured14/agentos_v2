import { z } from "zod";
import { scheduleInput } from "../shared/schedule";
import {
  dueRun,
  scheduleEvent,
  scheduleRequest as storageRequest,
} from "./storage";

const uuid = z.uuid();

/** Who calls a schedule tool. The kernel sets every field from its own
 *  state (the connection's agent, the running turn and its chat); none of
 *  it comes from the agent host or the model. */
export const toolCaller = z.strictObject({
  agentId: uuid,
  projectId: uuid,
  chatId: uuid,
  turnId: uuid,
  /** "user": a turn from the user's own message in the app. "wake": a
   *  scheduled turn; `runId` is its run. */
  origin: z.enum(["user", "wake"]),
  runId: z.string().max(200).optional(),
});
export type ToolCaller = z.infer<typeof toolCaller>;

/** A schedule tool call as the agent host forwards it (see tools.ts). */
export const toolOp = z.discriminatedUnion("op", [
  z.strictObject({ op: z.literal("add"), input: scheduleInput }),
  z.strictObject({
    op: z.literal("list"),
    state: z.enum(["active", "completed", "cancelled"]).optional(),
    limit: z.number().int().min(1).max(100),
    beforeId: z.number().int().positive().optional(),
  }),
  z.strictObject({ op: z.literal("cancel"), id: z.number().int().positive() }),
]);
export type ToolOp = z.infer<typeof toolOp>;

/** Kernel to scheduler process. */
export const schedulerRequest = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("start") }),
  /** Something changed: due times may have (turn ended, project archived or
   *  restored, the Mac woke, storage came back). */
  z.strictObject({ type: z.literal("poke"), agentId: uuid.optional() }),
  z.strictObject({ type: z.literal("tool"), caller: toolCaller, op: toolOp }),
  /** A Schedule tab request (checked against shared/schedule). */
  z.strictObject({ type: z.literal("ui"), request: z.unknown() }),
]);
export type SchedulerRequest = z.infer<typeof schedulerRequest>;
/** Replies are checked by whoever uses them (tool results go back to the
 *  agent host as data; tab replies against shared/schedule). */
export const schedulerReply = z.unknown();

/** Scheduler process to kernel. */
export const kernelRequest = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("storage"), request: storageRequest }),
  /** Delivers a started run: a reminder card, or a wake-up turn. */
  z.strictObject({ type: z.literal("deliver"), run: dueRun }),
  /** Runs the kernel is delivering or running now (never recovered). */
  z.strictObject({ type: z.literal("live") }),
]);
export type KernelRequest = z.infer<typeof kernelRequest>;
export const deliverStatus = z.enum([
  "delivered",
  "started",
  "busy",
  "unavailable",
]);
export type DeliverStatus = z.infer<typeof deliverStatus>;

export const schedulerEvent = z.strictObject({
  type: z.literal("changed"),
  agentIds: z.array(uuid).max(100),
  chatIds: z.array(uuid).max(100),
  events: z.array(scheduleEvent).max(500),
});
export type SchedulerEvent = z.infer<typeof schedulerEvent>;
