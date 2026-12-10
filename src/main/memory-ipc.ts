import { ipcMain } from "electron";
import { randomUUID } from "node:crypto";
import { channels } from "../shared/shell";
import { memoryRequest } from "../shared/memory";
import type { loadStorage } from "../storage/module";
import type { MemoryService } from "../memory/service";
import type { Identity } from "../memory/protocol";
import type { shellAuthorization } from "./agent-ipc";

export function installMemoryIpc(
  authorize: ReturnType<typeof shellAuthorization>,
  registry: ReturnType<typeof loadStorage>["registry"],
  memory: MemoryService,
) {
  ipcMain.handle(channels.memory, async (event, ...args: unknown[]) => {
    authorize(event, args, 1);
    const input = memoryRequest.parse(args[0]);
    const entry = await registry.get(input.agentId);
    if (!entry || entry.revision?.definition.kind !== "main")
      throw new Error("Unknown memory owner");
    const id = randomUUID();
    const who: Identity = {
      agentId: input.agentId,
      turnId: input.kind === "recallLog" ? input.turnId : id,
      session: id,
      origin: "user",
      operator: true,
      runtime: "app",
      model: "none",
      grants: entry.revision.definition.config?.memoryGrants ?? [],
    };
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
}
