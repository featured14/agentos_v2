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
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

it("delivers in-app changes while honoring mute and the sound burst limit", async () => {
  vi.useFakeTimers();
  let now = 0;
  let muted = true;
  let nextId = 0;
  let changed: (() => void) | undefined;
  let health: ((available: boolean) => void) | undefined;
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
        available: () => true,
        onChanged: (listener) => {
          changed = listener;
          return () => {
            changed = undefined;
          };
        },
        onHealth: (listener) => {
          health = listener;
          return () => {
            health = undefined;
          };
        },
        detail: vi.fn(),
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
  await vi.advanceTimersByTimeAsync(100);
  muted = false;
  await post({ kind: "update", version: "2" });
  await vi.advanceTimersByTimeAsync(100);
  now = 9_999;
  await post({ kind: "update", version: "3" });
  await vi.advanceTimersByTimeAsync(100);
  now = 10_000;
  await post({ kind: "update", version: "4" });
  await vi.advanceTimersByTimeAsync(100);
  expect(send.mock.calls).toEqual(
    [false, "sea-glass", false, "sea-glass"].map((sound) => [
      channels.inboxEvent,
      { kind: "changed", sound },
    ]),
  );
  send.mockClear();
  for (let i = 0; i < 200; i++) changed?.();
  expect(send).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(100);
  expect(send.mock.calls).toEqual([
    [channels.inboxEvent, { kind: "changed", sound: false }],
  ]);
  console.info(
    `200 change callbacks -> ${send.mock.calls.length} bounded catch-up event, ${Buffer.byteLength(JSON.stringify(send.mock.calls[0]![1]))} payload bytes`,
  );
  health?.(false);
  health?.(true);
  expect(send.mock.calls.slice(-2).map((call) => call[1])).toEqual([
    { kind: "changed", sound: false, available: false },
    { kind: "changed", sound: false, available: true },
  ]);
  window.emit("closed");
  expect(changed).toBeUndefined();
  expect(health).toBeUndefined();
});
