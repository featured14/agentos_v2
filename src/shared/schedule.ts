import { z } from "zod";
import {
  nextRun,
  parseCron,
  smallestGap,
  validZone,
  type Timing,
} from "./schedule-time";

/**
 * The scheduler's contract: v1's rules (docs/scheduler.md in v1) in v2's
 * shape. A schedule belongs to one main agent and one of its projects for
 * life. "notify" is a reminder (plain text, no model call); "wake" is a
 * prompt for the agent's own later turn.
 */

const minute = 60_000;
const hour = 60 * minute;
export const scheduleLimits = {
  payloadBytes: 20_000,
  maxExpiryMinutes: 525_600,
  /** Active wake-ups per agent; a chain counts once. */
  activeWakes: 10,
  /** Ordinary wake-up starts per agent per rolling hour. */
  wakeStartsPerHour: 3,
  /** Chain and bounded-repeat wake-up starts per agent per rolling hour. */
  budgetStartsPerHour: 12,
  /** Bounded repeats end within this long of creation. */
  boundedWindowMs: 24 * hour,
  /** Bounded wake-up repeats and chain checks are this far apart or more. */
  shortGapMs: 5 * minute,
  /** Wake-ups that repeat with no end run at most this often. */
  openWakeGapMs: hour,
  chainDefaultMs: 4 * hour,
  chainMaxMs: 24 * hour,
  chainMaxHops: 30,
  /** A run that starts this late or later is marked Late. */
  lateMs: minute,
} as const;

export const scheduleAction = z.enum(["notify", "wake"]);
export type ScheduleAction = z.infer<typeof scheduleAction>;
export const scheduleImportance = z.enum(["important", "droppable"]);

/** An ISO date-time with an explicit offset (or Z), as v1 required. */
export const isoWithOffset = z
  .string()
  .max(40)
  .regex(
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/,
    "Use an ISO date-time with an offset, like 2026-12-12T09:00:00+02:00.",
  )
  .refine((value) => Number.isFinite(Date.parse(value)), "Not a valid date.");

/** When a schedule runs, as agents and the dialog send it (v1's names). */
export const scheduleWhen = z.union([
  z.strictObject({ inMinutes: z.number().finite().positive().max(5_256_000) }),
  z.strictObject({ at: isoWithOffset }),
  z.strictObject({ cron: z.string().max(200), timeZone: z.string().max(64) }),
  z.strictObject({
    everyMinutes: z.number().int().min(1).max(1440),
    /** The first run (the dialog's "from"); default: one interval from now. */
    start: isoWithOffset.optional(),
  }),
]);

export const scheduleInput = z.strictObject({
  when: scheduleWhen,
  action: scheduleAction,
  /** Reminder text or wake-up prompt: data, never authority. */
  payload: z.string().max(80_000),
  importance: scheduleImportance,
  /** Required for droppable items: skip when this many minutes late. */
  expiryMinutes: z.number().int().optional(),
  /** A wake-up chain: only from a verified user turn, on a one-shot wake. */
  chain: z
    .strictObject({
      deadline: isoWithOffset.optional(),
      maxHops: z.number().int().optional(),
    })
    .optional(),
  /** Exclusive end of a bounded repeat, within 24 hours. */
  until: isoWithOffset.optional(),
});
export type ScheduleInput = z.infer<typeof scheduleInput>;

export const timing = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("once"), at: z.number().int() }),
  z.strictObject({
    type: z.literal("every"),
    minutes: z.number().int().min(1).max(1440),
    anchor: z.number().int(),
  }),
  z.strictObject({
    type: z.literal("cron"),
    cron: z
      .string()
      .max(200)
      .refine((value) => parseCron(value) !== null),
    timeZone: z.string().max(64).refine(validZone),
  }),
]) satisfies z.ZodType<Timing>;

