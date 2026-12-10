import { ipcMain } from "electron";
import { mkdir, realpath, stat } from "node:fs/promises";
import { join } from "node:path";
import {
  runtimeAdapter,
  unavailableRuntimeLaunch,
} from "../core/runtime-adapter";
import type { seatbeltLauncher } from "../core/seatbelt";
import type { Runtimes } from "../runtimes/module";
import {
  chatRequest,
  type ChatEvent,
  type SavedChatTurn,
  type TurnEvent,
} from "../shared/chat";
import { channels } from "../shared/shell";
import type { loadStorage } from "../storage/module";
import { bridge } from "../memory/bridge";
import {
  isFollowUp,
  privateSpans,
  safeText,
  type Identity,
} from "../memory/protocol";
import type { MemoryService } from "../memory/service";
import type { Recall } from "../memory/store";
import { findExecutable } from "./runtime-checks";
import type { shellAuthorization } from "./agent-ipc";

export function installChatIpc(
  authorize: ReturnType<typeof shellAuthorization>,
  storage: Pick<
    ReturnType<typeof loadStorage>,
    "registry" | "runtimes" | "chatSession" | "chatHistory"
  >,
  runtimes: Pick<Runtimes, "chatLaunch">,
  ready: () => boolean,
  workspaceRoot: string,
  // The Seatbelt launcher, or undefined while Seatbelt is unavailable. Then
  // the turn fails closed through unavailableRuntimeLaunch, which the chat
  // panel shows as "sandbox-unavailable" (not enabled yet).
  sandbox: () => ReturnType<typeof seatbeltLauncher> | undefined = () =>
    undefined,
  memory?: { service: MemoryService; script: string },
) {
  const active = new Map<
    string,
    { turnId: string; abort: AbortController; work: Promise<void> }
  >();
  // Agents being deleted: they accept no new turns.
  const held = new Set<string>();
  ipcMain.handle(channels.chatHistory, (event, ...args: unknown[]) => {
    authorize(event, args, 1);
    return storage.chatHistory(chatRequest.shape.agentId.parse(args[0]));
  });
  ipcMain.handle(channels.chatSend, async (event, ...args: unknown[]) => {
    authorize(event, args, 1);
    const { agentId, turnId, prompt, retryId, noMemory } = chatRequest.parse(
      args[0],
    );
    const frame = event.senderFrame;
    const frameUrl = frame?.url;
    const emit = (value: TurnEvent) => {
      if (
        frame &&
        !event.sender.isDestroyed() &&
        frame === event.sender.mainFrame &&
        frame.url === frameUrl
      ) {
        const payload: ChatEvent = { agentId, turnId, ...value };
        frame.send(channels.chatEvent, payload);
      }
    };
    if (!ready() || active.has(agentId) || held.has(agentId)) {
      throw new Error("The agent cannot accept another turn right now.");
    }
    const abort = new AbortController();
    const sentAt = Date.now();
    const activities = new Map<
      string,
      Extract<TurnEvent, { type: "activity" }>
    >();
    let started = false;
    let text = "";
    let terminal:
      Extract<TurnEvent, { type: "error" | "interrupted" }> | undefined;
    const transcript = (reply: string): SavedChatTurn => ({
      turnId,
      prompt,
      ...(noMemory && { noMemory: true as const }),
      text: reply,
      sentAt,
      repliedAt: Date.now(),
      activities: [...activities.values()].map(({ id, kind, phase }) => ({
        id,
        kind,
        phase,
      })),
    });
    const work = (async () => {
      let stage = "setup";
      let broker: Awaited<ReturnType<typeof bridge>> | undefined;
      try {
        const entry = await storage.registry.get(agentId);
        abort.signal.throwIfAborted();
        const revision = entry?.revision;
        const config = revision?.definition.config;
        if (
          !entry?.agent.enabled ||
          revision?.definition.kind !== "main" ||
          !config
        )
          throw new Error("Agent is not configured.");
        const accountId = config.accountId;
        const target = accountId
          ? await runtimes.chatLaunch({
              runtime: config.runtime,
              accountId,
              model: config.model,
              effort: config.effort,
            })
          : undefined;
        abort.signal.throwIfAborted();
        if (!target || !accountId) {
          emit({
            type: "error",
            code: "runtime-disconnected",
            message: "Connect a runtime account to start chatting.",
          });
          return;
        }
        const revisionId = revision.id;
        const selected = config.folders[0]?.path;
        const workspace = selected ?? join(workspaceRoot, agentId);
        if (!selected) await mkdir(workspace, { recursive: true, mode: 0o700 });
        const cwd = await realpath(workspace);
        if ((selected && cwd !== selected) || !(await stat(cwd)).isDirectory())
          throw new Error("Agent workspace changed.");
        const binding = JSON.stringify([
          revisionId,
          config.runtime,
          config.accountId,
          cwd,
          ...(noMemory ? ["memory-off"] : []),
        ]);
        const sessionId = await storage.chatSession(agentId, binding);
        stage = "sandbox launcher";
        const prepare = sandbox();
        const node =
          prepare && memory && !noMemory
            ? await findExecutable("node")
            : undefined;
        const memoryBridge =
          node && memory
            ? {
                command: await realpath(node),
                script: await realpath(memory.script),
              }
            : undefined;
        const prepared = prepare
          ? await prepare({
              ...target,
              agentId,
              accountId,
              cwd,
              folders: config.folders,
              fullAccess: config.fullAccess,
              bridgeFiles: memoryBridge
                ? [memoryBridge.command, memoryBridge.script]
                : undefined,
            })
          : { launch: unavailableRuntimeLaunch, env: {} };
        if (!ready()) throw new Error("Chat execution is no longer ready.");
        const who: Identity = {
          agentId,
          turnId,
          session: sessionId ?? turnId,
          origin: "user",
          runtime: config.runtime,
          model: config.model,
          grants: config.memoryGrants ?? [],
        };
        let recalled: Recall | undefined;
        if (prepare && memory && !noMemory) {
          stage = "memory";
          const history = async () =>
            (await storage.chatHistory(agentId)).filter(
              (turn) => !turn.noMemory,
            );
          const clean = safeText(prompt);
          const preceding = isFollowUp(clean)
            ? (await history()).at(-1)
            : undefined;
          const prior = preceding
            ? safeText(
                preceding.text,
                privateSpans(preceding.prompt).map((span) => span.value),
              )
            : "";
          recalled = await memory.service
            .recall(who, clean, prior)
            .catch(() => undefined);
          if (memoryBridge)
            broker = await bridge(
              memory.service,
              who,
              history,
              privateSpans(prompt).map((span) => span.value),
            );
          // M2 hook: enqueue explicit-save detection from the trusted user turn here.
        }
        stage = "runtime";
        const result = await runtimeAdapter(
          config.runtime,
          prepared.launch,
        ).run(
          {
            ...target,
            env: { ...prepared.env, ...broker?.env },
            memoryBridge: broker ? memoryBridge : undefined,
            model: config.model,
            effort: config.effort,
            context: { agentId, revisionId, cwd },
            prompt:
              (!sessionId && config.persona ? config.persona + "\n\n" : "") +
              (recalled?.prompt ?? "") +
              prompt,
            sessionId: sessionId ?? undefined,
            signal: abort.signal,
          },
          (value) => {
            if (value.type === "start") {
              started = true;
              if (memory && recalled)
                void memory.service
                  .call({ kind: "log", who, value: recalled })
                  .catch(() => undefined);
            }
            if (value.type === "delta") text += value.text;
            if (value.type === "activity") activities.set(value.id, value);
            if (value.type === "error" || value.type === "interrupted")
              terminal = value;
            else if (value.type !== "final") emit(value);
          },
        );
        broker?.close();
        if (result) {
          if (memory && recalled && !sessionId)
            void memory.service
              .call({
                kind: "log",
                who: { ...who, session: result.sessionId },
                value: recalled,
              })
              .catch(() => undefined);
          await storage.runtimes.write({
            type: "runtime.chat.save",
            agentId,
            binding,
            sessionId: result.sessionId,
            turn: transcript(result.text),
            ...(retryId && { retryId }),
          });
          emit({ type: "final", text: result.text });
        } else if (terminal) {
          if (terminal.type === "interrupted" && !started) {
            emit({ type: "interrupted", beforeStart: true });
            return;
          }
          if (terminal.type === "interrupted" || !terminal.code) {
            await storage.runtimes.write({
              type: "runtime.chat.record",
              agentId,
              ...(retryId && { retryId }),
              turn: {
                ...transcript(text),
                state:
                  terminal.type === "interrupted" ? "interrupted" : "failed",
                ...(terminal.type === "error" && { error: terminal.message }),
              },
            });
          }
          emit(terminal);
        }
      } catch (error) {
        // Main-process diagnostics only: the error message, never the turn
        // environment, prompt or runtime output. The renderer keeps the
        // generic message below.
        if (!abort.signal.aborted)
          console.error(
            `Agent turn failed during ${stage}:`,
            error instanceof Error ? error.message : "Unknown error",
          );
        emit(
          abort.signal.aborted
            ? { type: "interrupted", ...(!started && { beforeStart: true }) }
            : {
                type: "error",
                ...(!started && { code: "turn-unavailable" }),
                message:
                  "The agent turn could not complete. Check the workspace, runtime and storage.",
              },
        );
      } finally {
        broker?.close();
        active.delete(agentId);
      }
    })();
    active.set(agentId, { turnId, abort, work });
    await work;
  });
  ipcMain.handle(channels.chatInterrupt, (event, ...args: unknown[]) => {
    authorize(event, args, 2);
    const { agentId, turnId } = chatRequest
      .pick({ agentId: true, turnId: true })
      .parse({ agentId: args[0], turnId: args[1] });
    const turn = active.get(agentId);
    if (turn?.turnId === turnId) turn.abort.abort();
  });
  return {
    async stop() {
      for (const turn of active.values()) turn.abort.abort();
      await Promise.all([...active.values()].map(({ work }) => work));
    },
    /** Stops the agent's running turn and refuses new ones until `release`. */
    async hold(agentId: string) {
      held.add(agentId);
      const turn = active.get(agentId);
      turn?.abort.abort();
      await turn?.work;
      return () => held.delete(agentId);
    },
  };
}
