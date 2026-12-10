import type { DatabaseSync } from "node:sqlite";
import { transaction } from "../storage/migrations";
import {
  agent,
  revision,
  type RegistryReply,
  type RegistryRequest,
} from "./protocol";

export function registryRepository(db: DatabaseSync) {
  const selectAgent = db.prepare(
    "SELECT id, enabled, active_revision_id AS activeRevisionId FROM agents WHERE id = ?",
  );
  const list = db.prepare(
    "SELECT id, enabled, active_revision_id AS activeRevisionId FROM agents WHERE id > ? ORDER BY id LIMIT ?",
  );
  const selectRevision =
    db.prepare(`SELECT id, agent_id AS agentId, schema_version AS schemaVersion,
    author, created_at AS createdAt, reason, definition FROM agent_revisions WHERE id = ?`);
  const insertAgent = db.prepare(
    "INSERT INTO agents (id) VALUES (?) ON CONFLICT (id) DO NOTHING",
  );
  const insertRevision = db.prepare(`INSERT INTO agent_revisions
    (id, agent_id, schema_version, author, created_at, reason, definition) VALUES (?, ?, ?, ?, ?, ?, ?)`);
  const activate = db.prepare(
    "UPDATE agents SET active_revision_id = ?, enabled = ? WHERE id = ?",
  );
  const agentRevisions =
    db.prepare(`SELECT id, agent_id AS agentId, schema_version AS schemaVersion,
    author, created_at AS createdAt, reason, definition FROM agent_revisions WHERE agent_id = ?`);
  const markDeletion = db.prepare(
    "INSERT INTO agent_deletions (agent_id) VALUES (?)",
  );
  const unmarkDeletion = db.prepare(
    "DELETE FROM agent_deletions WHERE agent_id = ?",
  );
  const deactivate = db.prepare(
    "UPDATE agents SET active_revision_id = NULL, enabled = 0 WHERE id = ?",
  );
  const deleteRevisions = db.prepare(
    "DELETE FROM agent_revisions WHERE agent_id = ?",
  );
  // Chat sessions and turns go with it (ON DELETE CASCADE).
  const deleteAgent = db.prepare("DELETE FROM agents WHERE id = ?");

  const readAgent = (row: Record<string, unknown>) =>
    agent.parse({ ...row, enabled: row.enabled === 1 });
  const readRevision = (row: Record<string, unknown>) =>
    revision.parse({ ...row, definition: JSON.parse(String(row.definition)) });
  return (request: RegistryRequest): RegistryReply => {
    switch (request.type) {
      case "registry.create": {
        const { agentId, revisionId: id, author, reason, definition } = request;
        const serializedDefinition = JSON.stringify(definition);
        return transaction(db, () => {
          const existing = selectRevision.get(id);
          if (existing) {
            const stored = readRevision(existing);
            if (
              stored.agentId !== agentId ||
              stored.author !== author ||
              stored.reason !== reason ||
              JSON.stringify(stored.definition) !== serializedDefinition
            )
              throw new Error("Revision ID already used");
            return stored;
          }
          const schemaVersion = 1;
          const createdAt = new Date().toISOString();
          insertAgent.run(agentId);
          insertRevision.run(
            id,
            agentId,
            schemaVersion,
            author,
            createdAt,
            reason,
            serializedDefinition,
          );
          return {
            id,
            agentId,
            schemaVersion,
            author,
            createdAt,
            reason,
            definition,
          };
        });
      }
      case "registry.list":
        return list.all(request.after ?? "", request.limit).map(readAgent);
      case "registry.get": {
        const row = selectAgent.get(request.agentId);
        if (!row) return null;
        const entry = readAgent(row);
        const id = request.revisionId ?? entry.activeRevisionId;
        const stored = id ? selectRevision.get(id) : undefined;
        return {
          agent: entry,
          revision:
            stored?.agentId === request.agentId ? readRevision(stored) : null,
        };
      }
      case "registry.activate": {
        const { agentId, revisionId, enabled } = request;
        if (selectRevision.get(revisionId)?.agentId !== agentId)
          throw new Error("Revision not found");
        activate.run(revisionId, enabled ? 1 : 0, agentId);
        return { id: agentId, enabled, activeRevisionId: revisionId };
      }
      case "registry.delete": {
        const { agentId } = request;
        return transaction(db, () => {
          const rows = agentRevisions.all(agentId).map(readRevision);
          markDeletion.run(agentId);
          deactivate.run(agentId);
          deleteRevisions.run(agentId);
          deleteAgent.run(agentId);
          unmarkDeletion.run(agentId);
          return {
            revisions: rows.map(({ id }) => id),
            folders: [
              ...new Set(
                rows.flatMap(
                  ({ definition }) =>
                    definition.config?.folders.map(({ path }) => path) ?? [],
                ),
              ),
            ],
          };
        });
      }
    }
  };
}
