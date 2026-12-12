import { randomUUID } from "node:crypto";
import { ipcMain, type IpcMainInvokeEvent, type WebContents } from "electron";
import type { AgentProcess } from "../core/agent-process";
import type { Supervisor } from "../core/supervisor";
import {
  chatPageSize,
  chatRequest,
  historyCursor,
  needsCompaction,
  type ChatEvent,
  type ContextUsage,
  type ScheduledEvent,
  type ChatRequest,
  type SavedChatTurn,
  type TurnEvent,
} from "../shared/chat";
import type { ScheduledTurn } from "../shared/agent-protocol";
import type { ScheduleMark } from "../shared/schedule";
import { channels, type AgentProcessState } from "../shared/shell";
import type { AgentStatus } from "../shared/status";
import type { loadStorage } from "../storage/module";
import type { shellAuthorization } from "./agent-ipc";

/** Host settings for a main agent: it runs chat turns, not subagent work. */
export const chatAgentSettings = {
  concurrent: 1,
  queued: 0,
  termGraceMs: 3000,
} as const;
/** How long a send waits for a starting or restarting agent host. */
const startWaitMs = 15_000;
const busy = "The agent cannot accept another turn right now.";

type Storage = Pick<
  ReturnType<typeof loadStorage>,
  "registry" | "runtimes" | "chatPage" | "chatTurn" | "chats"
>;

const processState = ({
  id,
  state,
  lastFailure,
  restarting,
}: Readonly<AgentStatus>): AgentProcessState => ({
  agentId: id,
  state,
  lastFailure,
  restarting,
});

/** Enabled main agents: each runs its chat in its own agent host. */
async function chatAgents(registry: Storage["registry"]) {
  const ids = new Set<string>();
  let after: string | undefined;
  while (true) {
    const page = await registry.list(after);
    for (const { id } of page) {
      const entry = await registry.get(id);
      if (entry?.agent.enabled && entry.revision?.definition.kind === "main")
        ids.add(id);
    }
    if (page.length < 100) return ids;
    after = page.at(-1)?.id;
  }
}

/**
 * Routes chat between the renderer and the agent hosts. Turns run in each
 * main agent's own process (see src/agent/serve.ts); the kernel only checks
 * readiness, relays turn events to the window and, if a host dies mid-turn,
 * records the turn as interrupted.
 */
