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
    (event: IpcMainInvokeEvent, ...args: unknown[]) => void | Promise<void>
  >(),
}));
vi.mock("electron", () => ({
  ipcMain: { handle: handlers.set.bind(handlers) },
}));

it("authorizes the sender, streams and resumes, rejects busy sends, and only interrupts a matching authorized turn", async () => {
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
  const chatHistory = vi.fn().mockResolvedValue([]);
  const storage: Parameters<typeof installChatIpc>[1] = {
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
    chatHistory,
  };
  const chatLaunch = vi
    .fn<Parameters<typeof installChatIpc>[2]["chatLaunch"]>()
    .mockResolvedValue({
      bin: resolve("tests/fixtures/runtime-chat/cli.mjs"),
      env: {},
    });
  const authorize = shellAuthorization(window, frame.url);
  installChatIpc(
    authorize,
    storage,
    { chatLaunch },
    () => true,
    cwd,
    ({ bin, args }) => ({ bin: process.execPath, args: [bin, ...args] }),
  );

  const send = handlers.get(channels.chatSend);
  const interrupt = handlers.get(channels.chatInterrupt);
  const history = handlers.get(channels.chatHistory);
  if (!send || !interrupt || !history)
    throw new Error("Missing chat handlers.");
  expect(() => history({ ...event, senderFrame: null }, agentId)).toThrow(
    "Unauthorized",
  );
  expect(() => history(event, "invalid")).toThrow();
  expect(chatHistory).not.toHaveBeenCalled();
  await expect(history(event, agentId)).resolves.toEqual([]);
  expect(chatHistory).toHaveBeenCalledWith(agentId);
  const request = { agentId, turnId: randomUUID(), prompt: "hello" };
  await expect(send({ ...event, senderFrame: null }, request)).rejects.toThrow(
    "Unauthorized",
  );
  expect(chatSession).not.toHaveBeenCalled();
  const reply = send(event, request);
  expect(() =>
    interrupt({ ...event, senderFrame: null }, agentId, request.turnId),
  ).toThrow("Unauthorized");
  await interrupt(event, agentId, randomUUID());
  await expect(send(event, request)).rejects.toThrow(
    "cannot accept another turn",
  );
  await reply;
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
    turn: expect.objectContaining({
      turnId: request.turnId,
      prompt: request.prompt,
      text: "Hello world",
    }),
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

  const live = { ...request, turnId: randomUUID(), prompt: "interrupt" };
  const pending = send(event, live);
  try {
    await vi.waitFor(() =>
      expect(frame.send).toHaveBeenCalledWith(
        channels.chatEvent,
        expect.objectContaining({ turnId: live.turnId, type: "delta" }),
      ),
    );
    await interrupt(event, agentId, live.turnId);
    await pending;
    expect(frame.send).toHaveBeenLastCalledWith(channels.chatEvent, {
      agentId,
      turnId: live.turnId,
      type: "interrupted",
    });
    expect(write).toHaveBeenCalledTimes(3);
    expect(write).toHaveBeenLastCalledWith({
      type: "runtime.chat.record",
      agentId,
      turn: expect.objectContaining({
        state: "interrupted",
        turnId: live.turnId,
      }),
    });
  } finally {
    await interrupt(event, agentId, live.turnId);
    await pending;
  }

  const beforeStart = { ...request, turnId: randomUUID() };
  const canceled = send(event, beforeStart);
  await interrupt(event, agentId, beforeStart.turnId);
  await canceled;
  expect(frame.send).toHaveBeenLastCalledWith(channels.chatEvent, {
    agentId,
    turnId: beforeStart.turnId,
    type: "interrupted",
    beforeStart: true,
  });

  installChatIpc(authorize, storage, { chatLaunch }, () => true, cwd);
  const blockedSend = handlers.get(channels.chatSend)!;
  const noSandbox = { ...request, turnId: randomUUID() };
  await blockedSend(event, noSandbox);
  expect(frame.send).toHaveBeenLastCalledWith(channels.chatEvent, {
    agentId,
    turnId: noSandbox.turnId,
    type: "error",
    code: "sandbox-unavailable",
    message: "The sandbox launcher is not available.",
  });
  chatLaunch.mockResolvedValueOnce(undefined);
  const offline = { ...request, turnId: randomUUID() };
  await blockedSend(event, offline);
  expect(frame.send).toHaveBeenLastCalledWith(channels.chatEvent, {
    agentId,
    turnId: offline.turnId,
    type: "error",
    code: "runtime-disconnected",
    message: "Connect a runtime account to start chatting.",
  });
  expect(write).toHaveBeenCalledTimes(3);
});
