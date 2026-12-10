import { randomUUID } from "node:crypto";
import { access, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { BrowserWindow, IpcMainInvokeEvent } from "electron";
import { expect, it, vi } from "vitest";
import { shellAuthorization } from "../src/main/agent-ipc";
import { installChatIpc } from "../src/main/chat-ipc";
import { channels } from "../src/shared/shell";
import * as memoryBridge from "../src/memory/bridge";
import type { MemoryService } from "../src/memory/service";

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
      delete: vi.fn(),
    },
    runtimes: { write, list: vi.fn() },
    chatSession,
    chatHistory,
  };
  const chatLaunch = vi
    .fn<Parameters<typeof installChatIpc>[2]["chatLaunch"]>()
    .mockResolvedValue({
      bin: resolve("tests/fixtures/runtime-chat/cli.mjs"),
      // The fixture CLI asserts the launcher's env and command were used.
      env: { AGENTOS_EXPECT_SANDBOX: "1" },
    });
  const authorize = shellAuthorization(window, frame.url);
  const control = installChatIpc(
    authorize,
    storage,
    { chatLaunch },
    () => true,
    cwd,
    () =>
      async ({ env }) => ({
        env: { ...env, HOME: cwd, TMPDIR: cwd, AGENTOS_SANDBOX_ENV: "1" },
        launch: ({ bin, args }) => ({
          bin: process.execPath,
          args: ["--title=agentos-sandboxed", bin, ...args],
        }),
      }),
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

  // Deleting the agent stops its running turn and refuses new ones.
  const doomed = { ...request, turnId: randomUUID(), prompt: "interrupt" };
  const running = send(event, doomed);
  await vi.waitFor(() =>
    expect(frame.send).toHaveBeenCalledWith(
      channels.chatEvent,
      expect.objectContaining({ turnId: doomed.turnId, type: "delta" }),
    ),
  );
  const release = await control.hold(agentId);
  await running;
  expect(frame.send).toHaveBeenLastCalledWith(channels.chatEvent, {
    agentId,
    turnId: doomed.turnId,
    type: "interrupted",
  });
  await expect(
    send(event, { ...request, turnId: randomUUID() }),
  ).rejects.toThrow("cannot accept another turn");
  release();
  write.mockClear();
  write.mockResolvedValue(true);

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
  expect(write).not.toHaveBeenCalled();
});

