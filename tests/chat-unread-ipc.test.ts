import { randomUUID } from "node:crypto";
import type { BrowserWindow, IpcMainInvokeEvent } from "electron";
import { expect, it, vi } from "vitest";
import { installChatUnreadIpc } from "../src/main/chat-unread-ipc";
import { shellAuthorization } from "../src/main/agent-ipc";
import { channels } from "../src/shared/shell";

const { handlers } = vi.hoisted(() => ({
  handlers: new Map<
    string,
    (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown
  >(),
}));
vi.mock("electron", () => ({
  ipcMain: { handle: handlers.set.bind(handlers) },
}));

it("authorizes sender and UUIDs before targeting one main agent's chat", async () => {
  const frame = { url: "file:///fixture/index.html" };
  const webContents = { mainFrame: frame };
  const authorize = shellAuthorization(
    { webContents } as unknown as BrowserWindow,
    frame.url,
  );
  const get = vi.fn();
  const unread = vi.fn(async () => 1);
  installChatUnreadIpc(authorize, {
    registry: { get },
    chats: { unread },
  } as unknown as Parameters<typeof installChatUnreadIpc>[1]);
  const handle = handlers.get(channels.chatUnread)!;
  const event = {
    sender: webContents,
    senderFrame: frame,
  } as unknown as IpcMainInvokeEvent;
  const agentId = randomUUID();
  const chatId = randomUUID();
  await expect(
    handle(
      {
        ...event,
        senderFrame: { url: "https://example.test" },
      } as IpcMainInvokeEvent,
      agentId,
      chatId,
    ),
  ).rejects.toThrow();
  await expect(handle(event, "bad", chatId)).rejects.toThrow();
  await expect(handle(event, agentId, chatId, "extra")).rejects.toThrow();
  expect(get).not.toHaveBeenCalled();
  get
    .mockResolvedValueOnce(null)
    .mockResolvedValueOnce({ revision: { definition: { kind: "delegated" } } })
    .mockResolvedValue({ revision: { definition: { kind: "main" } } });
  expect(await handle(event, agentId, chatId)).toBe(false);
  expect(await handle(event, agentId, chatId)).toBe(false);
  expect(unread).not.toHaveBeenCalled();
  expect(await handle(event, agentId, chatId)).toBe(true);
  expect(unread).toHaveBeenCalledExactlyOnceWith(agentId, chatId);
  unread.mockResolvedValueOnce(0);
  expect(await handle(event, agentId, chatId)).toBe(false);
  unread.mockRejectedValueOnce(new Error("unavailable"));
  expect(await handle(event, agentId, chatId)).toBe(false);
});
