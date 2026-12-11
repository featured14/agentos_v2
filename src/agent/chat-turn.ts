import { mkdir, realpath, stat } from "node:fs/promises";
import { join } from "node:path";
import type { z } from "zod";
import type { registryReplies } from "../agent-registry/protocol";
import {
  runtimeAdapter,
  unavailableRuntimeLaunch,
} from "../core/runtime-adapter";
import type { seatbeltLauncher } from "../core/seatbelt";
import {
  isFollowUp,
  privateSpans,
  safeText,
  type Identity,
} from "../memory/protocol";
import type { MemoryService } from "../memory/service";
import type { Recall } from "../memory/store";
import { memoryTools } from "../memory/tools";
import type {
  ChatRequest,
  HistoryReader,
  SavedChatTurn,
  TurnEvent,
} from "../shared/chat";
import type { RuntimeId, Selection } from "../shared/runtimes";
import { bridge } from "../tools/bridge";
import { ToolCatalogue } from "../tools/catalogue";
import { clockTools } from "../tools/clock";
import type { ChatInfo } from "../shared/tasks";
import { taskTools, type TaskOp } from "../tasks/tools";

/** What a turn needs from the kernel: its own agent's storage, credentials
 *  and memory. In the agent host these are bus calls. */
export interface TurnServices {
  agent(): Promise<z.infer<(typeof registryReplies)["registry.get"]>>;
  /** The turn's chat and its project. */
  chat?(): Promise<NonNullable<ChatInfo>>;
  /** The agent's board in the chat's project (the `tasks` tools). */
  tasks?(op: TaskOp): Promise<unknown>;
  session(binding: string): Promise<string | null>;
  /** The agent's own remembered history, read a piece at a time. */
  history: HistoryReader;
  save(write: {
    binding: string;
    sessionId: string;
    turn: SavedChatTurn;
    retryId?: string;
  }): Promise<unknown>;
  record(write: { turn: SavedChatTurn; retryId?: string }): Promise<unknown>;
  launch(
    choice: Selection & { runtime: RuntimeId; accountId: string },
  ): Promise<{ bin: string; env: NodeJS.ProcessEnv } | null | undefined>;
  memory?: Pick<MemoryService, "recall" | "call">;
}

export type SandboxPrepare = ReturnType<typeof seatbeltLauncher>;

/** Tells a new chat where it is. Nothing else is carried over: no earlier
 *  conversation, brief or preloaded facts. */
export const projectNote = (name: string) =>
  `This chat belongs to your project "${name.replace(/["\n\r]/g, " ")}". Your task tools, chat history and memories cover this project (plus memories saved as global). Tasks you create here belong to it.\n\n`;

/**
 * Runs one chat turn for `agentId`: resolves the agent's definition, session
 * and workspace, injects recall, serves the `agentos` tool bridge, runs the
 * runtime CLI and persists the result. Runs in the agent's own process.
 */
