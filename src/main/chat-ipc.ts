import { ipcMain } from "electron";
import { mkdir, realpath, stat } from "node:fs/promises";
import { join } from "node:path";
import {
  runtimeAdapter,
  unavailableRuntimeLaunch,
  type RuntimeLaunch,
} from "../core/runtime-adapter";
import type { Runtimes } from "../runtimes/module";
import {
  chatRequest,
  type ChatEvent,
  type SavedChatTurn,
  type TurnEvent,
} from "../shared/chat";
import { channels } from "../shared/shell";
import type { loadStorage } from "../storage/module";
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
  launch: RuntimeLaunch = unavailableRuntimeLaunch,
) {
  const active = new Map<
    string,
    { turnId: string; abort: AbortController; work: Promise<void> }
  >();
  ipcMain.handle(channels.chatHistory, (event, ...args: unknown[]) => {
    authorize(event, args, 1);
    return storage.chatHistory(chatRequest.shape.agentId.parse(args[0]));
  });
  ipcMain.handle(channels.chatSend, async (event, ...args: unknown[]) => {
    authorize(event, args, 1);
    const { agentId, turnId, prompt, retryId } = chatRequest.parse(args[0]);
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
    if (!ready() || active.has(agentId)) {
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
        const target = config.accountId
          ? await runtimes.chatLaunch({
              runtime: config.runtime,
              accountId: config.accountId,
              model: config.model,
              effort: config.effort,
            })
          : undefined;
        abort.signal.throwIfAborted();
        if (!target) {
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
        ]);
        const sessionId = await storage.chatSession(agentId, binding);
        if (!ready()) throw new Error("Chat execution is no longer ready.");
        const result = await runtimeAdapter(config.runtime, launch).run(
          {
            ...target,
            model: config.model,
            effort: config.effort,
            context: { agentId, revisionId, cwd },
            prompt:
              !sessionId && config.persona
                ? config.persona + "\n\n" + prompt
                : prompt,
            sessionId: sessionId ?? undefined,
            signal: abort.signal,
          },
          (value) => {
            if (value.type === "start") started = true;
            if (value.type === "delta") text += value.text;
            if (value.type === "activity") activities.set(value.id, value);
            if (value.type === "error" || value.type === "interrupted")
              terminal = value;
            else if (value.type !== "final") emit(value);
          },
        );
        if (result) {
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
      } catch {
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
  return async () => {
    for (const turn of active.values()) turn.abort.abort();
    await Promise.all([...active.values()].map(({ work }) => work));
  };
}
