import { EventEmitter } from "node:events";
import type { BrowserWindow } from "electron";
import { afterEach, expect, it, vi } from "vitest";
import { installNotificationIpc } from "../src/main/notification-ipc";
import { NotificationEvents } from "../src/main/notification-events";
import { defaultSounds, type InboxItem } from "../src/shared/notifications";
import { channels } from "../src/shared/shell";

vi.mock("electron", () => ({
  ipcMain: { handle: vi.fn() },
}));

afterEach(() => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

it("delivers in-app changes while honoring mute and the sound burst limit", async () => {
  let now = 0;
  let muted = true;
  let nextId = 0;
  vi.spyOn(performance, "now").mockImplementation(() => now);
  const send = vi.fn();
  const window = Object.assign(new EventEmitter(), {
    webContents: { isLoadingMainFrame: () => false, send },
    isDestroyed: () => false,
  });
  const post = installNotificationIpc(
    vi.fn(),
    {
      notifications: {
        sounds: async () => ({
          ...defaultSounds,
          notificationEnabled: !muted,
          notificationSound: "sea-glass",
        }),
        setSounds: vi.fn(),
        list: vi.fn(),
        open: vi.fn(),
        write: vi.fn(),
        delivered: vi.fn(),
        notice: async (): Promise<InboxItem> => ({
          id: ++nextId,
          at: now,
          title: "Private title",
          preview: "Private preview",
          source: { kind: "update" },
          late: false,
          read: false,
        }),
      },
      chats: { info: vi.fn() },
    },
    new NotificationEvents(),
    window as unknown as BrowserWindow,
  );
  await post({ kind: "update", version: "1" });
  muted = false;
  await post({ kind: "update", version: "2" });
  now = 9_999;
  await post({ kind: "update", version: "3" });
  now = 10_000;
  await post({ kind: "update", version: "4" });
  expect(send.mock.calls).toEqual(
    [false, "sea-glass", false, "sea-glass"].map((sound) => [
      channels.inboxEvent,
      { kind: "changed", sound },
    ]),
  );
});