/** A validated schedule, ready to store. */
export interface Normalized {
  action: ScheduleAction;
  payload: string;
  importance: "important" | "droppable";
  expiryMinutes: number | null;
  timing: Timing;
  until: number | null;
  nextAt: number;
  chain: { deadline: number; maxHops: number } | null;
  /** Which hourly start limit its wake-ups count toward. */
  rate: "ordinary" | "budget";
}

const bytes = (text: string) => new TextEncoder().encode(text).length;

/**
 * Checks an input against v1's rules and resolves it once against `now`
 * ("in N minutes" becomes a fixed time). Errors are plain sentences, safe
 * to show to the user or the agent. `chain` is allowed only when the caller
 * may start one (a verified user turn).
 */
export function normalize(
  input: ScheduleInput,
  now: number,
  allow: { chain: boolean },
): Normalized | { error: string } {
  const fail = (error: string) => ({ error });
  const wake = input.action === "wake";
  const payload = input.payload.trim();
  if (!payload)
    return fail(
      wake
        ? "Write what the agent should do."
        : "Write what the reminder should say.",
    );
  if (bytes(payload) > scheduleLimits.payloadBytes)
    return fail("Keep the text under 20,000 bytes.");
  const expiry = input.expiryMinutes;
  if (
    expiry !== undefined &&
    (expiry < 1 || expiry > scheduleLimits.maxExpiryMinutes)
  )
    return fail("expiryMinutes must be a whole number from 1 to 525600.");
  if (input.importance === "droppable" && expiry === undefined)
    return fail(
      "A droppable item needs expiryMinutes: how many minutes late it may run before it is skipped.",
    );
  const until = input.until === undefined ? null : Date.parse(input.until);
  const when = input.when;
  let value: Timing;
  if ("inMinutes" in when) {
    const at = Math.round(now + when.inMinutes * minute);
    if (!(at > now) || new Date(at).getUTCFullYear() > 9999)
      return fail("Pick a time in the future.");
    value = { type: "once", at };
  } else if ("at" in when) {
    const at = Date.parse(when.at);
    if (!(at > now)) return fail("Pick a time in the future.");
    value = { type: "once", at };
  } else if ("cron" in when) {
    if (!parseCron(when.cron))
      return fail(
        "That pattern isn't valid. Use five fields of numbers, like 0 9 * * 1-5.",
      );
    if (!validZone(when.timeZone))
      return fail("Use an IANA time zone, like Europe/Bucharest.");
    value = { type: "cron", cron: when.cron.trim(), timeZone: when.timeZone };
  } else {
    if (until === null)
      return fail(
        "Every few minutes needs an end time (until) within 24 hours.",
      );
    if (wake && when.everyMinutes < 5)
      return fail("Wake-ups need at least 5 minutes between runs.");
    const anchor =
      when.start === undefined
        ? now + when.everyMinutes * minute
        : Date.parse(when.start);
    value = { type: "every", minutes: when.everyMinutes, anchor };
  }
  if (until !== null) {
    if (value.type === "once")
      return fail("until is only for repeats; a one-off runs once.");
    if (until <= now) return fail("The end time has passed.");
    if (until > now + scheduleLimits.boundedWindowMs)
      return fail("Short repeats must end within 24 hours.");
  }
  const nextAt = nextRun(value, now, until);
  if (nextAt === null)
    return fail(
      until === null
        ? "That pattern never runs."
        : "The end comes before the first run. Pick a later end or a shorter gap.",
    );
  if (wake && value.type === "cron") {
    if (until === null) {
      const minuteField = value.cron.split(/\s+/)[0]!;
      const gap = smallestGap(value, now, now + 8 * 24 * hour, 200);
      if (
        !/^\d{1,2}$/.test(minuteField) ||
        (gap !== null && gap < scheduleLimits.openWakeGapMs)
      )
        return fail(
          "Wake-ups that repeat with no end can run at most once an hour. Use one minute value, or add an end time (until) within 24 hours.",
        );
    } else {
      const gap = smallestGap(value, now, until, 400);
      if (gap !== null && gap < scheduleLimits.shortGapMs)
        return fail("Wake-ups need at least 5 minutes between runs.");
    }
  }
  let chain: Normalized["chain"] = null;
  if (input.chain) {
    if (!allow.chain)
      return fail(
        "A wake-up chain can only be started from your chat request to the agent.",
      );
    if (!wake || value.type !== "once")
      return fail("A chain starts with a one-off wake-up (inMinutes or at).");
    const deadline =
      input.chain.deadline === undefined
        ? now + scheduleLimits.chainDefaultMs
        : Date.parse(input.chain.deadline);
    if (deadline <= now || deadline > now + scheduleLimits.chainMaxMs)
      return fail("A chain's deadline must be within 24 hours.");
    const maxHops = input.chain.maxHops ?? scheduleLimits.chainMaxHops;
    if (maxHops < 1 || maxHops > scheduleLimits.chainMaxHops)
      return fail("A chain has 1 to 30 checks.");
    if (value.at >= deadline)
      return fail("The first check must come before the chain's deadline.");
    chain = { deadline, maxHops };
  }
  return {
    action: input.action,
    payload,
    importance: input.importance,
    expiryMinutes: expiry ?? null,
    timing: value,
    until,
    nextAt,
    chain,
    rate: chain || until !== null ? "budget" : "ordinary",
  };
}

