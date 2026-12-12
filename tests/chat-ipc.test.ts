import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { BrowserWindow, IpcMainInvokeEvent, WebContents } from "electron";
import { build } from "esbuild";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { hostRequest } from "../src/agent/protocol";
import { Supervisor } from "../src/core/supervisor";
import { shellAuthorization } from "../src/main/agent-ipc";
import { agentServices } from "../src/main/agent-services";
import { installChatIpc } from "../src/main/chat-ipc";
import { installWorkIpc } from "../src/main/work-ipc";
import type { MemoryService } from "../src/memory/service";
import { channels, type AgentProcessState } from "../src/shared/shell";
import type { ChatEvent } from "../src/shared/chat";

const { handlers } = vi.hoisted(() => ({
  handlers: new Map<
    string,
    (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown
  >(),
}));
vi.mock("electron", () => ({
  ipcMain: { handle: handlers.set.bind(handlers) },
}));

// Real agent processes: allow for a loaded machine running suites at once.
vi.setConfig({ testTimeout: 20_000 });

const cli = resolve("tests/fixtures/runtime-chat/cli.mjs");
let root: string;
let entry: string;
let hostDir: string;

beforeAll(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "agentos-chat-ipc-")));
  // Under out/, so the host finds the bundled process-group helper.
  // Unique per run: concurrent runs in one checkout must not share it.
  hostDir = resolve("out", "test-agent-host-" + randomUUID());
  entry = join(hostDir, "host.js");
  // The real agent host, with a node launcher in place of Seatbelt.
  await build({
    entryPoints: [resolve("tests/fixtures/agent-host.ts")],
    outfile: entry,
    bundle: true,
    platform: "node",
    format: "cjs",
    target: "node22",
    logLevel: "silent",
  });
});
afterAll(async () => {
  await rm(root, { recursive: true, force: true });
  await rm(hostDir, { recursive: true, force: true });
});

