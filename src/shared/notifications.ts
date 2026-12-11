import { z } from "zod";

export const notificationId = z.number().int().positive();
const runId = z.string().min(1).max(200);
export const notificationSource = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("reminder"),
    agentId: z.uuid(),
    chatId: z.uuid(),
    runId,
  }),
  z.strictObject({ kind: z.literal("update") }),
  z.strictObject({
    kind: z.literal("delivery"),
    agentId: z.uuid(),
    scheduleId: z.uuid(),
  }),
]);
export type NotificationSource = z.infer<typeof notificationSource>;

export const inboxItem = z.strictObject({
  id: notificationId,
  source: notificationSource,
  title: z.string(),
  preview: z.string(),
  at: z.number().int(),
  late: z.boolean(),
  read: z.boolean(),
});
export type InboxItem = z.infer<typeof inboxItem>;

export const inboxRequest = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("list") }),
  z.strictObject({ kind: z.literal("open"), id: notificationId }),
  z.strictObject({ kind: z.literal("read"), id: notificationId }),
  z.strictObject({ kind: z.literal("readThrough"), through: notificationId }),
  z.strictObject({ kind: z.literal("mute"), muted: z.boolean() }),
]);
export type InboxRequest = z.infer<typeof inboxRequest>;

export const inboxReplies = {
  list: z.strictObject({ items: z.array(inboxItem), muted: z.boolean() }),
  open: notificationSource.nullable(),
  read: z.null(),
  readThrough: z.null(),
  mute: z.null(),
};

export const noticeInput = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("update"),
    version: z.string().min(1).max(80),
  }),
  z.strictObject({
    kind: z.literal("delivery"),
    agentId: z.uuid(),
    scheduleId: z.uuid(),
    runId,
  }),
]);
export type NoticeInput = z.infer<typeof noticeInput>;
