import type { z } from "zod";
import {
  normalize,
  scheduleRequest as uiRequest,
  type Normalized,
  type ScheduleItem,
  type ScheduleRequest,
} from "../shared/schedule";
import { latestRun, nextRun, type Timing } from "../shared/schedule-time";
import type { DeliverStatus, ToolCaller, ToolOp } from "./protocol";
import type {
  DueRun,
  ScheduleDefinition,
  ScheduleEvent,
  ScheduleStorageRequest,
  scheduleReplies,
} from "./storage";

type Reply<T extends ScheduleStorageRequest> = z.infer<
  (typeof scheduleReplies)[T["type"]]
>;

/** What the engine needs from the kernel. */
export interface EngineHost {
  storage<T extends ScheduleStorageRequest>(request: T): Promise<Reply<T>>;
  deliver(run: DueRun): Promise<DeliverStatus>;
  /** Runs the kernel is still delivering or running. */
  live(): Promise<string[]>;
  changed(change: {
    agentIds: string[];
    chatIds: string[];
    events: ScheduleEvent[];
  }): void;
  now(): number;
}

export interface EngineOptions {
  /** The longest the timer is armed: the guard against wall-clock jumps
   *  the OS doesn't report. Not a poll of due work. */
  maxArmMs?: number;
  /** When an agent was busy or offline, try its run again after this. */
  busyRetryMs?: number;
  offlineRetryMs?: number;
}

const iso = (at: number | null) =>
  at === null ? null : new Date(at).toISOString();

/** v1's projection of a schedule for the agent's own tools. */
export function agentView(item: ScheduleItem) {
  const timing = item.timing;
  return {
    id: item.number,
    action: item.action,
    importance: item.importance,
    when:
      timing === null
        ? null
        : timing.type === "once"
          ? { at: iso(timing.at) }
          : timing.type === "every"
            ? { everyMinutes: timing.minutes }
            : { cron: timing.cron, timeZone: timing.timeZone },
    payload: item.payload,
    expiryMinutes: item.expiryMinutes,
    state: item.state,
    ...(item.paused && { paused: true as const }),
    ...(item.damaged && { damaged: true as const }),
    nextAt: iso(item.nextAt ?? item.waiting?.plannedAt ?? null),
    createdAt: iso(item.createdAt),
    ...(item.until !== null && { repeatUntil: iso(item.until) }),
    ...(item.chain && {
      chain: {
        check: item.chain.hop,
        maxHops: item.chain.maxHops,
        usedHops: item.chain.usedHops,
        deadline: iso(item.chain.deadline),
        state: item.chain.state,
      },
    }),
  };
}

const definition = (value: Normalized): ScheduleDefinition => ({
  action: value.action,
  payload: value.payload,
  importance: value.importance,
  expiryMinutes: value.expiryMinutes,
  timing: value.timing,
  until: value.until,
  nextAt: value.nextAt,
  rate: value.rate,
});

/**
 * The scheduler's clock, in its own process. It never polls due work: it
 * computes the next time something is due (a run, an expiry, a retry or a
 * chain deadline), arms one timer for it, and recomputes after every change
 * and on `poke` (a turn ended, a project was archived or restored, the Mac
 * woke). Missed repeats collapse into their latest run. SQL runs in the
 * storage worker; this side owns the timing rules.
 */
export class SchedulerEngine {
  private timer?: NodeJS.Timeout;
  private running?: Promise<void>;
  private again = false;
  private stopped = true;
  private recovered = false;
  private failures = 0;
  private readonly maxArmMs: number;
  private readonly busyRetryMs: number;
  private readonly offlineRetryMs: number;

  constructor(
    private host: EngineHost,
    options: EngineOptions = {},
  ) {
    this.maxArmMs = options.maxArmMs ?? 15 * 60_000;
    this.busyRetryMs = options.busyRetryMs ?? 60_000;
    this.offlineRetryMs = options.offlineRetryMs ?? 5 * 60_000;
  }

  start() {
    this.stopped = false;
    void this.poke();
  }

  stop() {
    this.stopped = true;
    clearTimeout(this.timer);
    this.timer = undefined;
  }

  private freed = new Set<string>();
  /** Runs a pass now (or right after the one in progress). With an agent:
   *  its turn ended, so its runs that waited for it may start. */
  poke(agentId?: string): Promise<void> {
    if (agentId) this.freed.add(agentId);
    if (this.stopped) return Promise.resolve();
    if (this.running) {
      this.again = true;
      return this.running;
    }
    clearTimeout(this.timer);
    this.timer = undefined;
    this.running = (async () => {
      do {
        this.again = false;
        await this.pass();
      } while (this.again && !this.stopped);
    })().finally(() => {
      this.running = undefined;
    });
    return this.running;
  }

  /** Resolves once no pass is running. */
  async idle() {
    while (this.running) await this.running;
  }