function alive(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** Each test agent's chat (in its General project). */
const chats = new Map<string, string>();
const generals = new Map<string, string>();
function chatFor(agentId: string) {
  if (!chats.has(agentId)) {
    chats.set(agentId, randomUUID());
    generals.set(agentId, randomUUID());
  }
  return chats.get(agentId)!;
}

/** The kernel side of chat: storage and runtime fakes, a real supervisor
 *  running real agent hosts, and the chat IPC handlers. */
function kernel({
  runtime = "codex",
  memory,
  enabled = new Set<string>(),
  env = {},
}: {
  runtime?: "claude" | "codex";
  memory?: Pick<MemoryService, "recall" | "call">;
  enabled?: Set<string>;
  env?: Record<string, string>;
} = {}) {
  const accounts = new Map<string, string>();
  const account = (id: string) => {
    if (!accounts.has(id)) accounts.set(id, randomUUID());
    return accounts.get(id)!;
  };
  const write = vi.fn().mockResolvedValue(true);
  const storage = {
    registry: {
      get: vi.fn(async (id: string) => {
        if (!enabled.has(id)) return null;
        const revisionId = randomUUID();
        // A schema-valid entry: the agent host validates it.
        return {
          agent: { id, enabled: true, activeRevisionId: revisionId },
          revision: {
            id: revisionId,
            agentId: id,
            schemaVersion: 1,
            author: "local-user",
            reason: "test",
            createdAt: new Date().toISOString(),
            definition: {
              name: "Agent",
              kind: "main",
              config: {
                preset: "blank",
                color: "Teal",
                persona: "",
                runtime,
                accountId: account(id),
                model: "test-model",
                effort: "high",
                fullAccess: false,
                folders: [{ path: root, mode: "write" }],
              },
            },
          },
        };
      }),
      list: vi.fn(async () => [...enabled].map((id) => ({ id }))),
      create: vi.fn(),
      activate: vi.fn(),
      delete: vi.fn(),
    },
    runtimes: { write, list: vi.fn().mockResolvedValue({ accounts: [] }) },
    latestUsage: vi.fn().mockResolvedValue([]),
    chatSession: vi.fn().mockResolvedValue(null),
    chatContinuation: vi.fn().mockResolvedValue({ continuation: null }),
    chatPage: vi.fn().mockResolvedValue({ turns: [], before: null }),
    chatTurn: vi.fn().mockResolvedValue(null),
    chatSearch: vi.fn().mockResolvedValue([]),
    chats: {
      info: vi.fn(async (agentId: string, chatId: string) => {
        if (chatId !== chatFor(agentId)) return null;
        const projectId = generals.get(agentId)!;
        return {
          chat: {
            id: chatId,
            projectId,
            title: "",
            createdAt: 1,
            lastAt: 1,
            unread: 0,
          },
          project: {
            id: projectId,
            name: "General",
            general: true,
            createdAt: 1,
            archivedAt: null,
          },
        };
      }),
    },
  } as unknown as Parameters<typeof agentServices>[0]["storage"] &
    Parameters<typeof installChatIpc>[2];
  const chatLaunch = vi.fn().mockResolvedValue({
    bin: cli,
    // The fixture CLI asserts the launcher's env and command were used.
    env: { AGENTOS_EXPECT_SANDBOX: "1", ...env },
  });
  const supervisor = new Supervisor(process.execPath, entry, {
    env: { PATH: process.env.PATH ?? "" },
    chat: (agentId) => ({
      agentId,
      data: root,
      home: root,
      app: root,
      tempDir: tmpdir(),
      executableDirs: [],
      workspaceRoot: root,
      toolHelper: resolve("out/tools/agentos-mcp"),
      ...(memory && { memory: true }),
    }),
    host: agentServices({ storage, runtimes: { chatLaunch }, memory }),
  });
  supervisor.start();
  const frame = { send: vi.fn(), url: "file:///test/index.html" };
  const states: AgentProcessState[] = [];
  const sender = {
    mainFrame: frame,
    isDestroyed: () => false,
    send: (channel: string, state: AgentProcessState) => {
      if (channel === channels.agentProcessEvent) states.push({ ...state });
    },
  };
  const window = { webContents: sender } as unknown as BrowserWindow;
  const event = { senderFrame: frame, sender } as unknown as IpcMainInvokeEvent;
  const control = installChatIpc(
    shellAuthorization(window, frame.url),
    supervisor,
    storage,
    () => true,
    () => true,
    sender as unknown as WebContents,
  );
  const handler = (channel: string) => {
    const found = handlers.get(channel);
    if (!found) throw new Error("Missing handler " + channel);
    return (...args: unknown[]) => found(event, ...args);
  };
  const events = (agentId: string, turnId: string) =>
    frame.send.mock.calls
      .map(([, payload]) => payload as ChatEvent)
      .filter((value) => value.agentId === agentId && value.turnId === turnId)
      .map(({ chatId, ...value }) => {
        // Every event names the turn's chat.
        expect(chatId).toBe(chatFor(agentId));
        return value;
      });
  return {
    supervisor,
    storage,
    write,
    frame,
    event,
    states,
    control,
    events,
    send: (request: {
      agentId: string;
      chatId?: string;
      [key: string]: unknown;
    }) =>
      handler(channels.chatSend)({
        chatId: chatFor(request.agentId),
        ...request,
      }),
    interrupt: handler(channels.chatInterrupt),
    compact: handler(channels.chatCompact),
    history: handler(channels.chatHistory),
    restart: handler(channels.agentRestart),
    processState: handler(channels.agentProcess),
    async close() {
      await control.stop();
      await supervisor.stop();
    },
  };
}

it("runs an authorized turn in the agent's own process and relays its events", async () => {
  const agentId = randomUUID();
  const k = kernel({ enabled: new Set([agentId]) });
  try {
    expect(() =>
      handlers.get(channels.chatHistory)!(
        { ...k.event, senderFrame: null } as unknown as IpcMainInvokeEvent,
        agentId,
        chatFor(agentId),
        null,
      ),
    ).toThrow("Unauthorized");
    const chatId = chatFor(agentId);
    await expect(k.history(agentId, chatId, null)).resolves.toEqual({
      turns: [],
      before: null,
    });
    expect(k.storage.chatPage).toHaveBeenLastCalledWith(agentId, chatId, {
      limit: 50,
    });
    await k.history(agentId, chatId, 7);
    expect(k.storage.chatPage).toHaveBeenLastCalledWith(agentId, chatId, {
      limit: 50,
      before: 7,
    });
    expect(() => k.history(agentId, chatId, "7")).toThrow();
    expect(() => k.history(agentId, chatId)).toThrow("Unauthorized");
    // Another agent's chat, or none, is refused before any host starts.
    await expect(
      k.send({
        agentId,
        chatId: randomUUID(),
        turnId: randomUUID(),
        prompt: "x",
      }),
    ).rejects.toThrow("cannot accept another turn");

    const turnId = randomUUID();
    await k.send({ agentId, turnId, prompt: "hello" });
    const host = k.supervisor.get(agentId)!;
    expect(host.status.state).toBe("running");
    expect(host.status.pid).not.toBe(process.pid);
    expect(k.events(agentId, turnId)).toEqual(
      expect.arrayContaining([
        { agentId, turnId, type: "start" },
        { agentId, turnId, type: "delta", text: "Hello world" },
        { agentId, turnId, type: "final", text: "Hello world" },
      ]),
    );
    expect(k.write).toHaveBeenCalledWith({
      type: "runtime.chat.save",
      agentId,
      chatId: chatFor(agentId),
      binding: expect.any(String),
      sessionId: "39d97b84-2c22-4df5-b6d1-1b4e655fbf51",
      turn: expect.objectContaining({ turnId, prompt: "hello" }),
    });

    // One turn at a time; an interrupt must name the running turn.
    const live = { agentId, turnId: randomUUID(), prompt: "interrupt" };
    const pending = k.send(live);
    await vi.waitFor(() =>
      expect(k.events(agentId, live.turnId)).toContainEqual(
        expect.objectContaining({ type: "delta" }),
      ),
    );
    await expect(
      k.send({ agentId, turnId: randomUUID(), prompt: "hello" }),
    ).rejects.toThrow("cannot accept another turn");
    await k.interrupt(agentId, randomUUID());
    await k.interrupt(agentId, live.turnId);
    await pending;
    expect(k.events(agentId, live.turnId).at(-1)).toEqual({
      agentId,
      turnId: live.turnId,
      type: "interrupted",
    });
    expect(k.write).toHaveBeenLastCalledWith({
      type: "runtime.chat.record",
      agentId,
      chatId: chatFor(agentId),
      turn: expect.objectContaining({
        turnId: live.turnId,
        state: "interrupted",
      }),
    });

    // A turn for an unknown agent starts no process.
    const stranger = randomUUID();
    await expect(
      k.send({ agentId: stranger, turnId: randomUUID(), prompt: "hello" }),
    ).rejects.toThrow("cannot accept another turn");
    expect(k.supervisor.get(stranger)).toBeUndefined();
  } finally {
    await k.close();
  }
});

it("starts one process per enabled main agent, stops it on hold and restarts it", async () => {
  const [alpha, beta] = [randomUUID(), randomUUID()];
  const enabled = new Set([alpha, beta]);
  const k = kernel({ enabled });
  try {
    await k.control.sync();
    await vi.waitFor(() =>
      expect(
        [alpha, beta].map((id) => k.supervisor.get(id)?.status.state),
      ).toEqual(["running", "running"]),
    );
    const pids = [alpha, beta].map((id) => k.supervisor.get(id)!.status.pid!);
    expect(new Set(pids).size).toBe(2);

    // Hold (agent deletion) stops the process and refuses turns.
    const release = await k.control.hold(alpha);
    expect(k.supervisor.get(alpha)).toBeUndefined();
    await vi.waitFor(() => expect(alive(pids[0]!)).toBe(false));
    await expect(
      k.send({ agentId: alpha, turnId: randomUUID(), prompt: "hello" }),
    ).rejects.toThrow("cannot accept another turn");
    expect(k.supervisor.get(beta)!.status.pid).toBe(pids[1]);
    enabled.delete(alpha);
    release();
    await k.control.sync();
    expect(k.supervisor.get(alpha)).toBeUndefined();

    // A manually stopped host restarts from the UI.
    await k.supervisor.get(beta)!.stop();
    expect(await k.processState(beta)).toEqual({
      agentId: beta,
      state: "offline",
      lastFailure: null,
      restarting: false,
    });
    expect(k.restart(beta)).toBe(true);
    await vi.waitFor(() =>
      expect(k.supervisor.get(beta)!.status.state).toBe("running"),
    );
    const turnId = randomUUID();
    await k.send({ agentId: beta, turnId, prompt: "hello" });
    expect(k.events(beta, turnId).at(-1)).toMatchObject({ type: "final" });
  } finally {
    await k.close();
  }
});

it("marks the turn interrupted, reaps its CLI and restarts when an agent process crashes, without touching other agents", async () => {
  const [crashing, steady] = [randomUUID(), randomUUID()];
  const pidFile = join(root, "cli-" + crashing);
  const k = kernel({
    enabled: new Set([crashing, steady]),
    env: { AGENTOS_PID_FILE: pidFile },
  });
  try {
    await k.control.sync();
    await vi.waitFor(() =>
      expect(k.supervisor.get(steady)?.status.state).toBe("running"),
    );
    const steadyPid = k.supervisor.get(steady)!.status.pid;
    const live = {
      agentId: crashing,
      turnId: randomUUID(),
      prompt: "interrupt",
    };
    const pending = k.send(live);
    await vi.waitFor(() =>
      expect(k.events(crashing, live.turnId)).toContainEqual(
        expect.objectContaining({ type: "delta" }),
      ),
    );
    const runtimePid = Number(await readFile(pidFile, "utf8"));
    expect(alive(runtimePid)).toBe(true);
    const host = k.supervisor.get(crashing)!;
    const crashedPid = host.status.pid!;
    process.kill(crashedPid, "SIGKILL");
    await pending;

    expect(k.events(crashing, live.turnId).at(-1)).toEqual({
      agentId: crashing,
      turnId: live.turnId,
      type: "interrupted",
    });
    expect(k.write).toHaveBeenCalledWith({
      type: "runtime.chat.record",
      agentId: crashing,
      chatId: chatFor(crashing),
      turn: expect.objectContaining({
        turnId: live.turnId,
        prompt: "interrupt",
        text: "Hello world",
        state: "interrupted",
      }),
    });
    // The detached runtime group is reaped with the dead host.
    await vi.waitFor(() => expect(alive(runtimePid)).toBe(false), {
      timeout: 5000,
    });
    await vi.waitFor(() =>
      expect(k.states).toContainEqual({
        agentId: crashing,
        state: "offline",
        lastFailure: expect.any(String),
        // Offline between the crash and the automatic restart.
        restarting: true,
      }),
    );

    // The other agent keeps its process and keeps working meanwhile.
    const other = randomUUID();
    await k.send({ agentId: steady, turnId: other, prompt: "hello" });
    expect(k.events(steady, other).at(-1)).toMatchObject({ type: "final" });
    expect(k.supervisor.get(steady)!.status.pid).toBe(steadyPid);

    // The crashed agent restarts on its own and takes new turns.
    await vi.waitFor(
      () => {
        expect(host.status.state).toBe("running");
        expect(host.status.pid).not.toBe(crashedPid);
      },
      { timeout: 5000 },
    );
    const again = randomUUID();
    await k.send({ agentId: crashing, turnId: again, prompt: "hello" });
    expect(k.events(crashing, again).at(-1)).toMatchObject({ type: "final" });
  } finally {
    await k.close();
  }
});

it("reaps a runtime that has produced no output when its agent process crashes", async () => {
  const agentId = randomUUID();
  const pidFile = join(root, "hang-" + agentId);
  const k = kernel({
    enabled: new Set([agentId]),
    env: { AGENTOS_PID_FILE: pidFile },
  });
  try {
    const turnId = randomUUID();
    const pending = k.send({ agentId, turnId, prompt: "hang" });
    const runtimePid = await vi.waitFor(async () =>
      Number(await readFile(pidFile, "utf8")),
    );
    process.kill(k.supervisor.get(agentId)!.status.pid!, "SIGKILL");
    await pending;
    expect(k.events(agentId, turnId).at(-1)).toEqual({
      agentId,
      turnId,
      type: "interrupted",
    });
    await vi.waitFor(() => expect(alive(runtimePid)).toBe(false), {
      timeout: 5000,
    });
  } finally {
    await k.close();
  }
});

it("reports the saved reply when an agent process dies after saving it", async () => {
  const agentId = randomUUID();
  const k = kernel({ enabled: new Set([agentId]) });
  try {
    const saved: unknown[] = [];
    k.write.mockImplementation(
      async (request: { type: string; turn: unknown }) => {
        if (request.type !== "runtime.chat.save") return true;
        saved.push(request.turn);
        // The turn is committed, then the host dies before relaying "final".
        process.kill(k.supervisor.get(agentId)!.status.pid!, "SIGKILL");
        await new Promise((resolve) => setTimeout(resolve, 200));
        return true;
      },
    );
    vi.mocked(k.storage.chatTurn).mockImplementation(
      async (_agentId, turnId) =>
        (saved as Awaited<ReturnType<typeof k.storage.chatTurn>>[]).find(
          (turn) => turn?.turnId === turnId,
        ) ?? null,
    );
    const turnId = randomUUID();
    await k.send({ agentId, turnId, prompt: "hello" });
    expect(k.events(agentId, turnId).at(-1)).toEqual({
      agentId,
      turnId,
      type: "final",
      text: "Hello world",
    });
    expect(k.write).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: "runtime.chat.record" }),
    );
  } finally {
    await k.close();
  }
});