/** A schedule's title: the words before a colon, or its first sentence,
 *  cut at about 70 characters. */
export function scheduleTitle(text: string): string {
  const clean = text.replace(/\s+/g, " ").trim();
  const colon = clean.indexOf(":");
  if (colon > 0 && colon < 48) return clean.slice(0, colon);
  const stop = clean.search(/[.!?](\s|$)/);
  const first = stop > 0 ? clean.slice(0, stop) : clean;
  if (first.length <= 70) return first;
  const cut = first.slice(0, 68);
  const space = cut.lastIndexOf(" ");
  return cut.slice(0, space > 40 ? space : 68).replace(/[,;]$/, "") + "…";
}

const uuid = z.uuid();
const epoch = z.number().int();

export const pauseReason = z.enum(["user", "project"]);
export const chainState = z.enum([
  "active",
  "completed",
  "cancelled",
  "deadline",
  "hops",
  "failed",
]);
/** Fixed reasons, never raw errors or text. */
export const runReason = z.enum([
  "expired",
  "cancelled",
  "superseded",
  "too-close",
  "ended",
  "edited",
  "interrupted",
  "stopped",
  "runtime",
  "deadline",
  "hops",
  "unavailable",
]);
export type RunReason = z.infer<typeof runReason>;
/** What each reason means, in the user's words (History notes and its
 *  search). Never raw errors. */
export const runNotes: Record<RunReason, string> = {
  expired:
    "Skipped: more than its skip time late (the Mac was asleep, the app was closed or the agent was busy)",
  cancelled: "Cancelled before it ran",
  superseded: "Replaced by a later run of the same wake-up",
  "too-close": "Skipped: less than an hour after the last run",
  ended: "Skipped: its repeat had ended",
  edited: "Replaced when the schedule was edited",
  interrupted: "AgentOS stopped while it ran. It was not run again.",
  stopped: "Stopped by you",
  runtime: "The agent run stopped before finishing",
  deadline: "The chain reached its deadline",
  hops: "The chain used all its checks",
  unavailable: "The schedule's details can't be read",
};
export const runOutcome = z.enum([
  "pending",
  "running",
  "delivered",
  "finished",
  "quiet",
  "skipped",
  "failed",
  "cancelled",
  "stopped",
]);
export type RunOutcome = z.infer<typeof runOutcome>;
/** Why a run went to another chat than its schedule's. */
export const runFallback = z.enum(["chat-missing"]);

