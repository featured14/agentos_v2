import { randomUUID } from "node:crypto";
import { realpath } from "node:fs/promises";
import { resolve } from "node:path";
import type { BrowserWindow, IpcMainInvokeEvent } from "electron";
import { expect, it, vi } from "vitest";
import { shellAuthorization } from "../src/main/agent-ipc";
import { installChatIpc } from "../src/main/chat-ipc";
import { channels } from "../src/shared/shell";

const { handlers } = vi.hoisted(() => ({
  handlers: new Map<
    string,
    (event: IpcMainInvokeEvent, ...args: unknown[]) => Promise<void>
  >(),
}));
vi.mock("electron", () => ({
  ipcMain: { handle: handlers.set.bind(handlers) },
}));

it("authorizes the sender, streams a correlated reply and resumes the saved session", async () => {
  const agentId = randomUUID();
  const revisionId = randomUUID();
  const cwd = await realpath(process.cwd());
  const frame = { send: vi.fn(), url: "file:///test/index.html" };
  const sender = { mainFrame: frame, isDestroyed: () => false };
  const window = { webContents: sender } as unknown as BrowserWindow;
  const event = { senderFrame: frame, sender } as unknown as IpcMainInvokeEvent;
  const write = vi
    .fn<Parameters<typeof installChatIpc>[1]["runtimes"]["write"]>()
    .mockResolvedValue(true);
  const chatSession = vi
    .fn()
    .mockResolvedValueOnce(null)
    .mockResolvedValueOnce("39d97b84-2c22-4df5-b6d1-1b4e655fbf51");
  installChatIpc(
    shellAuthorization(window, frame.url),
    {
      registry: {
        get: vi.fn().mockResolvedValue({
          agent: { enabled: true },
          revision: {
            id: revisionId,
            definition: {
              kind: "main",
              config: {
                runtime: "codex",
                accountId: randomUUID(),
                model: "test-model",
                effort: "high",
                folders: [{ path: cwd }],
              },
            },
          },
        }),
        create: vi.fn(),
        list: vi.fn(),
        activate: vi.fn(),
      },
      runtimes: { write, list: vi.fn() },
      chatSession,
    },
    {
      chatLaunch: async () => ({
        bin: resolve("tests/fixtures/runtime-chat/cli.mjs"),
        env: {},
      }),
    },
    () => true,
    cwd,
    ({ bin, args }) => ({ bin: process.execPath, args: [bin, ...args] }),
  );

  const send = handlers.get(channels.chatSend);
  if (!send) throw new Error("Missing chat handler.");
  const request = { agentId, turnId: randomUUID(), prompt: "hello" };
  await expect(send({ ...event, senderFrame: null }, request)).rejects.toThrow(
    "Unauthorized",
  );
  expect(chatSession).not.toHaveBeenCalled();
  await send(event, request);
  expect(frame.send).toHaveBeenCalledWith(channels.chatEvent, {
    agentId,
    turnId: request.turnId,
    type: "delta",
    text: "Hello world",
  });
  const sessionId = "39d97b84-2c22-4df5-b6d1-1b4e655fbf51";
  expect(write).toHaveBeenCalledWith({
    type: "runtime.chat.save",
    agentId,
    binding: expect.any(String),
    sessionId,
  });
  const turnId = randomUUID();
  await send(event, { ...request, turnId, prompt: "resume" });
  expect(frame.send).toHaveBeenLastCalledWith(channels.chatEvent, {
    agentId,
    turnId,
    type: "final",
    text: "Hello world",
  });
  expect(chatSession.mock.calls[0]).toEqual(chatSession.mock.calls[1]);
});
