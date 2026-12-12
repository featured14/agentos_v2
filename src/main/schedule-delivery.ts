import { createHash } from "node:crypto";
import type { DeliverStatus } from "../scheduler/protocol";
import type { DueRun, ScheduleEvent } from "../scheduler/storage";
import type { loadStorage } from "../storage/module";
import type { installChatIpc } from "./chat-ipc";
import type { NotificationEvents } from "./notification-events";

const day = new Intl.DateTimeFormat(undefined, {
  weekday: "short",
  day: "numeric",
  month: "short",
});

/**
 * Delivers the scheduler's due runs in the kernel: a reminder becomes a card
 * in its chat (no model call); a wake-up becomes a system turn in its chat.
 * A schedule set to "a new chat each run", or whose chat is gone, gets a new
 * chat in its project. Each delivery publishes a content-free notification
 * event for the desktop inbox.
 */
export function scheduleDelivery(deps: {
  storage: Pick<ReturnType<typeof loadStorage>, "chats" | "schedule">;
  chat: Pick<ReturnType<typeof installChatIpc>, "startWake" | "turnInfo">;
  notifications: NotificationEvents;
  reminderUnavailable?(run: DueRun): Promise<void>;
  /** The agent's schedule or chats changed (Schedule tab, chat, unread). */
  changed(agentId: string, chatIds: string[]): void;
}) {
  const { storage, notifications } = deps;
  const delivering = new Set<string>();

  /** Publishes the scheduler's own events (skips, stopped chains, failures
   *  it recovered). */
  function publish(events: readonly ScheduleEvent[]) {
    for (const event of events) {
      const base = {
        agentId: event.agentId,
        scheduleId: event.scheduleId,
        runId: event.runId,
        chatId: event.chatId,
        at: event.at,
      };
      notifications.publish(
        event.type === "schedule.run.failed"
          ? { type: "schedule.wake.failed", ...base }
          : { type: event.type, ...base },
      );
    }
  }

  /** The run's chat, or a new one in its project. */
  async function chatFor(run: DueRun) {
    if (run.chatId) {
      const found = await storage.chats.info(run.agentId, run.chatId);
      if (found && found.project.id === run.projectId)
        return { chatId: run.chatId, newChat: false, fallback: null };
    }
    // A previous create may have committed even if storage lost its reply.
    // Use a UUIDv8 derived from the run so the next attempt finds that chat.
    const bytes = createHash("sha256")
      .update(`agentos:schedule-chat:${run.runId}`)
      .digest();
    bytes[6] = (bytes[6]! & 0x0f) | 0x80;
    bytes[8] = (bytes[8]! & 0x3f) | 0x80;
    const hex = bytes.toString("hex", 0, 16);
    const chatId = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
    const existing = await storage.chats.info(run.agentId, chatId);
    if (existing) {
      if (existing.project.id !== run.projectId) return undefined;
    } else {
      const created = await storage.chats.create(
        run.agentId,
        chatId,
        run.projectId,
        `${run.title} · ${day.format(Date.now())}`.slice(0, 120),
      );
      if ("error" in created) return undefined;
    }
    return run.chatId
      ? {
          chatId,
          newChat: false,
          fallback: "chat-missing" as const,
        }
      : { chatId, newChat: true, fallback: null };
  }

  async function deliver(run: DueRun): Promise<DeliverStatus> {
    delivering.add(run.runId);
    try {
      // A wake-up waits for the agent's turn to end, before any new chat.
      if (run.action === "wake" && deps.chat.turnInfo(run.agentId))
        return "busy";
      const target = await chatFor(run).catch(() => undefined);
      if (!target) {
        if (run.action === "notify")
          await deps.reminderUnavailable?.(run).catch(() => undefined);
        return "unavailable";
      }
      const { chatId, newChat, fallback } = target;
      const record = async (turnId: string | null) => {
        const { ok, events } = await storage.schedule({
          type: "schedule.deliver",
          agentId: run.agentId,
          runId: run.runId,
          chatId,
          turnId,
          newChat,
          fallback,
          now: Date.now(),
        });
        // A refusal can stop a chain: its notice reaches open chats.
        if (events.length) {
          publish(events);
          deps.changed(
            run.agentId,
            events.flatMap((event) => (event.chatId ? [event.chatId] : [])),
          );
        }
        return ok;
      };
      const base = {
        agentId: run.agentId,
        scheduleId: run.scheduleId,
        runId: run.runId,
        chatId,
      };
      if (run.action === "notify") {
        if (!(await record(null))) return "unavailable";
        notifications.publish({
          type: "schedule.reminder.delivered",
          ...base,
          at: Date.now(),
          late: run.late,
        });
        deps.changed(run.agentId, [chatId]);
        return "delivered";
      }
      const status = await deps.chat.startWake({
        agentId: run.agentId,
        chatId,
        runId: run.runId,
        prompt: run.payload,
        scheduled: {
          title: run.title,
          plannedAt: run.plannedAt,
          late: run.late,
          chain: run.chain && {
            hop: run.chain.hop,
            maxHops: run.chain.maxHops,
            deadline: run.chain.deadline,
          },
          fallback: fallback !== null,
        },
        mark: (turnId, at) => ({
          kind: "wake",
          id: run.runId,
          scheduleId: run.scheduleId,
          title: run.title,
          at,
          plannedAt: run.plannedAt,
          late: run.late,
          turnId,
          chain: run.chain && {
            hop: run.chain.hop,
            maxHops: run.chain.maxHops,
          },
          newChat,
          fallback,
        }),
        started: (turnId) => record(turnId),
        ended: ({ outcome, reason }) => {
          void storage
            .schedule({
              type: "schedule.finish",
              agentId: run.agentId,
              runId: run.runId,
              outcome,
              reason,
              now: Date.now(),
            })
            .then(() => {
              notifications.publish(
                outcome === "failed"
                  ? { type: "schedule.wake.failed", ...base, at: Date.now() }
                  : {
                      type: "schedule.wake.finished",
                      ...base,
                      at: Date.now(),
                      late: run.late,
                      quiet: outcome === "quiet",
                    },
              );
            })
            .catch(() => undefined)
            .finally(() => deps.changed(run.agentId, [chatId]));
        },
      });
      // A chat made for a run that could not start goes again (it is empty).
      if (status !== "started" && (newChat || fallback))
        await storage.chats.discard(run.agentId, chatId).catch(() => undefined);
      return status;
    } finally {
      delivering.delete(run.runId);
    }
  }

  return {
    deliver,
    publish,
    /** Runs being delivered right now. */
    delivering: () => [...delivering],
  };
}
