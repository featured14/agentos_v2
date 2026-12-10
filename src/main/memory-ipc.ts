import { ipcMain, type WebContents } from "electron";
import { randomUUID } from "node:crypto";
import { channels } from "../shared/shell";
import {
  memoryRequest,
  memoryViewRequest,
  type MemoryAgentSummary,
  type MemoryViewResponse,
} from "../shared/memory";
import type { SavedChatTurn } from "../shared/chat";
import type { loadStorage } from "../storage/module";
import type { MemoryService } from "../memory/service";
import type { Identity } from "../memory/protocol";
import type { Memory } from "../memory/store";
import type { shellAuthorization } from "./agent-ipc";
import {
  recallUsage,
  shapeHealth,
  shapeLibrary,
  shapeRecall,
  shapeRevisions,
  type LogRow,
} from "./memory-view";

type Registry = ReturnType<typeof loadStorage>["registry"];

/** Recall log entries read per agent for the views. */
const logLimit = 500;

function operator(
  agentId: string,
  grants: Identity["grants"],
  turnId: string = randomUUID(),
): Identity {
  return {
    agentId,
    turnId,
    session: randomUUID(),
    origin: "user",
    operator: true,
    runtime: "app",
    model: "none",
    grants,
  };
}

/** Enabled main agents, the only memory owners. */
async function memoryAgents(registry: Registry, only?: string) {
  const agents: MemoryAgentSummary[] = [];
  const add = async (id: string) => {
    const entry = await registry.get(id);
    const definition = entry?.revision?.definition;
    if (entry?.agent.enabled && definition?.kind === "main")
      agents.push({
        id,
        name: definition.name,
        ...(definition.config?.color && { color: definition.config.color }),
        grants: definition.config?.memoryGrants ?? [],
      });
  };
  if (only) {
    await add(only);
    if (!agents.length) throw new Error("Unknown memory owner");
    return agents;
  }
  let after: string | undefined;
  while (true) {
    const page = await registry.list(after);
    for (const { id } of page) await add(id);
    if (page.length < 100) return agents;
    after = page.at(-1)?.id;
  }
}

export function installMemoryIpc(
  authorize: ReturnType<typeof shellAuthorization>,
  registry: Registry,
  memory: MemoryService,
  chatHistory: (agentId: string) => Promise<SavedChatTurn[]>,
  sender?: WebContents,
) {
  ipcMain.handle(channels.memory, async (event, ...args: unknown[]) => {
    authorize(event, args, 1);
    const input = memoryRequest.parse(args[0]);
    const entry = await registry.get(input.agentId);
    if (!entry || entry.revision?.definition.kind !== "main")
      throw new Error("Unknown memory owner");
    const who = operator(
      input.agentId,
      entry.revision.definition.config?.memoryGrants ?? [],
      input.kind === "recallLog" ? input.turnId : undefined,
    );
    switch (input.kind) {
      case "tool":
        return memory.call({
          kind: "tool",
          who,
          name: input.name,
          args: input.args,
        });
      case "recallLog":
        return memory.call({ kind: "log", who });
      case "profile":
        return memory.call({ kind: "profile", who, value: input.value });
      case "revisions":
        return memory.call({ kind: "revisions", who, id: input.id });
      case "shareable":
        return memory.call({
          kind: "shareable",
          who,
          id: input.id,
          value: input.value,
        });
    }
  });

  async function gather(agents: MemoryAgentSummary[], turns?: string[]) {
    const stores: { agentId: string; memories: Memory[] }[] = [];
    const rows: LogRow[] = [];
    const times = new Map<string, number>();
    for (const agent of agents) {
      const who = operator(agent.id, agent.grants);
      stores.push({
        agentId: agent.id,
        memories: await memory.call<Memory[]>({ kind: "list", who }),
      });
      const logs = await memory.call<LogRow[]>({
        kind: "logs",
        who,
        limit: turns ? turns.length : logLimit,
        ...(turns && { turns }),
      });
      rows.push(...logs.map((row) => ({ ...row, agentId: agent.id })));
      for (const turn of await chatHistory(agent.id).catch(() => []))
        times.set(turn.turnId, turn.sentAt);
    }
    return { stores, rows, times };
  }

  ipcMain.handle(
    channels.memoryView,
    async (
      event,
      ...args: unknown[]
    ): Promise<MemoryViewResponse[keyof MemoryViewResponse]> => {
      authorize(event, args, 1);
      const input = memoryViewRequest.parse(args[0]);
      switch (input.kind) {
        case "library": {
          const agents = await memoryAgents(registry, input.agentId);
          const { stores, rows, times } = await gather(agents);
          return {
            agents,
            memories: shapeLibrary(agents, stores, recallUsage(rows, times)),
            ...(input.agentId && {
              profile: await memory.call<string>({
                kind: "profile",
                who: operator(input.agentId, agents[0]!.grants),
              }),
            }),
          };
        }
        case "recalls": {
          const agents = await memoryAgents(registry, input.agentId);
          const { stores, rows, times } = await gather(agents, input.turnIds);
          const titles = new Map(
            stores.flatMap(({ memories }) =>
              memories.map((entry) => [entry.id, entry] as const),
            ),
          );
          return rows
            .map((row) => shapeRecall(row, titles, times))
            .sort((a, b) => (b.at ?? 0) - (a.at ?? 0));
        }
        case "health": {
          const agents = await memoryAgents(registry);
          const { stores, rows, times } = await gather(agents);
          return shapeHealth(
            agents,
            shapeLibrary(agents, stores, recallUsage(rows, times)),
            rows,
            await memory.call<MemoryViewResponse["health"]["engine"]>({
              kind: "engine",
            }),
          );
        }
        case "revisions": {
          const [agent] = await memoryAgents(registry, input.agentId);
          const rows = await memory.call<Parameters<typeof shapeRevisions>[0]>({
            kind: "revisions",
            who: operator(agent!.id, agent!.grants),
            id: input.id,
          });
          return shapeRevisions(rows, new Map([[agent!.id, agent!.name]]));
        }
      }
    },
  );

  // Live engine activity for the Memory activity strip.
  if (sender)
    memory.onActivity((activity) => {
      if (!sender.isDestroyed()) sender.send(channels.memoryActivity, activity);
    });
}