export function installChatIpc(
  authorize: ReturnType<typeof shellAuthorization>,
  supervisor: Pick<Supervisor, "add" | "get" | "remove" | "ids" | "hooks">,
  storage: Storage,
  ready: () => boolean,
  /** Whether the Seatbelt check passed. Otherwise turns fail closed. */
  sandbox: () => boolean = () => false,
  sender?: WebContents,
  hooks: {
    /** The first message of an untitled chat was accepted. */
    firstMessage?(agentId: string, chatId: string, prompt: string): void;
    /** A turn ended: its reply, if any, is saved. */
    settled?(agentId: string): void;
    releaseRuntime?(agentId: string): void;
    /** Whether a turn was a scheduled wake-up (it can't be retried as the
     *  user's own message). */
    isWake?(agentId: string, turnId: string): Promise<boolean>;
    /** Reminders shown in the chat since its last turn, for the next one. */
    notes?(agentId: string, chatId: string): Promise<string[]>;
    /** The scheduler's cards and markers around a page of the chat. */
    marks?(
      agentId: string,
      chatId: string,
      page: { turnIds: string[]; head: boolean },
    ): Promise<ScheduleMark[]>;
  } = {},
) {
  type Active = ChatRequest & {
    sentAt: number;
    text: string;
    activities: Map<string, SavedChatTurn["activities"][number]>;
    started: boolean;
    finished: boolean;
    canceled: boolean;
    /** The runtime's reply is final. */
    replied?: boolean;
    /** The native context after the reply, as the runtime reported it. */
    context?: ContextUsage;
    /** A compaction of the chat, not a message (no prompt). */
    compaction?: true;
    /** A scheduled wake-up's turn: its run. */
    wake?: { runId: string };
    /** The runtime reported an error. */
    failed?: boolean;
    agent?: AgentProcess;
    emit(event: TurnEvent): void;
    work?: Promise<void>;
  };
  const active = new Map<string, Active>();
  // Agents being deleted: they accept no new turns.
  const held = new Set<string>();

  supervisor.hooks.onTurn = (agentId, { turnId, event }) => {
    const turn = active.get(agentId);
    if (turn?.turnId !== turnId || turn.finished) return;
    if (event.type === "start") turn.started = true;
    if (event.type === "delta") turn.text += event.text;
    if (event.type === "activity") {
      const { id, kind, phase } = event;
      turn.activities.set(id, { id, kind, phase });
    }
    if (event.type === "context")
      turn.context = { tokens: event.tokens, window: event.window };
    if (event.type === "final") {
      turn.replied = true;
      turn.text = event.text;
    }
    if (event.type === "error") turn.failed = true;
    if (["final", "compacted", "error", "interrupted"].includes(event.type))
      turn.finished = true;
    turn.emit(event);
  };
  supervisor.hooks.onStatus = (status) => {
    if (sender && !sender.isDestroyed())
      sender.send(channels.agentProcessEvent, processState(status));
  };

  /** The agent's running host, started on demand for an enabled main agent. */
  async function open(agentId: string) {
    let agent = supervisor.get(agentId);
    if (!agent) {
      const entry = await storage.registry.get(agentId);
      if (
        !entry?.agent.enabled ||
        entry.revision?.definition.kind !== "main" ||
        held.has(agentId)
      )
        return undefined;
      agent =
        supervisor.get(agentId) ?? supervisor.add(agentId, chatAgentSettings);
    }
    return (await agent.whenRunning(startWaitMs)) ? agent : undefined;
  }

  function cancel(turn: Active) {
    turn.canceled = true;
    void turn.agent
      ?.request({ type: "turn.cancel", turnId: turn.turnId })
      .catch(() => undefined);
  }

  let syncing: Promise<void> = Promise.resolve();
  /** Starts a host for every enabled main agent and stops the others. */
  function sync() {
    syncing = syncing.then(async () => {
      if (!ready()) return;
      const ids = await chatAgents(storage.registry).catch(() => undefined);
      if (!ids) return;
      for (const id of ids)
        if (!supervisor.get(id) && !held.has(id))
          supervisor.add(id, chatAgentSettings);
      await Promise.all(
        supervisor.ids
          .filter((id) => !ids.has(id) && !active.has(id))
          .map((id) => supervisor.remove(id).catch(() => undefined)),
      );
    });
    return syncing;
  }

  /** A page of a chat, with the scheduler's marks around its turns. */
  async function history(
    agentId: string,
    chatId: string,
    before: number | null,
  ) {
    const page = await storage.chatPage(agentId, chatId, {
      limit: chatPageSize,
      ...(before !== null && { before }),
    });
    // The chat still reads if the scheduler's marks can't be had.
    const schedule = await hooks
      .marks?.(agentId, chatId, {
        turnIds: page.turns.map((turn) => turn.turnId),
        head: page.before === null,
      })
      .catch(() => undefined);
    return schedule ? { ...page, schedule } : page;
  }
  ipcMain.handle(channels.chatHistory, (event, ...args: unknown[]) => {
    authorize(event, args, 3);
    return history(
      chatRequest.shape.agentId.parse(args[0]),
      chatRequest.shape.chatId.parse(args[1]),
      historyCursor.nullable().parse(args[2]),
    );
  });
  // Chats whose message is on its way (before its turn is active): they
  // must not be discarded. Reserved before the first await.
  const sending = new Map<string, number>();
  ipcMain.handle(channels.chatSend, async (event, ...args: unknown[]) => {
    authorize(event, args, 1);
    const request = chatRequest.parse(args[0]);
    const { chatId } = request;
    sending.set(chatId, (sending.get(chatId) ?? 0) + 1);
    try {
      await sendTurn(event, request);
    } finally {
      const left = (sending.get(chatId) ?? 1) - 1;
      if (left) sending.set(chatId, left);
      else sending.delete(chatId);
    }
  });
  /** Sends a turn's events to the window frame that asked for it, while it
   *  still shows the same page. */
  function frameEmitter(
    event: IpcMainInvokeEvent,
    ids: Pick<ChatEvent, "agentId" | "chatId" | "turnId">,
  ) {
    const frame = event.senderFrame;
    const frameUrl = frame?.url;
    return (value: TurnEvent) => {
      if (
        frame &&
        !event.sender.isDestroyed() &&
        frame === event.sender.mainFrame &&
        frame.url === frameUrl
      ) {
        const payload: ChatEvent = { ...ids, ...value };
        frame.send(channels.chatEvent, payload);
      }
    };
  }
  /** Runs a turn on the agent's host. If the host dies or drops it, the
   *  chat keeps what was saved, or else what was streamed. */
  async function launch(
    turn: Active,
    request: ChatRequest,
    agent: AgentProcess,
    extra: { scheduled?: ScheduledTurn; notes?: string[] },
  ) {
    const { agentId, chatId, turnId } = request;
    turn.agent = agent;
    try {
      await agent.request(
        { type: "turn.start", request, sandbox: sandbox(), ...extra },
        null,
      );
    } catch {
      if (turn.finished) return;
      // The host died or dropped the turn. If it saved the turn before
      // dying, report what was saved so the chat matches its history.
      turn.finished = true;
      const saved = await storage.chatTurn(agentId, turnId).catch(() => null);
      if (saved) {
        if (!saved.state) {
          turn.replied = true;
          turn.text = saved.text;
        } else if (saved.state === "failed") turn.failed = true;
        turn.emit(
          !saved.state
            ? { type: "final", text: saved.text }
            : saved.state === "interrupted"
              ? { type: "interrupted" }
              : {
                  type: "error",
                  message:
                    saved.error ?? "The runtime did not complete the turn.",
                },
        );
        return;
      }
      // Otherwise keep what was streamed.
      if (!turn.started) {
        turn.emit({ type: "interrupted", beforeStart: true });
        return;
      }
      await storage.runtimes
        .write({
          type: "runtime.chat.record",
          agentId,
          chatId,
          ...(turn.retryId && { retryId: turn.retryId }),
          turn: {
            turnId,
            prompt: turn.prompt,
            ...(turn.noMemory && { noMemory: true as const }),
            text: turn.text,
            sentAt: turn.sentAt,
            repliedAt: Date.now(),
            activities: [...turn.activities.values()],
            state: "interrupted",
          },
        })
        .catch(() => undefined);
      turn.emit({ type: "interrupted" });
    }
  }

  /** Sends a chat's events to the window, whichever page asked: for turns
   *  nobody sent from the window (scheduled wake-ups). */
  const broadcast =
    (ids: Pick<ChatEvent, "agentId" | "chatId" | "turnId">) =>
    (value: TurnEvent | ScheduledEvent) => {
      if (sender && !sender.isDestroyed())
        sender.send(channels.chatEvent, { ...value, ...ids } as ChatEvent);
    };

  /**
   * Starts a scheduled wake-up as a system turn in one of the agent's chats.
   * It holds the agent like any turn. "busy": the agent is running a turn
   * (the scheduler tries again when it ends); "unavailable": the agent or
   * chat can't take it now. `started` records the run's chat and turn
   * before the turn runs; `ended` gets its outcome once it settles.
   */
  async function startWake(wake: {
    agentId: string;
    chatId: string;
    runId: string;
    prompt: string;
    scheduled: ScheduledTurn;
    mark(turnId: string, at: number): ScheduleMark;
    started(turnId: string): Promise<boolean>;
    ended(result: {
      outcome: "finished" | "quiet" | "failed";
      reason: "stopped" | "runtime" | "interrupted" | null;
    }): void;
  }): Promise<"started" | "busy" | "unavailable"> {
    const { agentId, chatId } = wake;
    if (!ready() || held.has(agentId)) return "unavailable";
    if (active.has(agentId)) return "busy";
    const scope = await storage.chats.info(agentId, chatId);
    if (!scope || scope.project.archivedAt !== null) return "unavailable";
    if (active.has(agentId) || held.has(agentId)) return "busy";
    const turnId = randomUUID();
    const request: ChatRequest = {
      agentId,
      chatId,
      turnId,
      prompt: wake.prompt,
    };
    const turn: Active = {
      ...request,
      sentAt: Date.now(),
      text: "",
      activities: new Map(),
      started: false,
      finished: false,
      canceled: false,
      wake: { runId: wake.runId },
      emit: broadcast({ agentId, chatId, turnId }),
    };
    active.set(agentId, turn);
    // A wake-up that never started frees the agent without telling anyone
    // a turn ended (that would retry it at once).
    const unreserve = () => {
      if (active.get(agentId) === turn) active.delete(agentId);
    };
    const release = () => {
      unreserve();
      hooks.releaseRuntime?.(agentId);
      hooks.settled?.(agentId);
    };
    const agent = await open(agentId).catch(() => undefined);
    if (!agent || turn.canceled) {
      unreserve();
      return "unavailable";
    }
    if (!(await wake.started(turnId).catch(() => false))) {
      unreserve();
      return "unavailable";
    }
    broadcast({ agentId, chatId, turnId })({
      type: "scheduled",
      prompt: wake.prompt,
      mark: wake.mark(turnId, turn.sentAt),
    });
    const work = launch(turn, request, agent, { scheduled: wake.scheduled });
    turn.work = work.then(
      () => undefined,
      () => undefined,
    );
    void turn.work.then(() => {
      release();
      wake.ended(
        turn.canceled
          ? { outcome: "failed", reason: "stopped" }
          : turn.replied
            ? {
                outcome: turn.text.trim() === "NO_REPLY" ? "quiet" : "finished",
                reason: null,
              }
            : {
                outcome: "failed",
                reason: turn.failed ? "runtime" : "interrupted",
              },
      );
    });
    return "started";
  }

  async function sendTurn(event: IpcMainInvokeEvent, request: ChatRequest) {
    const { agentId, chatId, turnId } = request;
    if (!ready() || active.has(agentId) || held.has(agentId))
      throw new Error(busy);
    // Only the agent's own chats, and only while their project is active.
    const scope = await storage.chats.info(agentId, chatId);
    if (!scope || scope.project.archivedAt !== null) throw new Error(busy);
    if (active.has(agentId) || held.has(agentId)) throw new Error(busy);
    // A failed wake-up's prompt is the schedule's, not the user's: retrying
    // it as a user turn would give it the user's authority.
    if (
      request.retryId &&
      (await (hooks.isWake?.(agentId, request.retryId) ?? false))
    )
      throw new Error(busy);
    if (active.has(agentId) || held.has(agentId)) throw new Error(busy);
    if (!scope.chat.title && !request.retryId)
      hooks.firstMessage?.(agentId, chatId, request.prompt);
    const turn: Active = {
      ...request,
      sentAt: Date.now(),
      text: "",
      activities: new Map(),
      started: false,
      finished: false,
      canceled: false,
      emit: frameEmitter(event, { agentId, chatId, turnId }),
    };
    active.set(agentId, turn);
    const work = (async () => {
      const agent = await open(agentId).catch(() => undefined);
      if (turn.canceled) {
        turn.emit({ type: "interrupted", beforeStart: true });
        return;
      }
      if (!agent) throw new Error(busy);
      const notes = await hooks.notes?.(agentId, chatId).catch(() => []);
      // Stopped while the notes loaded: nothing was sent to the host yet.
      if (turn.canceled) {
        turn.emit({ type: "interrupted", beforeStart: true });
        return;
      }
      await launch(turn, request, agent, notes?.length ? { notes } : {});
    })();
    turn.work = work.then(
      () => undefined,
      () => undefined,
    );
    try {
      await work;
    } finally {
      active.delete(agentId);
      hooks.releaseRuntime?.(agentId);
      hooks.settled?.(agentId);
    }
    // A reply that filled the context: compact before the next message.
    if (turn.replied && !turn.canceled && needsCompaction(turn.context))
      void compact(event, agentId, chatId, true).catch(() => undefined);
  }
  const compactFailed =
    "The conversation could not be compacted. Try again later.";
  /**
   * Compacts a chat in place (see runCompaction in the agent host): like a
   * turn, it holds the agent until it ends, and its events reach the chat
   * under its own turn ID, starting with "compacting".
   */
  async function compact(
    event: IpcMainInvokeEvent,
    agentId: string,
    chatId: string,
    auto?: boolean,
  ) {
    if (!ready() || active.has(agentId) || held.has(agentId))
      throw new Error(busy);
    const scope = await storage.chats.info(agentId, chatId);
    if (!scope || scope.project.archivedAt !== null) throw new Error(busy);
    if (active.has(agentId) || held.has(agentId)) throw new Error(busy);
    const turnId = randomUUID();
    const turn: Active = {
      agentId,
      chatId,
      turnId,
      prompt: "",
      compaction: true,
      sentAt: Date.now(),
      text: "",
      activities: new Map(),
      started: false,
      finished: false,
      canceled: false,
      emit: frameEmitter(event, { agentId, chatId, turnId }),
    };
    active.set(agentId, turn);
    turn.emit({ type: "compacting", ...(auto && { auto: true as const }) });
    const work = (async () => {
      const agent = await open(agentId).catch(() => undefined);
      if (turn.canceled) {
        turn.emit({ type: "interrupted" });
        return;
      }
      if (!agent) {
        turn.emit({ type: "error", message: compactFailed });
        return;
      }
      turn.agent = agent;
      let reply: Awaited<ReturnType<typeof agent.request>>;
      try {
        reply = await agent.request(
          {
            type: "compact.start",
            request: { agentId, chatId, turnId },
            sandbox: sandbox(),
          },
          null,
        );
      } catch {
        // The host died or dropped it: nothing was swapped.
        if (!turn.finished) {
          turn.finished = true;
          turn.emit({ type: "error", message: compactFailed });
        }
        return;
      }
      // The host reported why there is no note.
      if (reply.type !== "compaction" || turn.finished) return;
      turn.finished = true;
      if (turn.canceled) {
        turn.emit({ type: "interrupted" });
        return;
      }
      // The swap happens here, so a host that dies can't leave it half
      // known: only while the session is still the chat's.
      const at = Date.now();
      try {
        await storage.runtimes.write({
          type: "runtime.chat.compact",
          agentId,
          chatId,
          sessionId: reply.sessionId,
          continuation: reply.continuation,
          memoryOff: reply.memoryOff,
          at,
        });
      } catch {
        turn.emit({ type: "error", message: compactFailed });
        return;
      }
      turn.emit({ type: "compacted", at });
    })();
    turn.work = work;
    try {
      await work;
    } finally {
      active.delete(agentId);
      hooks.releaseRuntime?.(agentId);
    }
  }
  ipcMain.handle(channels.chatCompact, async (event, ...args: unknown[]) => {
    authorize(event, args, 2);
    const { agentId, chatId } = chatRequest
      .pick({ agentId: true, chatId: true })
      .parse({ agentId: args[0], chatId: args[1] });
    await compact(event, agentId, chatId);
  });
  ipcMain.handle(channels.chatInterrupt, (event, ...args: unknown[]) => {
    authorize(event, args, 2);
    const { agentId, turnId } = chatRequest
      .pick({ agentId: true, turnId: true })
      .parse({ agentId: args[0], turnId: args[1] });
    const turn = active.get(agentId);
    if (turn?.turnId === turnId) cancel(turn);
  });
  ipcMain.handle(channels.agentProcess, (event, ...args: unknown[]) => {
    authorize(event, args, 1);
    const agent = supervisor.get(chatRequest.shape.agentId.parse(args[0]));
    return agent ? processState(agent.status) : null;
  });
  ipcMain.handle(channels.agentRestart, (event, ...args: unknown[]) => {
    authorize(event, args, 1);
    const agentId = chatRequest.shape.agentId.parse(args[0]);
    if (!ready() || held.has(agentId)) return false;
    return supervisor.get(agentId)?.restart() ?? false;
  });
  return {
    sync,
    /** The chat of the agent's running turn, if one runs. */
    turnChat: (agentId: string) => active.get(agentId)?.chatId,
    activeTurnId: (agentId: string) => active.get(agentId)?.turnId,
    /** The agent's running turn: its chat, ID and, for a scheduled
     *  wake-up, its run. */
    turnInfo(agentId: string) {
      const turn = active.get(agentId);
      if (!turn || turn.compaction) return undefined;
      return {
        chatId: turn.chatId,
        turnId: turn.turnId,
        ...(turn.wake && { runId: turn.wake.runId }),
      };
    },
    startWake,
    /** Runs of the wake-ups running now. */
    wakeRuns: () =>
      [...active.values()].flatMap((turn) =>
        turn.wake ? [turn.wake.runId] : [],
      ),
    /** Stops a running turn by its ID (a wake-up's Stop). */
    stopTurn(agentId: string, turnId: string) {
      const turn = active.get(agentId);
      if (turn?.turnId !== turnId) return false;
      cancel(turn);
      return true;
    },
    /** Whether a message is being sent in the chat or its turn runs. */
    chatBusy: (agentId: string, chatId: string) =>
      sending.has(chatId) || active.get(agentId)?.chatId === chatId,
    async stop() {
      for (const turn of active.values()) cancel(turn);
      await Promise.all([...active.values()].map(({ work }) => work));
    },
    /** Stops the agent's running turn and its host, and refuses new turns
     *  until `release`. Rejects, and holds nothing, if the host could not
     *  be stopped. */
    async hold(agentId: string) {
      held.add(agentId);
      const release = () => {
        held.delete(agentId);
        void sync();
      };
      try {
        const turn = active.get(agentId);
        if (turn) {
          cancel(turn);
          await turn.work;
        }
        // Fails if the host's group could not be confirmed stopped; then
        // the agent must not be deleted.
        await supervisor.remove(agentId);
      } catch (error) {
        release();
        throw error;
      }
      return release;
    },
  };
}
