import { ipcMain, type WebContents } from "electron";
import { z } from "zod";
import type { Scheduler } from "../scheduler/module";
import {
  historyPage,
  scheduleItem,
  scheduleLimitsState,
  scheduleRequest,
  scheduleRun,
  type ScheduleChanged,
  type ScheduleRequest,
  type ScheduleResult,
  type SchedulerState,
} from "../shared/schedule";
import { channels } from "../shared/shell";
import type { loadStorage } from "../storage/module";
import type { shellAuthorization } from "./agent-ipc";

const unavailable =
  "The scheduler isn't answering. It restarts by itself; saved schedules are safe and run when it is back.";

/** What the scheduler process may answer, per request: checked before it
 *  reaches the window. */
const replies: Partial<Record<ScheduleRequest["kind"], z.ZodType>> = {
  list: z.array(scheduleItem),
  limits: scheduleLimitsState,
  get: z
    .strictObject({ item: scheduleItem, runs: z.array(scheduleRun) })
    .nullable(),
  history: historyPage,
  create: scheduleItem,
  edit: scheduleItem,
  pause: z.boolean(),
  resume: z.boolean(),
  cancel: z.boolean(),
  runNow: z.boolean(),
};
const ruleError = z.strictObject({ error: z.string().max(300) });

/**
 * The Schedule tab: one agent's schedule at a time. The kernel checks the
 * sender and that the agent is a main agent, then forwards to the scheduler
 * process; the agent ID goes into every read and write there, so one
 * agent's view can never reach another agent's schedules.
 */
export function installScheduleIpc(
  authorize: ReturnType<typeof shellAuthorization>,
  deps: {
    registry: Pick<ReturnType<typeof loadStorage>["registry"], "get">;
    storage: Pick<ReturnType<typeof loadStorage>, "schedule">;
    scheduler: Pick<Scheduler, "ui" | "state" | "retry">;
    stopTurn(agentId: string, turnId: string): boolean;
    ready(): boolean;
  },
  sender?: WebContents,
) {
  async function run(
    request: ScheduleRequest,
  ): Promise<ScheduleResult<ScheduleRequest["kind"]>> {
    if (request.kind === "status")
      return { ok: true, value: deps.scheduler.state() };
    if (request.kind === "retry")
      return { ok: true, value: deps.scheduler.retry() };
    if (!deps.ready())
      return { ok: false, error: "AgentOS is still starting. Try again." };
    const entry = await deps.registry.get(request.agentId);
    if (entry?.revision?.definition.kind !== "main")
      return { ok: false, error: "Agent not found." };
    if (request.kind === "stop") {
      const running = await deps.storage.schedule({
        type: "schedule.running",
        agentId: request.agentId,
        scheduleId: request.scheduleId,
      });
      return {
        ok: true,
        value:
          !!running?.turnId && deps.stopTurn(request.agentId, running.turnId),
      };
    }
    let value: unknown;
    try {
      value = await deps.scheduler.ui(request);
    } catch {
      return { ok: false, error: unavailable, unavailable: true };
    }
    const rule = ruleError.safeParse(value);
    if (rule.success) return { ok: false, error: rule.data.error };
    const parsed = replies[request.kind]?.safeParse(value);
    if (!parsed?.success)
      return { ok: false, error: unavailable, unavailable: true };
    return { ok: true, value: parsed.data } as ScheduleResult<
      ScheduleRequest["kind"]
    >;
  }

  ipcMain.handle(channels.schedule, async (event, ...args: unknown[]) => {
    authorize(event, args, 1);
    const parsed = scheduleRequest.safeParse(args[0]);
    if (!parsed.success) return { ok: false, error: "Invalid request." };
    try {
      return await run(parsed.data);
    } catch {
      return { ok: false, error: "This could not be done. Try again." };
    }
  });

  return {
    /** Tells the window an agent's schedule (and these chats) changed; with
     *  no agent, the scheduler process changed state. */
    changed(
      agentId: string | null,
      chatIds: string[] = [],
      state?: SchedulerState["state"],
    ) {
      if (!sender || sender.isDestroyed()) return;
      const value: ScheduleChanged = {
        agentId,
        chatIds: chatIds.slice(0, 100),
        ...(state && { state }),
      };
      sender.send(channels.scheduleChanged, value);
    },
  };
}