export const scheduleItem = z.strictObject({
  id: uuid,
  /** The number agents use in their tools. */
  number: z.number().int().positive(),
  action: scheduleAction,
  importance: scheduleImportance,
  expiryMinutes: z.number().int().nullable(),
  /** Null when its saved details can't be read. */
  payload: z.string().nullable(),
  title: z.string(),
  timing: timing.nullable(),
  until: epoch.nullable(),
  state: z.enum(["active", "completed", "cancelled"]),
  paused: z.strictObject({ at: epoch, reason: pauseReason }).nullable(),
  nextAt: epoch.nullable(),
  createdAt: epoch,
  createdBy: z.enum(["user", "agent"]),
  originChatId: uuid.nullable(),
  projectId: uuid,
  projectName: z.string(),
  /** Null: a new chat each run. */
  chatId: uuid.nullable(),
  chatTitle: z.string().nullable(),
  chain: z
    .strictObject({
      id: uuid,
      hop: z.number().int().positive(),
      maxHops: z.number().int().positive(),
      usedHops: z.number().int().nonnegative(),
      deadline: epoch,
      state: chainState,
    })
    .nullable(),
  damaged: z.boolean(),
  /** A wake-up of this schedule that is running now. */
  running: z
    .strictObject({ runId: z.string(), chatId: uuid.nullable() })
    .nullable(),
  /** A run that is due but has not started: why, and when it may. */
  waiting: z
    .strictObject({
      runId: z.string(),
      plannedAt: epoch,
      retryAt: epoch.nullable(),
      limit: z.boolean(),
    })
    .nullable(),
  cancelledAt: epoch.nullable(),
});
export type ScheduleItem = z.infer<typeof scheduleItem>;

export const scheduleRun = z.strictObject({
  id: z.string().max(200),
  scheduleId: uuid,
  number: z.number().int().positive(),
  action: scheduleAction,
  title: z.string(),
  projectId: uuid,
  projectName: z.string(),
  chain: z
    .strictObject({ hop: z.number().int(), maxHops: z.number().int() })
    .nullable(),
  /** "now": an extra run from Run now. */
  kind: z.enum(["planned", "now"]),
  plannedAt: epoch,
  startedAt: epoch.nullable(),
  endedAt: epoch.nullable(),
  outcome: runOutcome,
  reason: runReason.nullable(),
  late: z.boolean(),
  chatId: uuid.nullable(),
  turnId: uuid.nullable(),
  fallback: runFallback.nullable(),
  /** Gone: the schedule's text can't be read. */
  damaged: z.boolean(),
});
export type ScheduleRun = z.infer<typeof scheduleRun>;

export const scheduleLimitsState = z.strictObject({
  activeWakes: z.number().int().nonnegative(),
  wakeStarts: z.number().int().nonnegative(),
  budgetStarts: z.number().int().nonnegative(),
  /** When the next ordinary or budget start frees up, if all are used. */
  wakeFreesAt: epoch.nullable(),
  budgetFreesAt: epoch.nullable(),
});
export type ScheduleLimitsState = z.infer<typeof scheduleLimitsState>;

export const historyQuery = z.strictObject({
  search: z.string().max(200),
  action: scheduleAction.optional(),
  outcomes: z.array(runOutcome).max(9),
  projectId: uuid.optional(),
  since: epoch.optional(),
  page: z.number().int().min(0).max(10_000),
});
export type ScheduleHistoryQuery = z.infer<typeof historyQuery>;
export const historyPageSize = 20;
export const historyPage = z.strictObject({
  runs: z.array(scheduleRun).max(historyPageSize),
  total: z.number().int().nonnegative(),
});

/** What a chat shows of the scheduler: reminder cards, wake-up markers,
 *  notices (skipped, failed, stopped chain) and the chip after the reply
 *  that set a schedule. */
