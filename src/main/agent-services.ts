import type { HostRequest } from "../agent/protocol";
import type { MemoryService } from "../memory/service";
import type { Runtimes } from "../runtimes/module";
import type { loadStorage } from "../storage/module";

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
}: {
  storage: Pick<
    ReturnType<typeof loadStorage>,
    | "registry"
    | "runtimes"
    | "chatSession"
    | "chatPage"
    | "chatTurn"
    | "chatSearch"
  >;
  runtimes: Pick<Runtimes, "chatLaunch">;
  memory?: Pick<MemoryService, "recall" | "call">;
}) {
  return async (agentId: string, request: HostRequest): Promise<unknown> => {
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
      return { ...who, grants: (await definition())?.memoryGrants ?? [] };
    };
    const engine = () => {
      if (!memory) throw new Error("Memory unavailable");
      return memory;
    };
    switch (request.type) {
      case "agent.get":
        return storage.registry.get(agentId);
      case "chat.session":
        return storage.chatSession(agentId, request.binding);
      // The agent's own history tools see only turns with memory on.
      case "chat.last":
        return (
          (await storage.chatPage(agentId, { limit: 1, remembered: true }))
            .turns[0] ?? null
        );
      case "chat.turn":
        return storage.chatTurn(agentId, request.turnId, true);
      case "chat.search": {
        const { query, since, until, limit } = request;
        return storage.chatSearch(agentId, {
          query,
          limit,
          ...(since && { since }),
          ...(until && { until }),
        });
      }
      case "chat.save":
        return storage.runtimes.write({
          type: "runtime.chat.save",
          agentId,
          binding: request.binding,
          sessionId: request.sessionId,
          turn: request.turn,
          ...(request.retryId && { retryId: request.retryId }),
        });
      case "chat.record":
        return storage.runtimes.write({
          type: "runtime.chat.record",
          agentId,
          turn: request.turn,
          ...(request.retryId && { retryId: request.retryId }),
        });
      case "runtime.launch": {
        // Only the account bound to the agent's active definition.
        const config = await definition();
        if (
          config?.runtime !== request.runtime ||
          config.accountId !== request.accountId
        )
          throw new Error("Account not bound to this agent");
        const { runtime, accountId, model, effort } = request;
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
        return { bin: target.bin, env };
      }
      case "memory.recall":
        return engine().recall(
          await own(request.who),
          request.query,
          request.prior,
        );
      case "memory.tool":
        return (
          (await engine().call({
            kind: "tool",
            who: await own(request.who),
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
