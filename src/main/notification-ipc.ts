import { ipcMain, Notification, type BrowserWindow } from "electron";
import {
  inboxRequest,
  noticeInput,
  type InboxItem,
  type NoticeInput,
} from "../shared/notifications";
import { channels, type InboxEvent } from "../shared/shell";
import type { loadStorage } from "../storage/module";
import type { shellAuthorization } from "./agent-ipc";
import type { NotificationEvents } from "./notification-events";

const burstMs = 10_000;

export function installNotificationIpc(
  authorize: ReturnType<typeof shellAuthorization>,
  {
    notifications: store,
    chats,
  }: {
    notifications: ReturnType<typeof loadStorage>["notifications"];
    chats: Pick<ReturnType<typeof loadStorage>["chats"], "info">;
  },
  events: NotificationEvents,
  window: BrowserWindow,
  // Presence can suppress either local presentation channel independently.
  presentation = () => ({ sound: true, banner: true }),
) {
  function send(event: InboxEvent) {
    if (!window.isDestroyed() && !window.webContents.isLoadingMainFrame())
      window.webContents.send(channels.inboxEvent, event);
  }

  let soundAt = -Infinity;
  let bannerAt = -Infinity;
  const banners = new Set<Notification>();
  async function arrival(item: InboxItem, live: boolean) {
    const now = performance.now();
    const policy = presentation();
    const sound =
      live &&
      policy.sound &&
      !(await store.muted().catch(() => true)) &&
      now - soundAt >= burstMs;
    if (sound) soundAt = now;
    send({ kind: "changed", sound });

    if (
      !live ||
      !policy.banner ||
      window.isDestroyed() ||
      window.isFocused() ||
      process.platform !== "darwin" ||
      !Notification.isSupported() ||
      now - bannerAt < burstMs
    )
      return;

    bannerAt = now;
    try {
      const banner = new Notification({
        title: "AgentOS",
        body: "You have a new notification.",
        silent: true,
      });
      banners.add(banner);
      banner.once("close", () => banners.delete(banner));
      banner.once("failed", () => banners.delete(banner));
      banner.once("click", () => {
        banners.delete(banner);
        if (window.isDestroyed()) return;
        send({ kind: "activate", id: item.id });
        if (window.isMinimized()) window.restore();
        window.show();
        window.focus();
      });
      banner.show();
    } catch {
      // The inbox stays available when native delivery fails.
    }
  }

  const unsubscribe = events.subscribe((event) => {
    if (event.type !== "schedule.reminder.delivered") return;
    void store
      .delivered(event.agentId, event.scheduleId, event.runId)
      .then((item) => item && arrival(item, !event.late))
      .catch(() => send({ kind: "changed", sound: false }));
  });

  window.once("closed", () => {
    unsubscribe();
    for (const banner of banners) banner.close();
    banners.clear();
  });

  ipcMain.handle(channels.inbox, async (event, ...args: unknown[]) => {
    authorize(event, args, 1);
    const request = inboxRequest.parse(args[0]);
    if (request.kind === "list") return store.list();
    if (request.kind === "open") {
      const source = await store.open(request.id);
      if (
        source?.kind === "reminder" &&
        !(await chats.info(source.agentId, source.chatId))
      )
        return null;
      return source;
    }
    await store.write(request);
    send({ kind: "changed", sound: false });
    return null;
  });

  return async (input: NoticeInput) => {
    const item = await store.notice(noticeInput.parse(input), Date.now());
    if (item) await arrival(item, true);
  };
}