it("holds nothing when the agent process cannot be stopped", async () => {
  const agentId = randomUUID();
  const k = kernel({ enabled: new Set([agentId]) });
  try {
    await k.control.sync();
    vi.spyOn(k.supervisor, "remove").mockRejectedValueOnce(
      new Error("Agent group could not be stopped"),
    );
    await expect(k.control.hold(agentId)).rejects.toThrow(
      "could not be stopped",
    );
    const turnId = randomUUID();
    await k.send({ agentId, turnId, prompt: "hello" });
    expect(k.events(agentId, turnId).at(-1)).toMatchObject({ type: "final" });
  } finally {
    await k.close();
  }
});

it("stops what a finished turn's runtime left running before the turn completes", async () => {
  const agentId = randomUUID();
  const helperFile = join(root, "helper-" + agentId);
  const k = kernel({
    enabled: new Set([agentId]),
    env: { AGENTOS_HELPER_PID_FILE: helperFile },
  });
  try {
    // With its stdio ignored, and holding the runtime's output pipes open.
    for (const prompt of ["daemon", "daemon-stdio"]) {
      const turnId = randomUUID();
      await k.send({ agentId, turnId, prompt });
      expect(k.events(agentId, turnId).at(-1)).toMatchObject({
        type: "final",
      });
      const helper = Number(await readFile(helperFile, "utf8"));
      expect(helper).toBeGreaterThan(1);
      // Already stopped when the turn settled, while the host keeps running.
      expect(alive(helper)).toBe(false);
    }
    const host = k.supervisor.get(agentId)!;
    expect(host.status.state).toBe("running");
    expect(alive(host.status.pid!)).toBe(true);
  } finally {
    await k.close();
  }
});

