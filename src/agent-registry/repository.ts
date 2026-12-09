import { randomUUID } from "node:crypto";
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
    author, created_at AS createdAt, reason, definition FROM agent_revisions WHERE agent_id = ? AND id = ?`);
  const insertAgent = db.prepare(
    "INSERT INTO agents (id) VALUES (?) ON CONFLICT (id) DO NOTHING",
  );
  const insertRevision = db.prepare(`INSERT INTO agent_revisions
    (id, agent_id, schema_version, author, created_at, reason, definition) VALUES (?, ?, ?, ?, ?, ?, ?)`);
  const activate = db.prepare(
    "UPDATE agents SET active_revision_id = ?, enabled = ? WHERE id = ?",
  );

  const readAgent = (row: Record<string, unknown>) =>
    agent.parse({ ...row, enabled: row.enabled === 1 });
  return (request: RegistryRequest): RegistryReply => {
    switch (request.type) {
      case "registry.create": {
        const { agentId, author, reason, definition } = request;
        const id = randomUUID();
        const schemaVersion = 1;
        const createdAt = new Date().toISOString();
        transaction(db, () => {
          insertAgent.run(agentId);
          insertRevision.run(
            id,
            agentId,
            schemaVersion,
            author,
            createdAt,
            reason,
            JSON.stringify(definition),
          );
        });
        return {
          id,
          agentId,
          schemaVersion,
          author,
          createdAt,
          reason,
          definition,
        };
      }
      case "registry.list":
        return list.all(request.after ?? "", request.limit).map(readAgent);
      case "registry.get": {
        const row = selectAgent.get(request.agentId);
        if (!row) return null;
        const entry = readAgent(row);
        const id = request.revisionId ?? entry.activeRevisionId;
        const stored = id ? selectRevision.get(request.agentId, id) : undefined;
        return {
          agent: entry,
          revision: stored
            ? revision.parse({
                ...stored,
                definition: JSON.parse(String(stored.definition)),
              })
            : null,
        };
      }
      case "registry.activate": {
        const { agentId, revisionId, enabled } = request;
        if (!selectRevision.get(agentId, revisionId))
          throw new Error("Revision not found");
        activate.run(revisionId, enabled ? 1 : 0, agentId);
        return { id: agentId, enabled, activeRevisionId: revisionId };
      }
    }
  };
}
