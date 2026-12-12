import { disableCodexUpdates } from "../runtimes/managed/manifest";
import type {
  ClaudeUsageAttempt,
  TurnUsage,
  Quota,
  TurnTelemetry,
} from "../shared/usage";
import { claudeReadings } from "../usage/readings";
import { dirname } from "node:path";
import type { TurnEvent } from "../shared/chat";
import { z } from "zod";
import type { RuntimeId, Selection } from "../shared/runtimes";
import { codexContext } from "../runtimes/codex-context";
import { jsonLines } from "../runtimes/models";
import {
  RuntimeProcessLimit,
  session,
  type ProcessOptions,
} from "../runtimes/process";

type Command = { bin: string; args: string[] };
export type RuntimeLaunch = (
  command: Command,
  context: { agentId: string; revisionId: string; cwd: string },
) => Command;

type Turn = Selection & {
  bin: string;
  prompt: string;
  sessionId?: string;
  /** The `agentos` MCP stdio helper, launched by the CLI. */
  toolBridge?: { command: string };
  context: Parameters<RuntimeLaunch>[1];
  env: ProcessOptions["env"];
  signal: AbortSignal;
  /** Process group placement of the runtime (see ProcessOptions). */
  group?: ProcessOptions["group"];
  /** A summary only (compaction): Claude runs without tools, and no
   *  context use is reported. The caller also makes every granted folder
   *  read-only, which covers every runtime's own tools. */
  summaryOnly?: true;
};

export interface RuntimeAdapter {
  run(
    turn: Turn,
    emit: (event: TurnEvent) => void,
    observe?: (telemetry: TurnTelemetry) => void,
  ): Promise<
    | {
        sessionId: string;
        text: string;
      }
    | undefined
  >;
}

// Used while Seatbelt is unavailable: a missing executor must never start an
// unsandboxed model turn. The adapter reports it as "sandbox-unavailable".
export const unavailableRuntimeLaunch: RuntimeLaunch = () => {
  throw new Error(
    "Chat execution is unavailable until the Seatbelt launcher is installed.",
  );
};

const record = z.record(z.string(), z.unknown());
const sessionId = z.uuid();
const count = z.number().int().nonnegative();
const usage = z.object({
  input_tokens: count,
  output_tokens: count,
  cached_input_tokens: count.optional(),
  cache_read_input_tokens: count.optional(),
  cache_creation_input_tokens: count.optional(),
});
/** One Claude API call's usage (message_start, message_delta). */
const callUsage = z.object({
  input_tokens: count.optional(),
  output_tokens: count.optional(),
  cache_read_input_tokens: count.nullish(),
  cache_creation_input_tokens: count.nullish(),
});
const modelUsage = z.record(
  z.string(),
  z.object({ contextWindow: z.number().int().positive().optional() }),
);
/** Claude's window when its result reports none. */
const claudeWindow = 200_000;

/** Project layers can be discovered independently of Codex's user config. */
export function codexUntrustedProjects(cwd: string) {
  const projects: string[] = [];
  for (let dir = cwd; ; dir = dirname(dir)) {
    projects.push(`${JSON.stringify(dir)} = { trust_level = "untrusted" }`);
    if (dir === dirname(dir)) break;
  }
  return `projects={ ${projects.join(", ")} }`;
}

