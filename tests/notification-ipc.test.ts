import { EventEmitter } from "node:events";
import type { BrowserWindow } from "electron";
import { afterEach, expect, it, vi } from "vitest";
import { installNotificationIpc } from "../src/main/notification-ipc";
import { NotificationEvents } from "../src/main/notification-events";
import type { InboxItem } from "../src/shared/notifications";
import { channels } from "../src/shared/shell";

const native = vi.hoisted(() => ({ show: vi.fn(), close: vi.fn() }));
vi.mock("electron", async () => {
  const { EventEmitter } = await import("node:events");
  return {
    ipcMain: { handle: vi.fn() },
    Notification: class extends EventEmitter {
      static isSupported = () => true;
      constructor(private options: unknown) {
        super();
      }
      show() {
        native.show(this.options, this);
      }
      close() {
        native.close();
        this.emit("close");
      }
    },
  };
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

it("limits automatic sounds and background banners independently and opens a banner source", async () => {
  let now = 0;
  let muted = true;
  let nextId = 0;
  vi.spyOn(performance, "now").mockImplementation(() => now);
  const send = vi.fn();
  const focus = vi.fn();
  const show = vi.fn();
  const window = Object.assign(new EventEmitter(), {
    webContents: { isLoadingMainFrame: () => false, send },
    isDestroyed: () => false,
    isFocused: () => false,
    isMinimized: () => false,
    show,
    focus,
  });
  const post = installNotificationIpc(
    vi.fn(),
    {
      notifications: {
        muted: async () => muted,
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
    [false, true, false, true].map((sound) => [
      channels.inboxEvent,
      { kind: "changed", sound },
    ]),
  );

  if (process.platform === "darwin") {
    expect(native.show).toHaveBeenCalledTimes(2);
    expect(native.show.mock.calls[0]?.[0]).toEqual({
      title: "AgentOS",
      body: "You have a new notification.",
      silent: true,
    });
    const first = native.show.mock.calls[0]?.[1] as EventEmitter;
    first.emit("click");
    expect(show).toHaveBeenCalledOnce();
    expect(focus).toHaveBeenCalledOnce();
    expect(send).toHaveBeenLastCalledWith(channels.inboxEvent, {
      kind: "activate",
      id: 1,
    });
    window.emit("closed");
    expect(native.close).toHaveBeenCalledOnce();
  }
});
