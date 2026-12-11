import { z } from "zod";
import { registryReplies } from "../agent-registry/protocol";
import { hostBus } from "../core/agent-bus";
import { setTimeout as delay } from "node:timers/promises";
import { groupMembers } from "../core/group-members";
import { signalGroup, signalProcess } from "../core/process-group";
import { seatbeltLauncher } from "../core/seatbelt";
import type { Identity } from "../memory/protocol";
import type { MemoryService } from "../memory/service";
import type { Recall } from "../memory/store";
import type { ChatSettings } from "../shared/agent-protocol";
import { historyHits, savedChatTurn, type TurnEvent } from "../shared/chat";
import { continuationNote } from "../shared/chat";
import {
  runCompaction,
  runTurn,
  type SandboxPrepare,
  type TurnServices,
} from "./chat-turn";
import { launchTarget, type HostRequest } from "./protocol";
import { chatInfo } from "../shared/tasks";
import { RunQueue } from "./run-queue";
import { hostTitle } from "./title";

/** Deltas are coalesced for this long, or up to `deltaBytes`, before they
 *  cross to the kernel, so a fast stream costs the kernel few messages. */
const deltaMs = 30;
const deltaBytes = 4096;

export const seatbelt = (chat: ChatSettings): SandboxPrepare =>
  seatbeltLauncher(chat.data, chat.home, chat.app, {
    executableDirs: chat.executableDirs,
    tempDir: chat.tempDir,
  });

/**
 * The agent host: one Node-mode process per main agent, leader of its own
 * process group. It runs the agent's chat turns (runtime CLI, output parsing,
 * recall, the `agentos` tool bridge) and its subagent run queue. Storage,
 * credentials and the memory engine stay with the kernel and are reached
 * through `HostRequest`s on the private IPC bus.
 */
/**
 * Stops every other member of this host's process group: what a finished
 * turn's or title's runtime left behind, including helpers it detached from
 * its own process tree. Between turns and titles the host must be alone in
 * its group.
 */
async function sweepGroup(graceMs: number) {
  // Live direct children and their process trees are skipped: the listing
  // helper itself, and a chat-title CLI still running beside a turn (with
  // the helpers it waits on). A finished turn's or title's runtime has been
  // reaped by now, so what it detached is no longer in a live child's tree.
  const others = async () => {
    const members = await groupMembers(process.pid);
    const kept = new Set([process.pid]);
    for (let grown = true; grown;) {
      grown = false;
      for (const { pid, parent } of members)
        if (!kept.has(pid) && kept.has(parent)) {
          kept.add(pid);
          grown = true;
        }
    }
    return members.filter(({ pid }) => !kept.has(pid)).map(({ pid }) => pid);
  };
  for (const [signal, waitMs] of [
    ["SIGTERM", graceMs],
    ["SIGKILL", 1500],
  ] as const) {
    let live = await others();
    if (!live.length) return;
    for (const pid of live) {
      try {
        signalProcess(pid, signal);
      } catch {
        // Verified below.
      }
    }
    const deadline = performance.now() + waitMs;
    while (performance.now() < deadline) {
      await delay(50);
      live = await others();
      if (!live.length) return;
    }
  }
  throw new Error("Runtime processes outlived the turn");
}

/**
 * Orders a host's group sweeps: one at a time, each with a fresh scan, and a
 * turn or title starts only once the last one is done. A title that ends
 * while a turn runs makes that turn's cleanup sweep again, so a scan taken
 * before the title's CLI exited never hides what it left behind.
 */
export function groupCleanup(sweepOnce: () => Promise<void>) {
  let sweeping: Promise<void> = Promise.resolve();
  // A turn's whole cleanup cycle, including any repeat sweep.
  let cycle: Promise<void> = Promise.resolve();
  let turnRunning = false;
  let resweep = false;
  const sweep = () => (sweeping = sweeping.then(sweepOnce));
  return {
    /** Resolves once no sweep or turn cleanup is running or queued. */
    async ready() {
      for (;;) {
        const [current, pending] = [sweeping, cycle];
        await Promise.all([current, pending]);
        if (current === sweeping && pending === cycle) return;
      }
    },
    turnStarted() {
      turnRunning = true;
    },
    turnEnded() {
      cycle = (async () => {
        do {
          resweep = false;
          await sweep();
        } while (resweep);
        turnRunning = false;
      })();
      return cycle;
    },
    async titleEnded() {
      if (turnRunning) resweep = true;
      else await sweep();
    },
  };
}

