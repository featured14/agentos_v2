import { z } from "zod";
import { runtimeId } from "./runtimes";

export const notificationId = z.number().int().positive();
const runId = z.string().min(1).max(200);
export const notificationSource = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("reminder"),
    agentId: z.uuid(),
    chatId: z.uuid(),
    runId,
  }),
  z.strictObject({ kind: z.literal("update"), runtime: runtimeId.optional() }),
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
export const inboxCursor = z.strictObject({
  at: z.number().int(),
  id: notificationId,
});
export const inboxPage = z.strictObject({
  items: z.array(inboxItem.extend({ preview: z.string().max(280) })).max(50),
  before: inboxCursor.nullable(),
  unread: z.number().int().nonnegative(),
  through: z.number().int().nonnegative(),
});
export type InboxPage = z.infer<typeof inboxPage>;

export const soundId = z.enum([
  "message-chime",
  "wood-tap",
  "dawn-bell",
  "sea-glass",
  "felt-marimba",
  "soft-cascade",
  "warm-bubble",
  "thumb-piano",
]);
export type SoundId = z.infer<typeof soundId>;

export const soundSettings = z.strictObject({
  notificationSound: soundId,
  notificationEnabled: z.boolean(),
  messageSound: soundId,
  messageEnabled: z.boolean(),
});
export type SoundSettings = z.infer<typeof soundSettings>;
export const defaultSounds = {
  notificationSound: "wood-tap",
  notificationEnabled: true,
  messageSound: "message-chime",
  messageEnabled: true,
} satisfies SoundSettings;

export const inboxRequest = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("list"),
    before: inboxCursor.optional(),
    unread: z.boolean().optional(),
  }),
  z.strictObject({ kind: z.literal("open"), id: notificationId }),
  z.strictObject({ kind: z.literal("detail"), id: notificationId }),
  z.strictObject({ kind: z.literal("read"), id: notificationId }),
  z.strictObject({ kind: z.literal("readThrough"), through: notificationId }),
  z.strictObject({ kind: z.literal("sounds") }),
  z.strictObject({
    kind: z.literal("setSounds"),
    settings: soundSettings.partial(),
  }),
]);
export type InboxRequest = z.infer<typeof inboxRequest>;

export const inboxReplies = {
  list: inboxPage,
  open: notificationSource.nullable(),
  detail: inboxItem.nullable(),
  read: z.null(),
  readThrough: z.null(),
  sounds: soundSettings,
  setSounds: soundSettings,
};

export const noticeInput = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("update"),
    runtime: runtimeId.optional(),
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