it("serves the memory tool bridge from the agent process through kernel memory", async () => {
  const agentId = randomUUID();
  const memory = {
    recall: vi.fn(async (_who: unknown, query: string) => ({
      query,
      prompt: "",
      tokens: 0,
      candidates: [],
      injected: [],
      latency: 1,
    })),
    call: vi.fn(async (op: { kind: string }) =>
      op.kind === "tool"
        ? { hits: [{ id: "mem-0000abcd", title: "canary", updated: "" }] }
        : null,
    ),
  } as unknown as Pick<MemoryService, "recall" | "call">;
  const k = kernel({ enabled: new Set([agentId]), memory });
  try {
    const turnId = randomUUID();
    await k.send({ agentId, turnId, prompt: "tools-contract" });
    // The fixture CLI called now and memory_search through the stdio helper
    // and the agent process's bridge.
    expect(k.events(agentId, turnId).at(-1)).toMatchObject({ type: "final" });
    expect(memory.recall).toHaveBeenCalledWith(
      expect.objectContaining({ agentId, turnId }),
      "tools-contract",
      "",
    );
    expect(memory.call).toHaveBeenCalledWith({
      kind: "tool",
      who: expect.objectContaining({ agentId, turnId, origin: "user" }),
      name: "memory_search",
      args: { query: "canary" },
    });
  } finally {
    await k.close();
  }
});