export async function runTurn({
  agentId,
  request: { turnId, prompt, retryId, noMemory },
  services,
  sandbox,
  workspaceRoot,
  toolHelper,
  signal,
  emit,
}: {
  agentId: string;
  request: ChatRequest;
  services: TurnServices;
  // The Seatbelt launcher, or undefined while Seatbelt is unavailable. Then
  // the turn fails closed through unavailableRuntimeLaunch, which the chat
  // panel shows as "sandbox-unavailable" (not enabled yet).
  sandbox: SandboxPrepare | undefined;
  workspaceRoot: string;
  /** The `agentos` MCP stdio helper; without it the turn has no tools. */
  toolHelper?: string;
  signal: AbortSignal;
  emit: (event: TurnEvent) => void;
}): Promise<void> {
  const memory = services.memory;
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
  let stage = "setup";
  let broker: Awaited<ReturnType<typeof bridge>> | undefined;
  try {
    const entry = await services.agent();
    signal.throwIfAborted();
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
      ? await services.launch({
          runtime: config.runtime,
          accountId,
          model: config.model,
          effort: config.effort,
        })
      : undefined;
    signal.throwIfAborted();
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
    const sessionId = await services.session(binding);
    // The chat's project: the agent learns it on the chat's first turn.
    const scope = services.chat ? await services.chat() : undefined;
    stage = "sandbox launcher";
    const toolBridge =
      sandbox && toolHelper
        ? { command: await realpath(toolHelper) }
        : undefined;
    const prepared = sandbox
      ? await sandbox({
          ...target,
          agentId,
          accountId,
          cwd,
          folders: config.folders,
          fullAccess: config.fullAccess,
          bridgeFiles: toolBridge ? [toolBridge.command] : undefined,
        })
      : { launch: unavailableRuntimeLaunch, env: {} };
    signal.throwIfAborted();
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
    if (sandbox && memory && !noMemory) {
      stage = "memory";
      const clean = safeText(prompt);
      const preceding = isFollowUp(clean)
        ? await services.history.last()
        : undefined;
      const prior = preceding
        ? safeText(
            preceding.text,
            privateSpans(preceding.prompt).map((span) => span.value),
          )
        : "";
      recalled = await memory.recall(who, clean, prior).catch(() => undefined);
      // M2 hook: enqueue explicit-save detection from the trusted user turn here.
    }
    let toolPreamble = "";
    if (toolBridge) {
      stage = "tools";
      // Core tools serve every turn; memory only when it is on for this one.
      const catalogue = new ToolCatalogue().register(clockTools());
      if (services.tasks) catalogue.register(taskTools(services.tasks));
      if (memory) catalogue.register(memoryTools(memory, services.history));
      const context = {
        who,
        families: new Set(memory && !noMemory ? ["memory"] : []),
      };
      broker = await bridge(
        catalogue,
        context,
        privateSpans(prompt).map((span) => span.value),
      );
      // Generated for this turn's visible tools, on every turn: resumed
      // sessions keep the persona but the tools may differ per turn.
      toolPreamble = catalogue.preamble(context);
    }
    stage = "runtime";
    const result = await runtimeAdapter(config.runtime, prepared.launch).run(
      {
        ...target,
        env: { ...prepared.env, ...broker?.env },
        toolBridge: broker ? toolBridge : undefined,
        model: config.model,
        effort: config.effort,
        context: { agentId, revisionId, cwd },
        prompt:
          // Standing instructions go with the persona on a session's first
          // turn only; resumed sessions already have them.
          (sessionId
            ? ""
            : (config.persona ? config.persona + "\n\n" : "") +
              "You may use emojis (Unicode or :shortcodes:) sparingly.\n\n" +
              (scope ? projectNote(scope.project.name) : "")) +
          toolPreamble +
          (recalled?.prompt ?? "") +
          prompt,
        sessionId: sessionId ?? undefined,
        signal,
        // In the agent host's own group: if the host dies, the supervisor's
        // group cleanup stops the runtime and its tools with it.
        group: "inherit",
      },
      (value) => {
        if (value.type === "start") {
          started = true;
          if (memory && recalled)
            void memory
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
        void memory
          .call({
            kind: "log",
            who: { ...who, session: result.sessionId },
            value: recalled,
          })
          .catch(() => undefined);
      await services.save({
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
        await services.record({
          ...(retryId && { retryId }),
          turn: {
            ...transcript(text),
            state: terminal.type === "interrupted" ? "interrupted" : "failed",
            ...(terminal.type === "error" && { error: terminal.message }),
          },
        });
      }
      emit(terminal);
    }
  } catch (error) {
    // Diagnostics only: the error message, never the turn environment,
    // prompt or runtime output. The renderer keeps the generic message below.
    if (!signal.aborted)
      console.error(
        `Agent turn failed during ${stage}:`,
        error instanceof Error ? error.message : "Unknown error",
      );
    emit(
      signal.aborted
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
  }
}
