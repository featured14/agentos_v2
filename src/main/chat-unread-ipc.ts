import { ipcMain } from "electron";
import { z } from "zod";
import { channels } from "../shared/shell";
import type { loadStorage } from "../storage/module";
import type { shellAuthorization } from "./agent-ipc";

const request = z.tuple([z.uuid(), z.uuid()]);

/** A chime needs one chat's active-project unread count, never its transcript
 * or the agent's complete chat/project lists. */
export function installChatUnreadIpc(
  authorize: ReturnType<typeof shellAuthorization>,
  storage: Pick<ReturnType<typeof loadStorage>, "registry" | "chats">,
) {
  ipcMain.handle(channels.chatUnread, async (event, ...args: unknown[]) => {
    authorize(event, args, 2);
    const [agentId, chatId] = request.parse(args);
    try {
      const entry = await storage.registry.get(agentId);
      if (entry?.revision?.definition.kind !== "main") return false;
      return (await storage.chats.unread(agentId, chatId)) > 0;
    } catch {
      return false;
    }
  });
}
