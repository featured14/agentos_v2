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

  let pending: ReturnType<typeof setTimeout> | undefined;
  let pendingSound: InboxEvent["sound"] = false;
  function invalidate(sound: InboxEvent["sound"] = false) {
    pendingSound ||= sound;
    pending ??= setTimeout(() => {
      pending = undefined;
      send({ kind: "changed", sound: pendingSound });
      pendingSound = false;
    }, 100);
  }
  const stopChanges = store.onChanged(() => invalidate());
  const stopHealth = store.onHealth((available) =>
    send({ kind: "changed", sound: false, available }),
  );
  window.once("closed", () => {
    clearTimeout(pending);
    stopChanges();
    stopHealth();
  });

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
    invalidate(sound);
  }

  const unsubscribe = events.subscribe((event) => {
    if (event.type !== "schedule.reminder.delivered") return;
    void store
      .delivered(event.agentId, event.scheduleId, event.runId)
      .then((item) => item && arrival(!event.late))
      .catch(() => invalidate());
  });

  window.once("closed", unsubscribe);

  ipcMain.handle(channels.inbox, async (event, ...args: unknown[]) => {
    authorize(event, args, 1);
    const request = inboxRequest.parse(args[0]);
    if (request.kind === "sounds") return store.sounds();
    if (request.kind === "setSounds") return store.setSounds(request.settings);
    if (request.kind === "list") {
      try {
        return await store.list(request);
      } catch (error) {
        send({ kind: "changed", sound: false, available: store.available() });
        throw error;
      }
    }
    if (request.kind === "open" || request.kind === "detail") {
      const detail =
        request.kind === "detail" ? await store.detail(request.id) : undefined;
      const source =
        request.kind === "detail"
          ? detail?.source
          : await store.open(request.id);
      if (
        source?.kind === "reminder" &&
        !(await chats.info(source.agentId, source.chatId))
      )
        return null;
      return request.kind === "detail" ? detail : source;
    }
    await store.write(request);
    invalidate();
    return null;
  });

  return async (input: NoticeInput) => {
    const item = await store.notice(noticeInput.parse(input), Date.now());
    if (item) await arrival(true);
  };
}