  private arm(delay: number) {
    if (this.stopped) return;
    clearTimeout(this.timer);
    this.timer = setTimeout(
      () => void this.poke(),
      Math.min(Math.max(delay, 250), this.maxArmMs),
    );
  }

  private async pass() {
    const { host } = this;
    const agentIds = new Set<string>();
    const chatIds = new Set<string>();
    const events: ScheduleEvent[] = [];
    const collect = (found: ScheduleEvent[]) => {
      for (const event of found) {
        events.push(event);
        agentIds.add(event.agentId);
        if (event.chatId) chatIds.add(event.chatId);
      }
    };
    try {
      if (!this.recovered) {
        // A run that was started before this process (or the app) stopped
        // and is not still running is never run again.
        const live = await host.live();
        collect(
          (
            await host.storage({
              type: "schedule.recover",
              now: host.now(),
              live,
            })
          ).events,
        );
        this.recovered = true;
      }
      for (const agentId of [...this.freed]) {
        await host.storage({ type: "schedule.unblock", agentId });
        this.freed.delete(agentId);
      }
      for (let batch = 0; batch < 20; batch++) {
        const now = host.now();
        const due = await host.storage({
          type: "schedule.due",
          now,
          limit: 100,
        });
        if (!due.length) break;
        const plans = due.map((item) => plan(item, now));
        collect(
          (await host.storage({ type: "schedule.advance", now, plans })).events,
        );
        if (due.length < 100) break;
      }
      collect(
        (await host.storage({ type: "schedule.expire", now: host.now() }))
          .events,
      );
      const ids = await host.storage({
        type: "schedule.pending",
        now: host.now(),
        limit: 50,
      });
      const busy = new Set<string>();
      for (const runId of ids) {
        if (this.stopped) return;
        const begun = await host.storage({
          type: "schedule.begin",
          runId,
          now: host.now(),
        });
        if (!begun || "blocked" in begun) continue;
        if ("skipped" in begun) {
          collect(begun.skipped.events);
          continue;
        }
        const { run } = begun;
        agentIds.add(run.agentId);
        // One wake-up at a time per agent.
        const status: DeliverStatus =
          run.action === "wake" && busy.has(run.agentId)
            ? "busy"
            : await host.deliver(run).catch(() => "unavailable" as const);
        if (status === "busy" || status === "unavailable") {
          await host.storage({
            type: "schedule.release",
            runId,
            retryAt:
              host.now() +
              (status === "busy" ? this.busyRetryMs : this.offlineRetryMs),
          });
          continue;
        }
        if (run.action === "wake") busy.add(run.agentId);
      }
      const next = await host.storage({
        type: "schedule.nextWake",
        now: host.now(),
      });
      this.failures = 0;
      this.arm(next === null ? this.maxArmMs : next - host.now());
    } catch {
      // Storage is unavailable (starting, or restarting): try again later.
      this.failures++;
      this.arm(Math.min(60_000, 2_000 * 2 ** Math.min(this.failures, 5)));
    } finally {
      if (agentIds.size || events.length)
        host.changed({
          agentIds: [...agentIds],
          chatIds: [...chatIds],
          events,
        });
    }
  }

  /** An agent's schedule tool: its own schedules in its chat's project. */
  async tool(caller: ToolCaller, op: ToolOp): Promise<unknown> {
    const { host } = this;
    const now = host.now();
    const { agentId, projectId } = caller;
    switch (op.op) {
      case "list": {
        const items = await host.storage({
          type: "schedule.list",
          agentId,
          projectId,
          ...(op.state && { state: op.state }),
          limit: op.limit,
          ...(op.beforeId && { beforeNumber: op.beforeId }),
          now,
        });
        return { schedules: items.map(agentView) };
      }
      case "cancel": {
        const found = await host.storage({
          type: "schedule.get",
          agentId,
          number: op.id,
          projectId,
          now,
        });
        const cancelled = found
          ? await host.storage({
              type: "schedule.cancel",
              agentId,
              scheduleId: found.item.id,
              projectId,
              now,
            })
          : false;
        if (cancelled) await this.changedFor(agentId, [caller.chatId]);
        return { cancelled };
      }
      case "add":
        return this.add(caller, op.input, now);
    }
  }

