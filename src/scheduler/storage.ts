import { z } from "zod";
import {
  historyPage,
  historyQuery,
  runReason,
  scheduleAction,
  scheduleImportance,
  scheduleItem,
  scheduleLimitsState,
  scheduleMark,
  scheduleRun,
  timing,
} from "../shared/schedule";
import { orRule } from "../tasks/storage";

const agentId = z.uuid();
const uuid = z.uuid();
const epoch = z.number().int();
const runId = z.string().min(1).max(200);

/** A validated schedule definition (see normalize in shared/schedule). */
export const scheduleDefinition = z.strictObject({
  action: scheduleAction,
  payload: z.string().min(1).max(80_000),
  importance: scheduleImportance,
  expiryMinutes: z.number().int().min(1).max(525_600).nullable(),
  timing,
  until: epoch.nullable(),
  nextAt: epoch,
  rate: z.enum(["ordinary", "budget"]),
});
export type ScheduleDefinition = z.infer<typeof scheduleDefinition>;

/** What the scheduler process tells the kernel about: content-free. */
export const scheduleEvent = z.strictObject({
  type: z.enum([
    "schedule.run.skipped",
    "schedule.chain.stopped",
    "schedule.run.failed",
  ]),
  agentId: uuid,
  scheduleId: uuid,
  runId,
  chatId: uuid.nullable(),
  at: epoch,
});
export type ScheduleEvent = z.infer<typeof scheduleEvent>;
const changes = z.strictObject({ events: z.array(scheduleEvent).max(500) });

/** A due run, as the scheduler process starts it. */
export const dueRun = z.strictObject({
  runId,
  agentId: uuid,
  scheduleId: uuid,
  action: scheduleAction,
  kind: z.enum(["planned", "now"]),
  plannedAt: epoch,
  late: z.boolean(),
  payload: z.string(),
  title: z.string(),
  projectId: uuid,
  /** The schedule's chat; null: a new chat each run. */
  chatId: uuid.nullable(),
  chain: z
    .strictObject({
      id: uuid,
      hop: z.number().int(),
      maxHops: z.number().int(),
      deadline: epoch,
    })
    .nullable(),
});
export type DueRun = z.infer<typeof dueRun>;

const scope = { agentId, scheduleId: uuid, projectId: uuid.optional() };

/**
 * Storage requests of the scheduler. Every agent-facing request names its
 * agent (the kernel sets it from the connection or the tab); the repository
 * never reads or writes another agent's rows. The sweep requests (due,
 * advance, expire, pending, begin, nextWake, recover) come only from the
 * scheduler process and act on every agent's due work.
 */
