import { ipcMain, type WebContents } from "electron";
import { channels } from "../shared/shell";
import {
  memoryGrants,
  memoryRequest,
  memoryViewRequest,
  type MemoryAgentSummary,
  type MemoryViewResponse,
} from "../shared/memory";
import type { loadStorage } from "../storage/module";
import type { MemoryService } from "../memory/service";
import { operator } from "../memory/view";
import type { shellAuthorization } from "./agent-ipc";

type Registry = ReturnType<typeof loadStorage>["registry"];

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
        grants: memoryGrants(definition.config?.memoryGrants),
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
  /** [turn ID, sentAt] pairs of an agent's turns, or of `turnIds`. */
  chatTimes: (
    agentId: string,
    turnIds?: string[],
  ) => Promise<[string, number][]>,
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
      memoryGrants(entry.revision.definition.config?.memoryGrants),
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
      // Only the user decides, from the app's own window: agents have no
      // path to this request.
      case "review":
        return memory.call({
          kind: "review",
          who,
          id: input.id,
          rev: input.rev,
          decision: input.decision,
        });
    }
  });

  // The memory worker gathers and shapes each view next to the store. The
  // kernel only resolves the agents in view and their turn times.
  ipcMain.handle(
    channels.memoryView,
    async (
      event,
      ...args: unknown[]
    ): Promise<MemoryViewResponse[keyof MemoryViewResponse]> => {
      authorize(event, args, 1);
      const request = memoryViewRequest.parse(args[0]);
      const agents = await memoryAgents(
        registry,
        request.kind === "health" ? undefined : request.agentId,
      );
      const times: [string, number][] = [];
      if (request.kind !== "revisions" && request.kind !== "reviews")
        for (const agent of agents)
          times.push(
            ...(await chatTimes(
              agent.id,
              request.kind === "recalls" ? request.turnIds : undefined,
            ).catch(() => [])),
          );
      return memory.call({ kind: "view", request, agents, times });
    },
  );

  ipcMain.handle(channels.memoryHealth, (event, ...args: unknown[]) => {
    authorize(event, args, 0);
    return memory.degraded();
  });
  ipcMain.handle(channels.memoryRetry, (event, ...args: unknown[]) => {
    authorize(event, args, 0);
    return memory.retry();
  });
  if (sender) {
    const unsubscribe = memory.onHealth((degraded) => {
      if (!sender.isDestroyed())
        sender.send(channels.memoryHealthChanged, degraded);
    });
    sender.once("destroyed", unsubscribe);
  }

  // Live engine activity for the Memory activity strip.
  if (sender)
    memory.onActivity((activity) => {
      if (!sender.isDestroyed()) sender.send(channels.memoryActivity, activity);
    });
}
