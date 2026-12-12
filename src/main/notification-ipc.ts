import { ipcMain, type BrowserWindow } from "electron";
import {
  inboxRequest,
  noticeInput,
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
) {
  function send(event: InboxEvent) {
    if (!window.isDestroyed() && !window.webContents.isLoadingMainFrame())
      window.webContents.send(channels.inboxEvent, event);
  }

  let soundAt = -Infinity;
  async function arrival(live: boolean) {
    // Future OS delivery can attach here for newly persisted, live arrivals.
    const now = performance.now();
    const settings = live && (await store.sounds().catch(() => undefined));
    const sound =
      !!settings &&
      settings.notificationEnabled &&
      now - soundAt >= burstMs &&
      settings.notificationSound;
    if (sound) soundAt = now;
    send({ kind: "changed", sound });
  }

  const unsubscribe = events.subscribe((event) => {
    if (event.type !== "schedule.reminder.delivered") return;
    void store
      .delivered(event.agentId, event.scheduleId, event.runId)
      .then((item) => item && arrival(!event.late))
      .catch(() => send({ kind: "changed", sound: false }));
  });

  window.once("closed", unsubscribe);

  ipcMain.handle(channels.inbox, async (event, ...args: unknown[]) => {
    authorize(event, args, 1);
    const request = inboxRequest.parse(args[0]);
    if (request.kind === "sounds") return store.sounds();
    if (request.kind === "setSounds") return store.setSounds(request.settings);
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
    if (item) await arrival(true);
  };
}