export function serveAgent(sandboxFor: (chat: ChatSettings) => SandboxPrepare) {
  let queue: RunQueue | undefined;
  let chat: { settings: ChatSettings; sandbox: SandboxPrepare } | undefined;
  let turn: { turnId: string; abort: AbortController } | undefined;
  // At most one title job at a time; a second request gets no title.
  let titling = false;
  let graceMs = 3000;
  const cleanup = groupCleanup(() =>
    sweepGroup(graceMs).catch(() => {
      // Cleanup cannot be confirmed: end the whole group, so the
      // supervisor reaps it and restarts this host.
      signalGroup(process.pid, "SIGKILL");
    }),
  );
  const bus = hostBus((frame) => {
    if (process.connected) process.send?.(frame, () => {});
  });
  const call = async <T>(
    request: HostRequest,
    schema: z.ZodType<T>,
    timeoutMs?: number | null,
  ) => schema.parse(await bus.call(request, timeoutMs));
  const written = z.literal(true);
  // The identity as a host may claim it (never an operator).
  const claim = (who: Identity) => ({
    agentId: who.agentId,
    turnId: who.turnId,
    session: who.session,
    origin: who.origin,
    runtime: who.runtime,
    model: who.model,
    grants: who.grants.map(({ scope, write }) => ({ scope, write })),
    ...(who.delegated !== undefined && { delegated: who.delegated }),
  });
  // Bound to the turn's chat: the kernel limits memory to its project.
  const memoryFor = (
    chatId: string,
  ): Pick<MemoryService, "recall" | "call"> => ({
    recall: (who, query, prior) =>
      bus.call(
        { type: "memory.recall", chatId, who: claim(who), query, prior },
        2000,
      ) as Promise<Recall>,
    call<T>(op: Parameters<MemoryService["call"]>[0]) {
      if (op.kind === "tool")
        return bus.call(
          {
            type: "memory.tool",
            chatId,
            who: claim(op.who),
            name: op.name,
            args: op.args,
          },
          40_000,
        ) as Promise<T>;
      if (op.kind === "log")
        return bus.call({
          type: "memory.log",
          who: claim(op.who),
          value: op.value,
        }) as Promise<T>;
      return Promise.reject(new Error("Memory operation unavailable"));
    },
  });
  // Bound to the turn's chat: the kernel derives the project from it.
  const servicesFor = (chatId: string): TurnServices => ({
    agent: () => call({ type: "agent.get" }, registryReplies["registry.get"]),
    chat: () => call({ type: "chat.info", chatId }, chatInfo.unwrap()),
    session: (binding) =>
      call({ type: "chat.session", chatId, binding }, z.uuid().nullable()),
    history: {
      last: () => call({ type: "chat.last", chatId }, savedChatTurn.nullable()),
      turn: (turnId) =>
        call({ type: "chat.turn", chatId, turnId }, savedChatTurn.nullable()),
      search: (query) =>
        call({ type: "chat.search", chatId, ...query }, historyHits, 20_000),
    },
    save: (write) =>
      call({ type: "chat.save", chatId, ...write }, written, null),
    record: (write) =>
      call({ type: "chat.record", chatId, ...write }, written, null),
    continuation: (memoryOff) =>
      call(
        { type: "chat.continuation", chatId, memoryOff },
        continuationNote.nullable(),
      ),
    launch: (choice) =>
      call({ type: "runtime.launch", ...choice }, launchTarget, 30_000),
    tasks: (op) => bus.call({ type: "task.op", chatId, op }, 20_000),
    schedule: (op) => bus.call({ type: "schedule.op", chatId, op }, 25_000),
    memory: memoryFor(chatId),
  });

  function relay(turnId: string) {
    let text = "";
    let timer: NodeJS.Timeout | undefined;
    const send = (event: TurnEvent) =>
      bus.emit({ type: "turn", turnId, event });
    const flush = () => {
      clearTimeout(timer);
      timer = undefined;
      if (!text) return;
      const delta = text;
      text = "";
      send({ type: "delta", text: delta });
    };
    return {
      flush,
      emit(event: TurnEvent) {
        if (event.type !== "delta") {
          flush();
          send(event);
          return;
        }
        text += event.text;
        if (text.length >= deltaBytes) flush();
        else timer ??= setTimeout(flush, deltaMs);
      },
    };
  }

  bus.onRequest = async (request) => {
    switch (request.type) {
      case "start":
        if (queue) throw new Error("Already started");
        queue = new RunQueue(request.settings, (event) => bus.emit(event));
        graceMs = request.settings.termGraceMs;
        if (request.chat)
          chat = {
            settings: request.chat,
            sandbox: sandboxFor(request.chat),
          };
        return { type: "ready" };
      case "turn.start":
      case "compact.start": {
        if (!chat || turn) throw new Error("Not ready");
        const { settings } = chat;
        if (request.request.agentId !== settings.agentId)
          throw new Error("Wrong agent");
        const current = {
          turnId: request.request.turnId,
          abort: new AbortController(),
        };
        turn = current;
        cleanup.turnStarted();
        const events = relay(current.turnId);
        const services = servicesFor(request.request.chatId);
        const run = {
          agentId: settings.agentId,
          sandbox: request.sandbox ? chat.sandbox : undefined,
          workspaceRoot: settings.workspaceRoot,
          signal: current.abort.signal,
          emit: events.emit,
        };
        let note: Awaited<ReturnType<typeof runCompaction>>;
        try {
          await cleanup.ready();
          if (request.type === "compact.start")
            note = await runCompaction({ ...run, services });
          else
            await runTurn({
              ...run,
              request: request.request,
              ...(request.scheduled && { scheduled: request.scheduled }),
              ...(request.notes && { notes: request.notes }),
              services: settings.memory
                ? services
                : { ...services, memory: undefined },
              toolHelper: settings.toolHelper,
            });
        } finally {
          events.flush();
          await cleanup.turnEnded();
          turn = undefined;
        }
        return note ? { type: "compaction", ...note } : { type: "turn.done" };
      }
      case "title": {
        if (!chat || titling) return { type: "title", title: null };
        titling = true;
        try {
          await cleanup.ready();
          const title = await hostTitle({
            agentId: chat.settings.agentId,
            workspaceRoot: chat.settings.workspaceRoot,
            sandbox: chat.sandbox,
            target: request,
            message: request.message,
            signal: AbortSignal.timeout(35_000),
          }).catch(() => undefined);
          // What the title CLI left behind goes now, or in the running
          // turn's cleanup before that turn settles.
          await cleanup.titleEnded();
          return { type: "title", title: title ?? null };
        } finally {
          titling = false;
        }
      }
      case "turn.cancel": {
        const found = turn?.turnId === request.turnId;
        if (found) turn?.abort.abort();
        return { type: "stopped", found };
      }
    }
    if (!queue) throw new Error("Not ready");
    // A chat host keeps its group for its turns (see sweepGroup).
    if (chat && request.type === "run") throw new Error("Not a run host");
    if (request.type === "echo") return { type: "echo", text: request.text };
    if (request.type === "stopSubagent")
      return { type: "stopped", found: queue.stop(request.runId) };
    return { type: "accepted", count: queue.submit(request.count, request) };
  };
  process.on("message", (message) => {
    void bus.receive(message);
  });
  process.on("disconnect", () => {
    // The host is the group leader. This also cleans up cooperative children
    // when IPC disappears before the supervisor can send its normal signals.
    signalGroup(process.pid, "SIGKILL");
  });
}