  private async add(
    caller: ToolCaller,
    input: Extract<ToolOp, { op: "add" }>["input"],
    now: number,
  ) {
    const { host } = this;
    const { agentId } = caller;
    const wake = input.action === "wake";
    if (caller.origin === "wake" && wake) {
      // A scheduled turn may only add the next check of its own chain.
      if (input.chain || input.until !== undefined)
        return {
          error:
            "A scheduled run can't start a chain or a repeat. Add the next check as a one-off wake-up, or finish without one to end the chain.",
        };
      if (!caller.runId)
        return {
          error:
            "A scheduled run can't create wake-ups. Ask the user in chat if one is needed.",
        };
      const value = normalize(input, now, { chain: false });
      if ("error" in value) return value;
      const result = await host.storage({
        type: "schedule.continue",
        agentId,
        runId: caller.runId,
        // Run IDs start with their schedule's ID.
        scheduleId: caller.runId.split(":")[0]!,
        originTurnId: caller.turnId,
        definition: definition(value),
        now,
      });
      await this.changedFor(agentId, [caller.chatId]);
      if ("stopped" in result) {
        host.changed({
          agentIds: [agentId],
          chatIds: result.event.chatId ? [result.event.chatId] : [],
          events: [result.event],
        });
        return {
          error:
            result.stopped === "deadline"
              ? "That time is at or past the chain's deadline. The chain has stopped; no more checks will run."
              : "The chain has used all its checks. It has stopped.",
        };
      }
      return "error" in result ? result : { schedule: agentView(result) };
    }
    const value = normalize(input, now, { chain: caller.origin === "user" });
    if ("error" in value) return value;
    const item = await host.storage({
      type: "schedule.create",
      agentId,
      scheduleId: crypto.randomUUID(),
      projectId: caller.projectId,
      chatId: caller.chatId,
      createdBy: "agent",
      originChatId: caller.chatId,
      originTurnId: caller.turnId,
      authority: wake ? "user-turn" : null,
      definition: definition(value),
      chain: value.chain && {
        chainId: crypto.randomUUID(),
        deadline: value.chain.deadline,
        maxHops: value.chain.maxHops,
      },
      now,
    });
    if ("error" in item) return item;
    await this.changedFor(agentId, [caller.chatId]);
    return { schedule: agentView(item) };
  }

  private async changedFor(agentId: string, chatIds: string[] = []) {
    await this.poke();
    this.host.changed({ agentIds: [agentId], chatIds, events: [] });
  }

  /** A Schedule tab request, for the agent the tab shows. */
  async ui(raw: unknown): Promise<unknown> {
    const request: ScheduleRequest = uiRequest.parse(raw);
    const { host } = this;
    const now = host.now();
    switch (request.kind) {
      case "status":
      case "retry":
      case "stop":
        throw new Error("Served by the kernel");
      case "list":
        return host.storage({
          type: "schedule.list",
          agentId: request.agentId,
          state: "upcoming",
          limit: 500,
          now,
        });
      case "limits":
        return host.storage({
          type: "schedule.limits",
          agentId: request.agentId,
          now,
        });
      case "get":
        return host.storage({
          type: "schedule.get",
          agentId: request.agentId,
          scheduleId: request.scheduleId,
          now,
        });
      case "history":
        return host.storage({
          type: "schedule.history",
          agentId: request.agentId,
          query: request.query,
        });
      case "create":
      case "edit": {
        const value = normalize(request.input, now, { chain: false });
        if ("error" in value) return value;
        const wake = value.action === "wake";
        if (!wake && request.chatId === null)
          return { error: "Choose the chat a reminder shows in." };
        const result =
          request.kind === "create"
            ? await host.storage({
                type: "schedule.create",
                agentId: request.agentId,
                scheduleId: crypto.randomUUID(),
                projectId: request.projectId,
                chatId: request.chatId,
                createdBy: "user",
                originChatId: null,
                originTurnId: null,
                // The app's own window acts for the user, with the same limits.
                authority: wake ? "desktop" : null,
                definition: definition(value),
                chain: null,
                now,
              })
            : await host.storage({
                type: "schedule.edit",
                agentId: request.agentId,
                scheduleId: request.scheduleId,
                chatId: request.chatId,
                definition: definition(value),
                now,
              });
        if (!("error" in result)) await this.changedFor(request.agentId);
        return result;
      }
      case "pause":
      case "resume":
      case "cancel":
      case "runNow": {
        const type = `schedule.${request.kind}` as const;
        const result = await host.storage({
          type,
          agentId: request.agentId,
          scheduleId: request.scheduleId,
          now,
        });
        if (result === true) await this.changedFor(request.agentId);
        return result;
      }
    }
  }
}

/** Which run a due schedule makes now (the latest missed one; older
 *  missed runs collapse into it) and when it is due next. */
export function plan(
  due: {
    scheduleId: string;
    nextAt: number;
    timing: Timing | null;
    until: number | null;
  },
  now: number,
) {
  const timing = due.timing;
  if (!timing)
    return {
      scheduleId: due.scheduleId,
      expected: due.nextAt,
      plannedAt: null,
      nextAt: null,
    };
  const plannedAt =
    latestRun(timing, due.nextAt, now, due.until) ??
    (due.until === null || due.nextAt < due.until ? due.nextAt : null);
  return {
    scheduleId: due.scheduleId,
    expected: due.nextAt,
    plannedAt,
    nextAt: nextRun(timing, now, due.until),
  };
}