it("reports a launcher setup failure without starting the runtime", async () => {
  const agentId = randomUUID();
  const cwd = await realpath(process.cwd());
  const dir = await mkdtemp(join(tmpdir(), "chat-ipc-"));
  const marker = join(dir, "spawned");
  const frame = { send: vi.fn(), url: "file:///test/index.html" };
  const sender = { mainFrame: frame, isDestroyed: () => false };
  const window = { webContents: sender } as unknown as BrowserWindow;
  const event = { senderFrame: frame, sender } as unknown as IpcMainInvokeEvent;
  const write = vi.fn();
  const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
  try {
    installChatIpc(
      shellAuthorization(window, frame.url),
      {
        registry: {
          get: vi.fn().mockResolvedValue({
            agent: { enabled: true },
            revision: {
              id: randomUUID(),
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
          delete: vi.fn(),
        },
        runtimes: { write, list: vi.fn() },
        chatSession: vi.fn().mockResolvedValue(null),
        chatHistory: vi.fn().mockResolvedValue([]),
      },
      {
        chatLaunch: async () => ({
          bin: resolve("tests/fixtures/runtime-chat/cli.mjs"),
          env: { AGENTOS_SPAWN_MARKER: marker, SECRET_TOKEN: "do-not-log" },
        }),
      },
      () => true,
      cwd,
      () => async () => {
        throw new Error("Invalid runtime credential location.");
      },
    );
    const send = handlers.get(channels.chatSend);
    if (!send) throw new Error("Missing chat handler.");
    const turnId = randomUUID();
    await send(event, { agentId, turnId, prompt: "hello" });
    expect(frame.send.mock.calls).toEqual([
      [
        channels.chatEvent,
        {
          agentId,
          turnId,
          type: "error",
          code: "turn-unavailable",
          message:
            "The agent turn could not complete. Check the workspace, runtime and storage.",
        },
      ],
    ]);
    await expect(access(marker)).rejects.toThrow();
    expect(write).not.toHaveBeenCalled();
    expect(log).toHaveBeenCalledWith(
      "Agent turn failed during sandbox launcher:",
      "Invalid runtime credential location.",
    );
    expect(JSON.stringify(log.mock.calls)).not.toContain("do-not-log");
  } finally {
    log.mockRestore();
    await rm(dir, { recursive: true, force: true });
  }
});

it("runs overlapping turns of two active agents in their own workspaces, sessions and histories", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "agentos-agents-")));
  try {
    const agents = [randomUUID(), randomUUID()] as const;
    const frame = { send: vi.fn(), url: "file:///test/index.html" };
    const sender = { mainFrame: frame, isDestroyed: () => false };
    const window = { webContents: sender } as unknown as BrowserWindow;
    const event = {
      senderFrame: frame,
      sender,
    } as unknown as IpcMainInvokeEvent;
    const write = vi
      .fn<Parameters<typeof installChatIpc>[1]["runtimes"]["write"]>()
      .mockResolvedValue(true);
    const chatSession = vi.fn().mockResolvedValue(null);
    const accounts = new Map<string, string>(
      agents.map((id) => [id, randomUUID()]),
    );
    const revisions = new Map<string, string>(
      agents.map((id) => [id, randomUUID()]),
    );
    const storage: Parameters<typeof installChatIpc>[1] = {
      registry: {
        get: vi.fn(async (id: string) => ({
          agent: { id, enabled: true, activeRevisionId: revisions.get(id)! },
          revision: {
            id: revisions.get(id)!,
            agentId: id,
            schemaVersion: 1,
            author: "local-user",
            reason: "test",
            createdAt: new Date().toISOString(),
            definition: {
              name: id,
              kind: "main",
              config: {
                runtime: "claude",
                accountId: accounts.get(id)!,
                model: "test-model",
                effort: "high",
                folders: [],
              },
            },
          },
        })) as unknown as Parameters<
          typeof installChatIpc
        >[1]["registry"]["get"],
        create: vi.fn(),
        list: vi.fn(),
        activate: vi.fn(),
        delete: vi.fn(),
      },
      runtimes: { write, list: vi.fn() },
      chatSession,
      chatHistory: vi.fn().mockResolvedValue([]),
    };
    const prepared: { agentId: string; accountId: string; cwd: string }[] = [];
    installChatIpc(
      shellAuthorization(window, frame.url),
      storage,
      {
        chatLaunch: vi.fn().mockResolvedValue({
          bin: resolve("tests/fixtures/runtime-chat/cli.mjs"),
          env: {},
        }),
      },
      () => true,
      root,
      () =>
        async ({ env, agentId, accountId, cwd }) => {
          prepared.push({ agentId, accountId, cwd });
          return {
            env,
            launch: ({ bin, args }) => ({
              bin: process.execPath,
              args: [bin, ...args],
            }),
          };
        },
    );
    const send = handlers.get(channels.chatSend);
    const interrupt = handlers.get(channels.chatInterrupt);
    if (!send || !interrupt) throw new Error("Missing chat handlers.");

    // The first agent's turn stays open while the second one's completes.
    const [first, second] = agents;
    const long = { agentId: first, turnId: randomUUID(), prompt: "interrupt" };
    const pending = send(event, long);
    await vi.waitFor(() =>
      expect(frame.send).toHaveBeenCalledWith(
        channels.chatEvent,
        expect.objectContaining({ agentId: first, type: "delta" }),
      ),
    );
    const short = { agentId: second, turnId: randomUUID(), prompt: "hello" };
    await send(event, short);
    expect(frame.send).toHaveBeenCalledWith(channels.chatEvent, {
      agentId: second,
      turnId: short.turnId,
      type: "final",
      text: "Hello world",
    });
    await interrupt(event, first, long.turnId);
    await pending;

    expect(prepared).toEqual(
      agents.map((agentId) => ({
        agentId,
        accountId: accounts.get(agentId),
        cwd: join(root, agentId),
      })),
    );
    expect(chatSession.mock.calls.map(([agentId]) => agentId)).toEqual([
      first,
      second,
    ]);
    const bindings = chatSession.mock.calls.map(([, binding]) => binding);
    expect(new Set(bindings).size).toBe(2);
    expect(write).toHaveBeenCalledWith({
      type: "runtime.chat.save",
      agentId: second,
      binding: bindings[1],
      sessionId: expect.any(String),
      turn: expect.objectContaining({ turnId: short.turnId, prompt: "hello" }),
    });
    expect(write).toHaveBeenCalledWith({
      type: "runtime.chat.record",
      agentId: first,
      turn: expect.objectContaining({
        turnId: long.turnId,
        prompt: "interrupt",
        state: "interrupted",
      }),
    });
    expect(write).toHaveBeenCalledTimes(2);
    for (const [, payload] of frame.send.mock.calls)
      expect(payload.turnId).toBe(
        payload.agentId === first ? long.turnId : short.turnId,
      );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("prepends recall, rebinds the first turn log, closes the bridge and skips memory for opt-out", async () => {
  const agentId = randomUUID();
  const cwd = await realpath(process.cwd());
  const frame = { send: vi.fn(), url: "file:///test/index.html" };
  const sender = { mainFrame: frame, isDestroyed: () => false };
  const event = { senderFrame: frame, sender } as unknown as IpcMainInvokeEvent;
  const window = { webContents: sender } as unknown as BrowserWindow;
  const bridge = vi.spyOn(memoryBridge, "bridge");
  const prompt = "What did we decide about that one?";
  const recalled = {
    query: prompt,
    prompt: "<agentos_memories>{}</agentos_memories>\n\n",
    tokens: 12,
    candidates: [],
    injected: [],
    latency: 1,
  };
  const memory = {
    recall: vi.fn().mockResolvedValue(recalled),
    call: vi.fn().mockResolvedValue(null),
    onActivity: vi.fn(),
    stop: vi.fn(),
  } satisfies MemoryService;
  const chatSession = vi.fn().mockResolvedValue(null);
  const chatHistory = vi
    .fn()
    .mockResolvedValue([
      { text: "The prior answer.", prompt: "Earlier question" },
    ]);
  const write = vi.fn();
  const prepare = vi.fn<
    NonNullable<ReturnType<NonNullable<Parameters<typeof installChatIpc>[5]>>>
  >(async ({ env, bridgeFiles }) => ({
    env: {
      ...env,
      AGENTOS_EXPECT_PROMPT: bridgeFiles ? recalled.prompt + prompt : prompt,
    },
    launch: ({ bin, args }) => ({
      bin: process.execPath,
      args: [bin, ...args],
    }),
  }));
  try {
    installChatIpc(
      shellAuthorization(window, frame.url),
      {
        registry: {
          get: vi.fn().mockResolvedValue({
            agent: { enabled: true },
            revision: {
              id: randomUUID(),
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
          delete: vi.fn(),
        },
        runtimes: { write, list: vi.fn() },
        chatSession,
        chatHistory,
      },
      {
        chatLaunch: async () => ({
          bin: resolve("tests/fixtures/runtime-chat/cli.mjs"),
          env: {},
        }),
      },
      () => true,
      cwd,
      () => prepare,
      { service: memory, script: resolve("out/memory/stdio.js") },
    );
    const send = handlers.get(channels.chatSend)!;
    const turnId = randomUUID();
    await send(event, { agentId, turnId, prompt });
    expect(memory.recall).toHaveBeenCalledWith(
      expect.objectContaining({ agentId, turnId, session: turnId }),
      prompt,
      "The prior answer.",
    );
    expect(bridge).toHaveBeenCalledTimes(1);
    expect(prepare.mock.calls[0]![0].bridgeFiles).toHaveLength(2);
    const broker = await bridge.mock.results[0]!.value;
    await expect(
      fetch(broker.env.AGENTOS_MEMORY_URL, {
        method: "POST",
        headers: { Authorization: "Bearer " + broker.env.AGENTOS_MEMORY_TOKEN },
      }),
    ).rejects.toThrow();
    expect(memory.call).toHaveBeenNthCalledWith(2, {
      kind: "log",
      who: expect.objectContaining({
        agentId,
        turnId,
        session: "39d97b84-2c22-4df5-b6d1-1b4e655fbf51",
      }),
      value: recalled,
    });

    await send(event, {
      agentId,
      turnId: randomUUID(),
      prompt,
      noMemory: true,
    });
    expect(memory.recall).toHaveBeenCalledTimes(1);
    expect(chatHistory).toHaveBeenCalledTimes(1);
    expect(bridge).toHaveBeenCalledTimes(1);
    expect(prepare.mock.calls[1]![0].bridgeFiles).toBeUndefined();
    expect(chatSession.mock.calls[1]![1]).not.toBe(
      chatSession.mock.calls[0]![1],
    );
    expect(write).toHaveBeenCalledTimes(2);
    expect(write).toHaveBeenLastCalledWith(
      expect.objectContaining({
        type: "runtime.chat.save",
        turn: expect.objectContaining({ noMemory: true, prompt }),
      }),
    );
  } finally {
    bridge.mockRestore();
  }
});
