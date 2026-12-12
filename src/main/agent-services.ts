import type { HostRequest } from "../agent/protocol";
import type { MemoryService } from "../memory/service";
import type { Runtimes } from "../runtimes/module";
import type { loadStorage } from "../storage/module";
import { memoryGrants } from "../shared/memory";
import type { RuntimeId } from "../shared/runtimes";
import type { ClaudeUsageAttempt } from "../shared/usage";
import { agentView, type TaskOp } from "../tasks/tools";
import type { Scheduler } from "../scheduler/module";

/**
 * The kernel services an agent host may call: its own agent's definition,
 * chat session and history, chat writes, runtime launch target (with the
 * account credential) and memory engine. Storage and the memory engine stay
 * single-owner in the kernel; every request is bound to the host's agent.
 */
export function agentServices({
  storage,
  runtimes,
  memory,
  tasksChanged,
  turnChat,
  schedule,
  turnInfo,
  activeTurnId,
  pinRuntime,
  beforeCodexTurn,
  recordClaudeAttempt,
}: {
  storage: Pick<
    ReturnType<typeof loadStorage>,
    | "registry"
    | "runtimes"
    | "chatSession"
    | "chatContinuation"
    | "chatPage"
    | "chatTurn"
    | "chatSearch"
    | "chats"
    | "tasks"
    | "latestUsage"
  >;
  runtimes: Pick<Runtimes, "chatLaunch">;
  memory?: Pick<MemoryService, "recall" | "call">;
  /** Called after an agent changed its board, so open views refresh. */
  tasksChanged?: (agentId: string) => void;
  /** The chat of the agent's running turn. When given, a host may only use
   *  that chat, so a faulty host cannot reach another project's chats. */
  turnChat?: (agentId: string) => string | undefined;
  /** The scheduler, for the agent's schedule tools. */
  schedule?: Pick<Scheduler, "tool">;
  activeTurnId?: (agentId: string) => string | undefined;
  pinRuntime?: (agentId: string, id: RuntimeId, turnId: string) => string;
  beforeCodexTurn?: (agentId: string, accountId: string) => Promise<void>;
  recordClaudeAttempt?: (
    accountId: string,
    attempt: ClaudeUsageAttempt,
  ) => void;
  /** The agent's running turn, as the kernel knows it: whether it is a
   *  scheduled wake-up decides what its tools may schedule. */
  turnInfo?: (
    agentId: string,
  ) => { chatId: string; turnId: string; runId?: string } | undefined;
}) {
  const launched = new Map<
    string,
    { turnId: string; account: string; runtime: RuntimeId }
  >();
  return async (agentId: string, request: HostRequest): Promise<unknown> => {
    /** The agent's board, limited to one project; the agent is the actor. */
    async function boardOp(chatId: string, projectId: string, op: TaskOp) {
      const now = Date.now();
      const failed = (value: object): value is { error: string } =>
        "error" in value;
      const numbered = async (number: number) => {
        const found = await storage.tasks({
          type: "task.get",
          agentId,
          number,
          projectId,
        });
        if (!found) return { error: `No task #${number} in this project.` };
        return found;
      };
      switch (op.op) {
        case "list": {
          const tasks = await storage.tasks({
            type: "task.find",
            agentId,
            projectId,
            query: op.query ?? "",
            ...(op.statuses && { statuses: op.statuses }),
            includeArchived: op.includeArchived,
            limit: op.limit,
          });
          return { tasks: tasks.map((task) => agentView(task)) };
        }
        case "get": {
          const found = await numbered(op.number);
          return failed(found) ? found : { task: agentView(found, true) };
        }
        case "create": {
          const created = await storage.tasks({
            type: "task.create",
            agentId,
            taskId: crypto.randomUUID(),
            actor: "agent",
            reporter: op.reporter,
            status: op.status,
            originChatId: chatId,
            draft: {
              projectId,
              title: op.title,
              description: op.description,
              priority: op.priority,
              links: op.links,
            },
            now,
          });
          return failed(created) ? created : { task: agentView(created, true) };
        }
        case "update":
        case "comment": {
          const found = await numbered(op.number);
          if (failed(found)) return found;
          const changed = await storage.tasks(
            op.op === "update"
              ? {
                  type: "task.update",
                  agentId,
                  taskId: found.id,
                  projectId,
                  actor: "agent",
                  patch: op.patch,
                  now,
                }
              : {
                  type: "task.comment",
                  agentId,
                  taskId: found.id,
                  projectId,
                  actor: "agent",
                  body: op.body,
                  now,
                },
          );
          return failed(changed) ? changed : { task: agentView(changed, true) };
        }
      }
    }

    // The active definition of an enabled main agent, else undefined.
    const definition = async () => {
      const entry = await storage.registry.get(agentId);
      const revision = entry?.agent.enabled ? entry.revision : undefined;
      return revision?.definition.kind === "main"
        ? revision.definition.config
        : undefined;
    };
    // The agent's own identity, with the memory grants of its active
    // definition rather than whatever the host claims.
    const own = async <T extends { agentId: string }>(who: T) => {
      if (who.agentId !== agentId) throw new Error("Wrong agent");
      const config = await definition();
      return {
        ...who,
        // A scheduled wake-up is a system turn, whatever the host claims.
        ...(turnInfo?.(agentId)?.runId && { origin: "system" as const }),
        grants: config ? memoryGrants(config.memoryGrants) : [],
      };
    };
    // The turn's chat, which must be this agent's, and its project: the only
    // scope the agent's history and board tools see.
    const scope = async (chatId: string) => {
      if (turnChat && turnChat(agentId) !== chatId)
        throw new Error("Not the running turn's chat");
      const found = await storage.chats.info(agentId, chatId);
      if (!found) throw new Error("Chat not found");
      return found;
    };
    const engine = () => {
      if (!memory) throw new Error("Memory unavailable");
      return memory;
    };
    switch (request.type) {
      case "agent.get":
        return storage.registry.get(agentId);
      case "chat.info":
        return scope(request.chatId);
      case "chat.session":
        await scope(request.chatId);
        return storage.chatSession(agentId, request.chatId, request.binding);
      // The agent's own history tools see only turns with memory on, of the
      // chat (follow-ups) or of the chat's project (history tools).
      case "chat.last":
        await scope(request.chatId);
        return (
          (
            await storage.chatPage(agentId, request.chatId, {
              limit: 1,
              remembered: true,
            })
          ).turns[0] ?? null
        );
      case "chat.turn": {
        const { project } = await scope(request.chatId);
        return storage.chatTurn(agentId, request.turnId, {
          remembered: true,
          projectId: project.id,
        });
      }
      case "chat.search": {
        const { query, since, until, limit } = request;
        const { project } = await scope(request.chatId);
        return storage.chatSearch(
          agentId,
          {
            query,
            limit,
            ...(since && { since }),
            ...(until && { until }),
          },
          project.id,
        );
      }
      case "task.op": {
        const { project } = await scope(request.chatId);
        const result = await boardOp(request.chatId, project.id, request.op);
        if (request.op.op !== "list" && request.op.op !== "get")
          tasksChanged?.(agentId);
        return result;
      }
      case "schedule.op": {
        const { project } = await scope(request.chatId);
        // The turn is the kernel's running turn in that chat, never a
        // claim of the host: a scheduled turn can't act as the user.
        const turn = turnInfo?.(agentId);
        if (!turn || turn.chatId !== request.chatId)
          throw new Error("Not the running turn's chat");
        if (project.archivedAt !== null)
          return { error: "This chat's project is archived." };
        if (!schedule) return { error: "The scheduler is not available." };
        try {
          return await schedule.tool(
            {
              agentId,
              projectId: project.id,
              chatId: request.chatId,
              turnId: turn.turnId,
              origin: turn.runId ? "wake" : "user",
              ...(turn.runId && { runId: turn.runId }),
            },
            request.op,
          );
        } catch {
          return {
            error:
              "The scheduler is restarting or didn't answer. Check with schedule_list before trying again.",
          };
        }
      }
      // A turn is saved in its own chat, even if the project was archived
      // while it ran.
      case "chat.record":
      case "chat.save": {
        await scope(request.chatId);
        const running = turnInfo?.(agentId);
        const source = launched.get(agentId);
        const account =
          request.telemetry &&
          source?.turnId === request.turn.turnId &&
          running?.turnId === request.turn.turnId &&
          running.chatId === request.chatId
            ? source.account
            : undefined;
        const turn = {
          agentId,
          chatId: request.chatId,
          turn: request.turn,
          ...(request.retryId && { retryId: request.retryId }),
          ...(request.telemetry &&
            account && { telemetry: { ...request.telemetry, account } }),
        };
        if (
          account &&
          source?.runtime === "claude" &&
          request.telemetry?.claudeAttempt
        )
          recordClaudeAttempt?.(account, request.telemetry.claudeAttempt);
        if (source?.turnId === request.turn.turnId) launched.delete(agentId);
        return request.type === "chat.record"
          ? storage.runtimes.write({ type: "runtime.chat.record", ...turn })
          : storage.runtimes.write({
              type: "runtime.chat.save",
              ...turn,
              binding: request.binding,
              sessionId: request.sessionId,
              ...(request.context && { context: request.context }),
            });
      }
      case "chat.continuation":
        await scope(request.chatId);
        return (
          await storage.chatContinuation(
            agentId,
            request.chatId,
            request.memoryOff,
          )
        ).continuation;
      case "runtime.launch": {
        // Only the account bound to the agent's active definition.
        const config = await definition();
        if (
          config?.runtime !== request.runtime ||
          config.accountId !== request.accountId
        )
          throw new Error("Account not bound to this agent");
        const { runtime, accountId, model, effort } = request;
        const turnId = activeTurnId?.(agentId);
        if (pinRuntime && !turnId) throw new Error("No active runtime turn.");
        if (runtime === "codex") await beforeCodexTurn?.(agentId, accountId);
        const target = await runtimes.chatLaunch({
          runtime,
          accountId,
          model,
          effort,
        });
        if (!target) return null;
        const env: Record<string, string> = {};
        for (const [key, value] of Object.entries(target.env))
          if (typeof value === "string") env[key] = value;
        const readings = await storage.latestUsage(accountId).catch(() => []);
        const active = turnInfo?.(agentId);
        if (active)
          launched.set(agentId, {
            turnId: active.turnId,
            account: accountId,
            runtime,
          });
        return {
          bin:
            turnId && pinRuntime
              ? pinRuntime(agentId, runtime, turnId)
              : target.bin,
          env,
          ...(readings.length && { usageReadings: readings }),
        };
      }
      // Memory in a chat sees global memories and its own project's only;
      // the project comes from the chat, never from the host.
      case "memory.recall": {
        const { project } = await scope(request.chatId);
        return engine().recall(
          {
            ...(await own(request.who)),
            project: project.id,
            // No board tasks while the project is archived, whatever the
            // recall index last heard.
            ...(project.archivedAt !== null && { projectArchived: true }),
          },
          request.query,
          request.prior,
        );
      }
      case "memory.tool":
        return (
          (await engine().call({
            kind: "tool",
            who: {
              ...(await own(request.who)),
              project: (await scope(request.chatId)).project.id,
            },
            name: request.name,
            args: request.args,
          })) ?? null
        );
      case "memory.log":
        return (
          (await engine().call({
            kind: "log",
            who: await own(request.who),
            value: request.value,
          })) ?? null
        );
    }
  };
}