export const scheduleMark = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("reminder"),
    id: z.string(),
    scheduleId: uuid,
    title: z.string(),
    text: z.string().nullable(),
    at: epoch,
    plannedAt: epoch,
    late: z.boolean(),
    /** Shown after this turn; null before the first. */
    after: uuid.nullable(),
    seen: z.boolean(),
  }),
  z.strictObject({
    kind: z.literal("wake"),
    id: z.string(),
    scheduleId: uuid,
    title: z.string(),
    at: epoch,
    plannedAt: epoch,
    late: z.boolean(),
    turnId: uuid,
    chain: z
      .strictObject({ hop: z.number().int(), maxHops: z.number().int() })
      .nullable(),
    newChat: z.boolean(),
    fallback: runFallback.nullable(),
  }),
  z.strictObject({
    kind: z.literal("notice"),
    id: z.string(),
    scheduleId: uuid,
    title: z.string(),
    at: epoch,
    after: uuid.nullable(),
    notice: z.enum(["skipped", "failed", "chain-stopped"]),
    reason: runReason.nullable(),
    action: scheduleAction,
  }),
  z.strictObject({
    kind: z.literal("set"),
    id: z.string(),
    scheduleId: uuid,
    title: z.string(),
    turnId: uuid,
    action: scheduleAction,
    chain: z.boolean(),
    timing: timing.nullable(),
    until: epoch.nullable(),
    nextAt: epoch.nullable(),
    state: z.enum(["active", "completed", "cancelled"]),
  }),
]);
export type ScheduleMark = z.infer<typeof scheduleMark>;

/** The scheduler process as the Schedule tab sees it. */
export const schedulerState = z.strictObject({
  state: z.enum(["running", "starting", "restarting", "stopped"]),
});
export type SchedulerState = z.infer<typeof schedulerState>;

const scheduleRef = { agentId: uuid, scheduleId: uuid };
/** The Schedule tab's requests: always for one agent; the kernel checks it
 *  is an enabled main agent and every read and write includes it. */
export const scheduleRequest = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("status") }),
  z.strictObject({ kind: z.literal("retry") }),
  z.strictObject({ kind: z.literal("list"), agentId: uuid }),
  z.strictObject({ kind: z.literal("limits"), agentId: uuid }),
  z.strictObject({ kind: z.literal("get"), ...scheduleRef }),
  z.strictObject({
    kind: z.literal("history"),
    agentId: uuid,
    query: historyQuery,
  }),
  z.strictObject({
    kind: z.literal("create"),
    agentId: uuid,
    input: scheduleInput.omit({ chain: true }),
    projectId: uuid,
    /** Null: a new chat each run (wake-ups only). */
    chatId: uuid.nullable(),
  }),
  z.strictObject({
    kind: z.literal("edit"),
    ...scheduleRef,
    input: scheduleInput.omit({ chain: true }),
    chatId: uuid.nullable(),
  }),
  z.strictObject({ kind: z.literal("pause"), ...scheduleRef }),
  z.strictObject({ kind: z.literal("resume"), ...scheduleRef }),
  z.strictObject({ kind: z.literal("cancel"), ...scheduleRef }),
  z.strictObject({ kind: z.literal("runNow"), ...scheduleRef }),
  z.strictObject({ kind: z.literal("stop"), ...scheduleRef }),
]);
export type ScheduleRequest = z.infer<typeof scheduleRequest>;

export interface ScheduleResponse {
  status: SchedulerState;
  retry: SchedulerState;
  list: ScheduleItem[];
  limits: ScheduleLimitsState;
  get: { item: ScheduleItem; runs: ScheduleRun[] } | null;
  history: z.infer<typeof historyPage>;
  create: ScheduleItem;
  edit: ScheduleItem;
  pause: boolean;
  resume: boolean;
  cancel: boolean;
  runNow: boolean;
  stop: boolean;
}
export type ScheduleResult<K extends ScheduleRequest["kind"]> =
  | { ok: true; value: ScheduleResponse[K] }
  | { ok: false; error: string; unavailable?: true };

/** A change the Schedule tab and open chats should reload for. */
export const scheduleChanged = z.strictObject({
  agentId: uuid.nullable(),
  chatIds: z.array(uuid).max(100),
  /** The scheduler process changed state. */
  state: schedulerState.shape.state.optional(),
});
export type ScheduleChanged = z.infer<typeof scheduleChanged>;