it("keeps the kernel's event loop free while an agent streams a long reply", async () => {
  const agentId = randomUUID();
  const k = kernel({ enabled: new Set([agentId]), runtime: "claude" });
  try {
    await k.control.sync();
    await vi.waitFor(() =>
      expect(k.supervisor.get(agentId)?.status.state).toBe("running"),
    );
    let last = performance.now();
    let worst = 0;
    const timer = setInterval(() => {
      const now = performance.now();
      worst = Math.max(worst, now - last);
      last = now;
    }, 5);
    const turnId = randomUUID();
    try {
      await k.send({ agentId, turnId, prompt: "flood" });
    } finally {
      clearInterval(timer);
    }
    const events = k.events(agentId, turnId);
    const deltas = events.filter((value) => value.type === "delta");
    expect(
      deltas.map((value) => value.type === "delta" && value.text).join(""),
    ).toBe("x".repeat(20000));
    expect(events.at(-1)).toMatchObject({ type: "final" });
    // 20,000 stream frames are parsed in the agent process and reach the
    // kernel as a few coalesced deltas.
    expect(deltas.length).toBeLessThan(100);
    expect(worst).toBeLessThan(250);
  } finally {
    await k.close();
  }
});

it("binds kernel services to the calling agent", async () => {
  const agentId = randomUUID();
  const other = randomUUID();
  const accountId = randomUUID();
  const memory = {
    recall: vi.fn(),
    call: vi.fn().mockResolvedValue(undefined),
  };
  const write = vi.fn().mockResolvedValue(true);
  const chatLaunch = vi.fn().mockResolvedValue({
    bin: "/bin/cli",
    env: { TOKEN: "t", UNSET: undefined },
  });
  const serve = agentServices({
    storage: {
      registry: {
        get: vi.fn(async () => ({
          agent: { enabled: true },
          revision: {
            definition: {
              kind: "main",
              config: {
                runtime: "codex",
                accountId,
                memoryGrants: [{ scope: "team", write: false }],
              },
            },
          },
        })),
      },
      runtimes: { write, list: vi.fn().mockResolvedValue({ accounts: [] }) },
      latestUsage: vi.fn().mockResolvedValue([]),
      chatSession: vi.fn(),
      chatPage: vi.fn(),
      chatTurn: vi.fn(),
      chatSearch: vi.fn(),
      chats: {
        info: vi.fn(async (owner: string, chatId: string) =>
          owner === agentId && chatId === projectChat
            ? { chat: { id: chatId }, project: { id: projectId } }
            : null,
        ),
      },
    } as unknown as Parameters<typeof agentServices>[0]["storage"],
    runtimes: { chatLaunch },
    memory: memory as unknown as Pick<MemoryService, "recall" | "call">,
    // Only the chat of the running turn.
    turnChat: () => projectChat,
  });
  const projectChat = randomUUID();
  const projectId = randomUUID();
  const who = {
    agentId,
    turnId: randomUUID(),
    session: randomUUID(),
    origin: "user" as const,
    runtime: "codex",
    model: "m",
    grants: [],
  };
  await expect(
    serve(agentId, {
      type: "memory.tool",
      chatId: projectChat,
      who: { ...who, agentId: other },
      name: "memory_search",
      args: {},
    }),
  ).rejects.toThrow("Wrong agent");
  await expect(
    serve(agentId, {
      type: "memory.tool",
      chatId: projectChat,
      // Grants come from the active definition, not from the host's claim.
      who: { ...who, grants: [{ scope: "secret", write: true }] },
      name: "memory_search",
      args: {},
    }),
  ).resolves.toBeNull();
  expect(memory.call).toHaveBeenLastCalledWith(
    expect.objectContaining({
      who: expect.objectContaining({
        // Every main agent also writes the common scope.
        grants: [
          { scope: "team", write: false },
          { scope: "everyone", write: true },
        ],
        // The project comes from the chat, never from the host.
        project: projectId,
      }),
    }),
  );
  // Any other chat (another project's, or another agent's) is refused.
  await expect(
    serve(agentId, {
      type: "memory.tool",
      chatId: randomUUID(),
      who,
      name: "memory_search",
      args: {},
    }),
  ).rejects.toThrow("Not the running turn's chat");
  await expect(
    serve(agentId, {
      type: "runtime.launch",
      runtime: "codex",
      accountId: randomUUID(),
      model: "m",
      effort: null,
    }),
  ).rejects.toThrow("Account not bound");
  await expect(
    serve(agentId, {
      type: "runtime.launch",
      runtime: "codex",
      accountId,
      model: "m",
      effort: null,
    }),
  ).resolves.toEqual({ bin: "/bin/cli", env: { TOKEN: "t" } });
  const turn = {
    turnId: randomUUID(),
    prompt: "p",
    text: "",
    sentAt: 1,
    repliedAt: 2,
    activities: [],
  };
  // The largest recall the store can produce is accepted.
  expect(
    hostRequest.safeParse({
      type: "memory.log",
      who,
      value: {
        query: "q",
        candidates: Array.from({ length: 1360 }, () => ({
          id: "mem-0000abcd",
          score: 1,
        })),
        injected: [{ id: "mem-0000abcd", rev: 1 }],
        tokens: 1,
        latency: 1,
        prompt: "",
      },
    }).success,
  ).toBe(true);
  // Recall logs from a host must be recall results.
  expect(
    hostRequest.safeParse({
      type: "memory.log",
      who,
      value: { query: "q", injected: "everything" },
    }).success,
  ).toBe(false);
  // Turns are written to the running turn's chat only.
  await expect(
    serve(agentId, { type: "chat.record", chatId: randomUUID(), turn }),
  ).rejects.toThrow("Not the running turn's chat");
  await serve(agentId, { type: "chat.record", chatId: projectChat, turn });
  expect(write).toHaveBeenCalledWith({
    type: "runtime.chat.record",
    agentId,
    chatId: projectChat,
    turn,
  });
});

