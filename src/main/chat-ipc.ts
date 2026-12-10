import { ipcMain } from "electron";
import { mkdir, realpath, stat } from "node:fs/promises";
import { join } from "node:path";
import { runtimeAdapter } from "../core/runtime-adapter";
import type { seatbeltLauncher } from "../core/seatbelt";
import type { Runtimes } from "../runtimes/module";
import { chatRequest, type ChatEvent, type TurnEvent } from "../shared/chat";
import { channels } from "../shared/shell";
import type { loadStorage } from "../storage/module";
import type { shellAuthorization } from "./agent-ipc";

export function installChatIpc(
  authorize: ReturnType<typeof shellAuthorization>,
  storage: Pick<
    ReturnType<typeof loadStorage>,
    "registry" | "runtimes" | "chatSession"
  >,
  runtimes: Pick<Runtimes, "chatLaunch">,
  ready: () => boolean,
  workspaceRoot: string,
  prepare: ReturnType<typeof seatbeltLauncher>,
) {
  const active = new Map<
    string,
    { turnId: string; abort: AbortController; work: Promise<void> }
  >();
  ipcMain.handle(channels.chatSend, async (event, ...args: unknown[]) => {
    authorize(event, args, 1);
    const { agentId, turnId, prompt } = chatRequest.parse(args[0]);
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
    const work = (async () => {
      let stage = "setup";
      try {
        const entry = await storage.registry.get(agentId);
        const revision = entry?.revision;
        const config = revision?.definition.config;
        if (
          !entry?.agent.enabled ||
          revision?.definition.kind !== "main" ||
          !config?.accountId
        )
          throw new Error("Agent is not configured.");
        const revisionId = revision.id;
        const selected = config.folders[0]?.path;
        const workspace = selected ?? join(workspaceRoot, agentId);
        if (!selected) await mkdir(workspace, { recursive: true, mode: 0o700 });
        const cwd = await realpath(workspace);
        if ((selected && cwd !== selected) || !(await stat(cwd)).isDirectory())
          throw new Error("Agent workspace changed.");
        const choice = {
          runtime: config.runtime,
          accountId: config.accountId,
          model: config.model,
          effort: config.effort,
        };
        const target = await runtimes.chatLaunch(choice);
        if (!target) throw new Error("Runtime unavailable.");
        const binding = JSON.stringify([
          revisionId,
          config.runtime,
          config.accountId,
          cwd,
        ]);
        const sessionId = await storage.chatSession(agentId, binding);
        stage = "sandbox launcher";
        const sandbox = await prepare({
          ...target,
          agentId,
          accountId: config.accountId,
          cwd,
          folders: config.folders,
          fullAccess: config.fullAccess,
        });
        if (!ready()) throw new Error("Chat execution is no longer ready.");
        stage = "runtime";
        const result = await runtimeAdapter(config.runtime, sandbox.launch).run(
          {
            ...target,
            env: sandbox.env,
            model: choice.model,
            effort: choice.effort,
            context: { agentId, revisionId, cwd },
            prompt:
              !sessionId && config.persona
                ? config.persona + "\n\n" + prompt
                : prompt,
            sessionId: sessionId ?? undefined,
            signal: abort.signal,
          },
          (value) => {
            if (value.type !== "final") emit(value);
          },
        );
        if (result) {
          await storage.runtimes.write({
            type: "runtime.chat.save",
            agentId,
            binding,
            sessionId: result.sessionId,
          });
          emit({ type: "final", text: result.text });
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
            ? { type: "interrupted" }
            : {
                type: "error",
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