export function runtimeAdapter(
  runtime: RuntimeId,
  launch: RuntimeLaunch,
  { idleTimeout = 10 * 60_000, overallTimeout = 2 * 60 * 60_000 } = {},
): RuntimeAdapter {
  return {
    async run(turn, emit, observe) {
      let nativeId: string | undefined;
      let text = "";
      let partial = "";
      let final: string | undefined;
      let failed = false;
      const activity = new Map<number, { id: string; kind: string }>();
      // Claude: the newest main-thread API call's context (its input and
      // output). A turn's summed usage would overstate it.
      let lastCall: { input: number; output: number } | undefined;
      let context: { tokens: number; window: number } | undefined;
      let totals: TurnUsage | undefined;
      let claudeAttempt: ClaudeUsageAttempt | undefined;
      const readings = new Map<Quota["window"], Quota>();
      const reportUsage = (value: unknown, rawCost?: unknown) => {
        const parsed = usage.safeParse(value);
        if (!parsed.success) return;
        const u = parsed.data;
        const inputTokens =
          u.input_tokens +
          (u.cache_read_input_tokens ?? 0) +
          (u.cache_creation_input_tokens ?? 0);
        const cost =
          typeof rawCost === "number" &&
          Number.isFinite(rawCost) &&
          rawCost >= 0
            ? rawCost
            : null;
        totals = { input: inputTokens, output: u.output_tokens, cost };
        emit({
          type: "usage",
          inputTokens,
          outputTokens: u.output_tokens,
          cachedInputTokens:
            u.cached_input_tokens ?? u.cache_read_input_tokens ?? 0,
        });
      };
      const rememberId = (value: unknown) => {
        const parsed = sessionId.safeParse(value);
        if (
          !parsed.success ||
          (turn.sessionId && parsed.data !== turn.sessionId)
        ) {
          failed = true;
        } else nativeId = parsed.data;
      };
      const claude = runtime === "claude";
      const mcp = turn.toolBridge;
      const args = claude
        ? [
            "--print",
            "--output-format",
            "stream-json",
            "--verbose",
            "--include-partial-messages",
            "--setting-sources",
            "",
            "--strict-mcp-config",
            ...(mcp
              ? [
                  "--mcp-config",
                  JSON.stringify({
                    mcpServers: {
                      agentos: {
                        type: "stdio",
                        command: mcp.command,
                        args: [],
                      },
                    },
                  }),
                ]
              : []),
            "--tools",
            turn.summaryOnly ? "" : "default",
            "--permission-mode",
            "bypassPermissions",
            "--permission-prompts",
            "none",
            "--settings",
            '{"sandbox":{"enabled":false},"autoMemoryEnabled":false}',
            "--model",
            turn.model,
            ...(turn.effort ? ["--effort", turn.effort] : []),
            ...(turn.sessionId
              ? ["--resume", sessionId.parse(turn.sessionId)]
              : []),
          ]
        : [
            "exec",
            ...(turn.sessionId ? ["resume"] : []),
            "--json",
            "--skip-git-repo-check",
            "--ignore-user-config",
            "--ignore-rules",
            "-c",
            codexUntrustedProjects(turn.context.cwd),
            "-c",
            'cli_auth_credentials_store="file"',
            ...disableCodexUpdates,
            "-c",
            'sandbox_mode="danger-full-access"',
            "-c",
            'approval_policy="never"',
            "-c",
            "features.memories=false",
            ...(mcp
              ? [
                  "-c",
                  // Codex can only stop deferring per server, not per tool:
                  // keep agentos tools out of its tool search so hot tools are
                  // declared up front (the agentos set is small).
                  "mcp_servers.agentos={command=" +
                    JSON.stringify(mcp.command) +
                    ',args=[],env_vars=["AGENTOS_TOOLS_URL","AGENTOS_TOOLS_TOKEN"],omit_tools_from=["deferred"]}',
                ]
              : []),
            "--model",
            turn.model,
            ...(turn.effort
              ? ["-c", "model_reasoning_effort=" + JSON.stringify(turn.effort)]
              : []),
            ...(turn.sessionId ? [sessionId.parse(turn.sessionId)] : []),
            "-",
          ];
      const delta = (value: unknown) => {
        if (typeof value === "string" && value)
          emit({ type: "delta", text: value });
      };
      try {
        turn.signal.throwIfAborted();
        let command: Command;
        try {
          command = launch({ bin: turn.bin, args }, turn.context);
        } catch {
          emit({
            type: "error",
            ...(launch === unavailableRuntimeLaunch
              ? {
                  code: "sandbox-unavailable",
                  message: "The sandbox launcher is not available.",
                }
              : {
                  code: "turn-unavailable",
                  message: "The runtime executor is unavailable.",
                }),
          });
          return;
        }
        emit({ type: "start" });
        await session(
          command.bin,
          command.args,
          {
            cwd: turn.context.cwd,
            env: turn.env,
            signal: turn.signal,
            timeout: overallTimeout,
            stream: { idleTimeout },
            group: turn.group,
          },
          ({ end, stdout, close, finish, fail }) => {
            const read = jsonLines((event) => {
              if (failed) return;
              if (claude) {
                if (event.type === "rate_limit_event") {
                  const at = Date.now();
                  const observations = claudeReadings(
                    event.rate_limit_info,
                    at,
                  );
                  claudeAttempt = { at, hasReading: observations.length > 0 };
                  for (const observation of observations)
                    readings.set(observation.window, observation);
                }
                if (event.type === "system" && event.subtype === "init")
                  rememberId(event.session_id);
                if (event.type === "stream_event") {
                  const frame = record.parse(event.event);
                  if (frame.type === "message_start") partial = "";
                  if (event.parent_tool_use_id == null) {
                    if (frame.type === "message_start") {
                      const call = callUsage.safeParse(
                        record.safeParse(frame.message).data?.usage,
                      ).data;
                      lastCall = call && {
                        input:
                          (call.input_tokens ?? 0) +
                          (call.cache_read_input_tokens ?? 0) +
                          (call.cache_creation_input_tokens ?? 0),
                        output: call.output_tokens ?? 0,
                      };
                    }
                    const output = callUsage.safeParse(frame.usage).data
                      ?.output_tokens;
                    if (
                      frame.type === "message_delta" &&
                      lastCall &&
                      output !== undefined
                    )
                      lastCall.output = output;
                  }
                  if (frame.type === "content_block_delta") {
                    const content = record.parse(frame.delta);
                    if (
                      content.type === "text_delta" &&
                      typeof content.text === "string"
                    ) {
                      partial += content.text;
                      delta(content.text);
                    }
                  }
                  if (
                    frame.type === "content_block_start" &&
                    typeof frame.index === "number"
                  ) {
                    const block = record.parse(frame.content_block);
                    if (
                      block.type === "tool_use" &&
                      typeof block.name === "string" &&
                      typeof block.id === "string"
                    ) {
                      activity.set(frame.index, {
                        id: block.id,
                        kind: block.name,
                      });
                      emit({
                        type: "activity",
                        id: block.id,
                        kind: block.name,
                        phase: "started",
                      });
                    }
                  }
                  if (
                    frame.type === "content_block_stop" &&
                    typeof frame.index === "number"
                  ) {
                    const tool = activity.get(frame.index);
                    if (tool) {
                      activity.delete(frame.index);
                      emit({
                        type: "activity",
                        ...tool,
                        phase: "completed",
                      });
                    }
                  }
                }
                if (event.type === "result") {
                  reportUsage(event.usage, event.total_cost_usd);
                  if (
                    event.subtype !== "success" ||
                    event.is_error !== false ||
                    typeof event.result !== "string"
                  ) {
                    failed = true;
                  } else {
                    final = event.result;
                    if (!partial) delta(final);
                    if (lastCall) {
                      const windows = Object.values(
                        modelUsage.safeParse(event.modelUsage).data ?? {},
                      ).flatMap(({ contextWindow }) =>
                        contextWindow ? [contextWindow] : [],
                      );
                      context = {
                        tokens: lastCall.input + lastCall.output,
                        window: windows.length
                          ? Math.max(...windows)
                          : claudeWindow,
                      };
                    }
                  }
                }
              } else {
                if (event.type === "thread.started")
                  rememberId(event.thread_id);
                if (event.type === "turn.failed") failed = true;
                if (event.type === "turn.completed") {
                  final = text;
                  reportUsage(event.usage);
                }
                if (
                  event.type === "item.started" ||
                  event.type === "item.updated" ||
                  event.type === "item.completed"
                ) {
                  const item = record.parse(event.item);
                  if (
                    item.type === "agent_message" &&
                    typeof item.text === "string"
                  ) {
                    if (item.id !== currentItem) {
                      currentItem = item.id;
                      text = "";
                    }
                    if (item.text.startsWith(text))
                      delta(item.text.slice(text.length));
                    text = item.text;
                  } else if (
                    typeof item.type === "string" &&
                    typeof item.id === "string" &&
                    item.type !== "reasoning"
                  ) {
                    emit({
                      type: "activity",
                      id: item.id,
                      // MCP calls are named as Claude names them, so a
                      // tool shows the same in every runtime's trace.
                      kind:
                        item.type === "mcp_tool_call" &&
                        typeof item.server === "string" &&
                        typeof item.tool === "string"
                          ? `mcp__${item.server}__${item.tool}`
                          : item.type,
                      phase:
                        event.type === "item.started"
                          ? "started"
                          : event.type === "item.updated"
                            ? "updated"
                            : "completed",
                    });
                  }
                }
              }
            });
            let currentItem: unknown;
            stdout(read);
            close((code) => {
              read("\n");
              if (code === 0 && !failed && nativeId && final !== undefined)
                finish(true);
              else fail();
            });
            end(turn.prompt);
          },
        );
        turn.signal.throwIfAborted();
        if (nativeId && final !== undefined) {
          // Codex reports its context only in its own session log.
          if (!claude && turn.env?.CODEX_HOME && !turn.summaryOnly) {
            context = await codexContext(turn.env.CODEX_HOME, nativeId);
            turn.signal.throwIfAborted();
          }
          if (context && !turn.summaryOnly)
            emit({ type: "context", ...context });
          emit({ type: "final", text: final });
          return { sessionId: nativeId, text: final };
        }
      } catch (error) {
        emit(
          turn.signal.aborted
            ? { type: "interrupted" }
            : {
                type: "error",
                message:
                  error instanceof RuntimeProcessLimit
                    ? error.message
                    : "The runtime did not complete the turn.",
              },
        );
      } finally {
        if (totals || claudeAttempt)
          observe?.({
            totals,
            readings: [...readings.values()],
            ...(claudeAttempt && { claudeAttempt }),
          });
      }
    },
  };
}