it("keeps a chat from being discarded while its message is on its way", async () => {
  let answer!: (info: null) => void;
  const info = vi.fn(
    () =>
      new Promise<null>((done) => {
        answer = done;
      }),
  );
  const control = installChatIpc(
    () => undefined,
    { ids: [], hooks: {} } as unknown as Parameters<typeof installChatIpc>[1],
    { chats: { info } } as unknown as Parameters<typeof installChatIpc>[2],
    () => true,
  );
  const agentId = randomUUID();
  const chatId = randomUUID();
  const sent = handlers.get(channels.chatSend)!({} as IpcMainInvokeEvent, {
    agentId,
    chatId,
    turnId: randomUUID(),
    prompt: "Hello",
  });
  // Reserved before the chat lookup returns.
  expect(control.chatBusy(agentId, chatId)).toBe(true);
  expect(control.chatBusy(agentId, randomUUID())).toBe(false);
  answer(null);
  await expect(sent).rejects.toThrow();
  expect(control.chatBusy(agentId, chatId)).toBe(false);

  // Discard refuses a busy chat without touching storage, and notes a
  // rename before writing it.
  const discard = vi.fn().mockResolvedValue(true);
  const rename = vi.fn().mockResolvedValue(true);
  const renamed = vi.fn(() => expect(rename).not.toHaveBeenCalled());
  let busy = true;
  installWorkIpc(
    () => undefined,
    {
      registry: {
        get: async () => ({ revision: { definition: { kind: "main" } } }),
      },
      chats: { discard, rename },
    } as unknown as Parameters<typeof installWorkIpc>[1],
    () => true,
    undefined,
    { chatBusy: () => busy, renamed },
  );
  const work = (request: unknown) =>
    handlers.get(channels.work)!({} as IpcMainInvokeEvent, request);
  await expect(work({ kind: "chatDiscard", agentId, chatId })).resolves.toEqual(
    { ok: true, value: false },
  );
  expect(discard).not.toHaveBeenCalled();
  busy = false;
  await expect(work({ kind: "chatDiscard", agentId, chatId })).resolves.toEqual(
    { ok: true, value: true },
  );
  await work({ kind: "chatRename", agentId, chatId, title: "Mine" });
  expect(renamed).toHaveBeenCalledWith(chatId);
  expect(rename).toHaveBeenCalledWith(agentId, chatId, "Mine");
});