export const scheduleRequest = z.discriminatedUnion("type", [
  z.strictObject({
    type: z.literal("schedule.create"),
    agentId,
    scheduleId: uuid,
    projectId: uuid,
    chatId: uuid.nullable(),
    createdBy: z.enum(["user", "agent"]),
    originChatId: uuid.nullable(),
    originTurnId: uuid.nullable(),
    authority: z.enum(["user-turn", "desktop"]).nullable(),
    definition: scheduleDefinition,
    chain: z
      .strictObject({
        chainId: uuid,
        deadline: epoch,
        maxHops: z.number().int(),
      })
      .nullable(),
    now: epoch,
  }),
  /** The next check of a chain, from the running check's own turn. */
  z.strictObject({
    type: z.literal("schedule.continue"),
    agentId,
    runId,
    scheduleId: uuid,
    originTurnId: uuid.nullable(),
    definition: scheduleDefinition,
    now: epoch,
  }),
  z.strictObject({
    type: z.literal("schedule.list"),
    agentId,
    projectId: uuid.optional(),
    state: z.enum(["upcoming", "active", "completed", "cancelled"]).optional(),
    limit: z.number().int().min(1).max(500),
    beforeNumber: z.number().int().positive().optional(),
    now: epoch,
  }),
  z.strictObject({
    type: z.literal("schedule.get"),
    agentId,
    scheduleId: uuid.optional(),
    number: z.number().int().positive().optional(),
    projectId: uuid.optional(),
    now: epoch,
  }),
  z.strictObject({
    type: z.literal("schedule.edit"),
    ...scope,
    chatId: uuid.nullable(),
    definition: scheduleDefinition,
    now: epoch,
  }),
  z.strictObject({ type: z.literal("schedule.pause"), ...scope, now: epoch }),
  z.strictObject({ type: z.literal("schedule.resume"), ...scope, now: epoch }),
  z.strictObject({ type: z.literal("schedule.cancel"), ...scope, now: epoch }),
  z.strictObject({ type: z.literal("schedule.runNow"), ...scope, now: epoch }),
  z.strictObject({
    type: z.literal("schedule.history"),
    agentId,
    query: historyQuery,
  }),
  z.strictObject({ type: z.literal("schedule.limits"), agentId, now: epoch }),
  /** Reminder cards, wake-up markers, notices and chips of one chat page. */
  z.strictObject({
    type: z.literal("schedule.marks"),
    agentId,
    chatId: uuid,
    turnIds: z.array(uuid).max(200),
    /** The page holds the chat's first turn (or none). */
    head: z.boolean(),
  }),
  /** Reminders shown in the chat since its last turn: a note for the next. */
  z.strictObject({ type: z.literal("schedule.notes"), agentId, chatId: uuid }),
  z.strictObject({
    type: z.literal("schedule.due"),
    now: epoch,
    limit: z.number().int().min(1).max(100),
  }),
  z.strictObject({
    type: z.literal("schedule.advance"),
    now: epoch,
    plans: z
      .array(
        z.strictObject({
          scheduleId: uuid,
          expected: epoch,
          plannedAt: epoch.nullable(),
          nextAt: epoch.nullable(),
        }),
      )
      .max(100),
  }),
  z.strictObject({ type: z.literal("schedule.expire"), now: epoch }),
  z.strictObject({
    type: z.literal("schedule.pending"),
    now: epoch,
    limit: z.number().int().min(1).max(100),
  }),
  z.strictObject({ type: z.literal("schedule.begin"), runId, now: epoch }),
  z.strictObject({
    type: z.literal("schedule.release"),
    runId,
    retryAt: epoch,
  }),
  z.strictObject({
    type: z.literal("schedule.deliver"),
    agentId,
    runId,
    chatId: uuid,
    turnId: uuid.nullable(),
    newChat: z.boolean(),
    fallback: z.enum(["chat-missing"]).nullable(),
    now: epoch,
  }),
  z.strictObject({
    type: z.literal("schedule.finish"),
    agentId,
    runId,
    outcome: z.enum(["finished", "quiet", "failed"]),
    reason: runReason.nullable(),
    now: epoch,
  }),
  /** The agent's turn ended: its runs that waited for it may start now. */
  z.strictObject({ type: z.literal("schedule.unblock"), agentId }),
  z.strictObject({ type: z.literal("schedule.nextWake"), now: epoch }),
  z.strictObject({
    type: z.literal("schedule.recover"),
    now: epoch,
    live: z.array(runId).max(100),
  }),
  /** Whether one of the agent's turns was a scheduled wake-up. */
  z.strictObject({ type: z.literal("schedule.isWake"), agentId, turnId: uuid }),
  /** The agent's running wake-up of a schedule, for Stop. */
  z.strictObject({ type: z.literal("schedule.running"), ...scope }),
]);
export type ScheduleStorageRequest = z.infer<typeof scheduleRequest>;

const ok = z.boolean();
export const scheduleReplies = {
  "schedule.create": orRule(scheduleItem),
  "schedule.continue": z.union([
    scheduleItem,
    z.strictObject({ error: z.string().max(300) }),
    z.strictObject({
      stopped: z.enum(["deadline", "hops"]),
      event: scheduleEvent,
    }),
  ]),
  "schedule.list": z.array(scheduleItem),
  "schedule.get": z
    .strictObject({ item: scheduleItem, runs: z.array(scheduleRun).max(20) })
    .nullable(),
  "schedule.edit": orRule(scheduleItem),
  "schedule.pause": orRule(ok),
  "schedule.resume": orRule(ok),
  "schedule.cancel": ok,
  "schedule.runNow": orRule(ok),
  "schedule.history": historyPage,
  "schedule.limits": scheduleLimitsState,
  "schedule.marks": z.array(scheduleMark).max(1000),
  "schedule.notes": z.array(z.string()).max(5),
  "schedule.due": z.array(
    z.strictObject({
      scheduleId: uuid,
      nextAt: epoch,
      timing: timing.nullable(),
      until: epoch.nullable(),
      createdAt: epoch,
    }),
  ),
  "schedule.advance": changes,
  "schedule.expire": changes,
  "schedule.pending": z.array(runId),
  "schedule.begin": z.union([
    z.strictObject({ run: dueRun }),
    z.strictObject({ blocked: epoch }),
    z.strictObject({ skipped: changes }),
    z.null(),
  ]),
  "schedule.release": ok,
  /** Whether it may happen now; a refusal may come with events (a chain
   *  that reached its deadline while the agent was being opened). */
  "schedule.deliver": z.strictObject({
    ok: z.boolean(),
    events: z.array(scheduleEvent).max(10),
  }),
  "schedule.finish": changes,
  "schedule.unblock": z.number().int().nonnegative(),
  "schedule.nextWake": epoch.nullable(),
  "schedule.recover": changes,
  "schedule.isWake": z.boolean(),
  "schedule.running": z
    .strictObject({ runId, chatId: uuid.nullable(), turnId: uuid.nullable() })
    .nullable(),
} satisfies Record<ScheduleStorageRequest["type"], z.ZodType>;
