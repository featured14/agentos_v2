import type { Schema } from "../storage/migrations";

export const runtimeSchema: Schema = {
  id: "runtimes",
  dependencies: ["agent_registry"],
  tablePrefix: "runtime_",
  migrations: [
    `
    CREATE TABLE runtime_accounts (
      id TEXT PRIMARY KEY NOT NULL,
      runtime TEXT NOT NULL CHECK (runtime IN ('claude', 'codex')),
      is_default INTEGER NOT NULL CHECK (is_default IN (0, 1)),
      data TEXT NOT NULL CHECK (json_valid(data))
    ) STRICT;
    CREATE UNIQUE INDEX runtime_default_account ON runtime_accounts(runtime) WHERE is_default = 1;
    CREATE TABLE runtime_defaults (
      runtime TEXT PRIMARY KEY NOT NULL CHECK (runtime IN ('claude', 'codex')),
      model TEXT NOT NULL,
      effort TEXT
    ) STRICT;
  `,
    `
    CREATE TABLE runtime_chat_sessions (
      agent_id TEXT PRIMARY KEY NOT NULL,
      binding TEXT NOT NULL,
      session_id TEXT NOT NULL
    ) STRICT;
  `,
    `
    CREATE TABLE runtime_chat_sessions_v3 (
      agent_id TEXT PRIMARY KEY NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
      binding TEXT NOT NULL,
      session_id TEXT NOT NULL
    ) STRICT;
    INSERT INTO runtime_chat_sessions_v3
      SELECT sessions.agent_id, sessions.binding, sessions.session_id
      FROM runtime_chat_sessions AS sessions JOIN agents ON agents.id = sessions.agent_id;
    DROP TABLE runtime_chat_sessions;
    ALTER TABLE runtime_chat_sessions_v3 RENAME TO runtime_chat_sessions;
  `,
    `
    CREATE TABLE runtime_chat_turns (
      turn_id TEXT PRIMARY KEY NOT NULL,
      agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
      data TEXT NOT NULL CHECK (json_valid(data))
    ) STRICT;
    CREATE INDEX runtime_chat_turns_agent ON runtime_chat_turns(agent_id);
  `,
  ],
};