it.each(["claude", "codex"] as const)(
  "%s makes a chat title in the agent's host, through its launcher",
  async (runtime) => {
    const titleSettings = { runtime, model: "test-model", effort: "high" };
    const agentId = randomUUID();
    const k = kernel({ enabled: new Set([agentId]) });
    try {
      await k.send({ agentId, turnId: randomUUID(), prompt: "hello" });
      const host = k.supervisor.get(agentId)!;
      // The fixture CLI asserts the launcher's command, env and no tools.
      await expect(
        host.request(
          {
            type: "title",
            ...titleSettings,
            message: "Plan the spring garden layout",
            accountId: randomUUID(),
            bin: cli,
            env: { PATH: process.env.PATH ?? "" },
          },
          20_000,
        ),
      ).resolves.toEqual({ type: "title", title: "Plan the spring" });
      // A CLI that cannot run gives no title, and the host keeps running.
      await expect(
        host.request(
          {
            type: "title",
            ...titleSettings,
            message: "Plan it",
            accountId: randomUUID(),
            bin: join(root, "missing-cli"),
            env: {},
          },
          20_000,
        ),
      ).resolves.toEqual({ type: "title", title: null });
      expect(host.status.state).toBe("running");
    } finally {
      await k.close();
    }
  },
);

it("keeps a Codex title's helpers through a chat turn's sweep, and sweeps what a title leaves", async () => {
  const agentId = randomUUID();
  const k = kernel({ runtime: "codex", enabled: new Set([agentId]) });
  const pidFile = join(root, `title-helper-${agentId}`);
  const releaseFile = join(root, `title-release-${agentId}`);
  const title = (mode: string) =>
    k.supervisor.get(agentId)!.request(
      {
        type: "title",
        runtime: "codex",
        model: "test-model",
        effort: "high",
        message: "Plan the spring garden layout",
        accountId: randomUUID(),
        bin: cli,
        env: {
          PATH: process.env.PATH ?? "",
          AGENTOS_TITLE_HELPER: mode,
          AGENTOS_HELPER_PID_FILE: pidFile,
          AGENTOS_HELPER_RELEASE: releaseFile,
        },
      },
      20_000,
    );
  try {
    await k.send({ agentId, turnId: randomUUID(), prompt: "hello" });
    // A turn ends (and sweeps the group) while the title CLI waits on its
    // helper: the helper survives and the title still arrives.
    const waiting = title("wait");
    await vi.waitFor(() => readFile(pidFile, "utf8"), { timeout: 5000 });
    const helper = Number(await readFile(pidFile, "utf8"));
    await k.send({ agentId, turnId: randomUUID(), prompt: "hello" });
    expect(alive(helper)).toBe(true);
    await writeFile(releaseFile, "");
    await expect(waiting).resolves.toEqual({
      type: "title",
      title: "Plan the spring",
    });
    // A helper the title CLI leaves behind is gone once the title replies.
    await rm(pidFile, { force: true });
    await expect(title("leave")).resolves.toEqual({
      type: "title",
      title: "Plan the spring",
    });
    const left = Number(await readFile(pidFile, "utf8"));
    expect(alive(left)).toBe(false);
  } finally {
    await k.close();
  }
});

