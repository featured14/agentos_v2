import { z } from "zod";

const uuid = z.uuid();
const base = {
  agentId: uuid,
  scheduleId: uuid,
  runId: z.string().max(200),
  chatId: uuid.nullable(),
  at: z.number().int(),
};

/**
 * Internal, content-free notification events. Today the scheduler publishes
 * them and nothing consumes them: the coming Notifications feature
 * subscribes here (macOS notifications, a bell). They carry IDs only;
 * a consumer reads text through the owner-scoped stores.
 */
export const notificationEvent = z.discriminatedUnion("type", [
  z.strictObject({
    type: z.literal("schedule.reminder.delivered"),
    ...base,
    late: z.boolean(),
  }),
  z.strictObject({
    type: z.literal("schedule.wake.finished"),
    ...base,
    late: z.boolean(),
    /** The agent had nothing to report (NO_REPLY). */
    quiet: z.boolean(),
  }),
  z.strictObject({ type: z.literal("schedule.wake.failed"), ...base }),
  z.strictObject({ type: z.literal("schedule.run.skipped"), ...base }),
  z.strictObject({ type: z.literal("schedule.chain.stopped"), ...base }),
]);
export type NotificationEvent = z.infer<typeof notificationEvent>;

/** A typed in-process stream of notification events. A listener's failure
 *  never reaches the publisher or other listeners. */
export class NotificationEvents {
  private listeners = new Set<(event: NotificationEvent) => void>();

  subscribe(listener: (event: NotificationEvent) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  publish(event: NotificationEvent): void {
    const parsed = notificationEvent.safeParse(event);
    if (!parsed.success) return;
    for (const listener of [...this.listeners]) {
      try {
        listener(parsed.data);
      } catch {
        // Isolated: one consumer can't break delivery or another consumer.
      }
    }
  }
}
