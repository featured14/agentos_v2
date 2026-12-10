import type { Schema } from "../storage/migrations";

export const agentRegistrySchema: Schema = {
  id: "agent_registry",
  dependencies: [],
  tablePrefix: "agent_",
  legacyTables: ["agents"],
  migrations: [
    `CREATE TABLE agents (
      id TEXT PRIMARY KEY,
      enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0, 1)),
      active_revision_id TEXT,
      FOREIGN KEY (id, active_revision_id) REFERENCES agent_revisions(agent_id, id)
    ) STRICT;
    CREATE TABLE agent_revisions (
      id TEXT PRIMARY KEY,
      agent_id TEXT NOT NULL REFERENCES agents(id),
      schema_version INTEGER NOT NULL,
      author TEXT NOT NULL,
      created_at TEXT NOT NULL,
      reason TEXT NOT NULL,
      definition TEXT NOT NULL CHECK (json_valid(definition)),
      UNIQUE (agent_id, id)
    ) STRICT;`,
    `CREATE TRIGGER agent_revisions_no_update BEFORE UPDATE ON agent_revisions
    BEGIN SELECT RAISE(ABORT, 'Agent revisions are immutable'); END;
    CREATE TRIGGER agent_revisions_no_delete BEFORE DELETE ON agent_revisions
    BEGIN SELECT RAISE(ABORT, 'Agent revisions are immutable'); END;`,
    // Revisions stay immutable, but deleting a whole agent removes them: only
    // while the agent is marked in agent_deletions (inside the transaction
    // that deletes it) may its revisions go.
    `CREATE TABLE agent_deletions (agent_id TEXT PRIMARY KEY) STRICT;
    DROP TRIGGER agent_revisions_no_delete;
    CREATE TRIGGER agent_revisions_no_delete BEFORE DELETE ON agent_revisions
    WHEN NOT EXISTS (SELECT 1 FROM agent_deletions WHERE agent_id = OLD.agent_id)
    BEGIN SELECT RAISE(ABORT, 'Agent revisions are immutable'); END;`,
  ],
};