it.each(["claude", "codex"] as const)(
  "%s: compacts a chat on request and by itself after a reply that fills the context",
  async (runtime) => {
    const agentId = randomUUID();
    const chatId = chatFor(agentId);
    const home = await mkdtemp(join(tmpdir(), "agentos-codex-home-"));
    const k = kernel({
      runtime,
      enabled: new Set([agentId]),
      env: { CODEX_HOME: home },
    });
    const native = "39d97b84-2c22-4df5-b6d1-1b4e655fbf51";
    const compactions = () =>
      k.frame.send.mock.calls
        .map(([, payload]) => payload as ChatEvent)
        .filter(
          (value) =>
            value.agentId === agentId &&
            ["compacting", "compacted", "error"].includes(value.type),
        );
    try {
      // Before any reply there is nothing to compact.
      await k.compact(agentId, chatId);
      expect(compactions()).toEqual([
        expect.objectContaining({ type: "compacting" }),
        expect.objectContaining({
          type: "error",
          message: "There is nothing to compact in this chat yet.",
        }),
      ]);
      await expect(k.compact(agentId)).rejects.toThrow("Unauthorized");
      await expect(k.compact(agentId, randomUUID())).rejects.toThrow(
        "cannot accept another turn",
      );
      k.frame.send.mockClear();

      // A reply far from the limit leaves the chat as it is.
      vi.mocked(k.storage.chatSession).mockResolvedValue(native);
      const quiet = randomUUID();
      await k.send({ agentId, turnId: quiet, prompt: "hello" });
      expect(k.events(agentId, quiet)).toContainEqual({
        agentId,
        turnId: quiet,
        type: "context",
        tokens: 10_500,
        window: 200_000,
      });
      expect(k.write).toHaveBeenLastCalledWith(
        expect.objectContaining({
          type: "runtime.chat.save",
          context: { tokens: 10_500, window: 200_000 },
        }),
      );

      // Manual: the same chat keeps its turns; its native session ends.
      await k.compact(agentId, chatId);
      const [started, done] = compactions();
      expect(started).toMatchObject({ type: "compacting", chatId });
      expect(started).not.toHaveProperty("auto");
      expect(done).toEqual({
        agentId,
        chatId,
        turnId: started!.turnId,
        type: "compacted",
        at: expect.any(Number),
      });
      expect(k.write).toHaveBeenLastCalledWith({
        type: "runtime.chat.compact",
        agentId,
        chatId,
        sessionId: native,
        continuation: "Continuation note: the user said hello.",
        at: (done as { at: number }).at,
        memoryOff: false,
      });
      k.frame.send.mockClear();

      // Automatic: a reply that fills the context is followed by a
      // compaction, and the agent takes no message until it ends.
      const full = randomUUID();
      await k.send({ agentId, turnId: full, prompt: "fill" });
      expect(k.events(agentId, full).at(-1)).toMatchObject({ type: "final" });
      await vi.waitFor(() =>
        expect(compactions().map(({ type }) => type)).toEqual([
          "compacting",
          "compacted",
        ]),
      );
      expect(compactions()[0]).toMatchObject({ auto: true });
      expect(k.write).toHaveBeenLastCalledWith(
        expect.objectContaining({ type: "runtime.chat.compact" }),
      );
    } finally {
      await k.close();
      await rm(home, { recursive: true, force: true });
    }
  },
);

it("swaps nothing when the agent process dies during a compaction", async () => {
  const agentId = randomUUID();
  const chatId = chatFor(agentId);
  const k = kernel({ enabled: new Set([agentId]) });
  try {
    // The host dies while it looks up the session to compact.
    vi.mocked(k.storage.chatSession).mockImplementation(async () => {
      process.kill(k.supervisor.get(agentId)!.status.pid!, "SIGKILL");
      await new Promise((resolve) => setTimeout(resolve, 200));
      return "39d97b84-2c22-4df5-b6d1-1b4e655fbf51";
    });
    await k.compact(agentId, chatId);
    const events = k.frame.send.mock.calls
      .map(([, payload]) => payload as ChatEvent)
      .filter((value) => value.agentId === agentId);
    expect(events.at(-1)).toMatchObject({ type: "error" });
    // Only the kernel swaps, after the host's note: none came.
    expect(k.write).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: "runtime.chat.compact" }),
    );
  } finally {
    await k.close();
  }
});
