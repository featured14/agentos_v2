import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

/** Inserts a saved turn; its chat_id comes from `seedChat`. */
export const insertTurnSql =
  "INSERT INTO runtime_chat_turns (turn_id, agent_id, data, chat_id) VALUES (?, ?, ?, ?)";

/** The agent's newest chat, or a new one in its General project: where
 *  seeded turns go, and the chat the app opens for the agent. */
export function seedChat(database: DatabaseSync, agentId: string): string {
  const found = database
    .prepare(
      "SELECT id FROM runtime_chats WHERE agent_id = ? ORDER BY created_at DESC LIMIT 1",
    )
    .get(agentId);
  if (found) return String(found.id);
  const id = randomUUID();
  database
    .prepare(
      "INSERT INTO runtime_chats (id, agent_id, project_id, title, created_at) SELECT ?, agent_id, id, 'Earlier chat', 0 FROM projects WHERE agent_id = ? AND general = 1",
    )
    .run(id, agentId);
  return id;
}
