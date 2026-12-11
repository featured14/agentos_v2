import type { Schema } from "../storage/migrations";
import { sqlUuid } from "../tasks/migrations";

export const runtimeSchema: Schema = {
  id: "runtimes",
  dependencies: ["agent_registry", "projects"],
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
    // Several chats per agent, each in one project of the same agent. The
    // existing chat (turns and native session) moves into one chat in the
    // agent's General project; turns keep their rowids (the page cursor).
    `
    CREATE TABLE runtime_chats (
      id TEXT PRIMARY KEY NOT NULL,
      agent_id TEXT NOT NULL,
      project_id TEXT NOT NULL,
      title TEXT NOT NULL CHECK (length(title) <= 120),
      created_at INTEGER NOT NULL,
      UNIQUE (id, agent_id),
      FOREIGN KEY (project_id, agent_id) REFERENCES projects(id, agent_id) ON DELETE CASCADE
    ) STRICT;
    CREATE INDEX runtime_chats_project ON runtime_chats(project_id);
    CREATE TRIGGER runtime_chats_fixed BEFORE UPDATE OF id, agent_id, project_id ON runtime_chats
    BEGIN SELECT RAISE(ABORT, 'A chat keeps its agent and project'); END;
    INSERT INTO runtime_chats (id, agent_id, project_id, title, created_at)
      SELECT ${sqlUuid}, projects.agent_id, projects.id, 'Earlier chat',
        CAST(unixepoch('subsec') * 1000 AS INTEGER)
      FROM projects
      WHERE projects.general = 1 AND (
        projects.agent_id IN (SELECT agent_id FROM runtime_chat_turns)
        OR projects.agent_id IN (SELECT agent_id FROM runtime_chat_sessions));
    CREATE TABLE runtime_chat_turns_v5 (
      turn_id TEXT PRIMARY KEY NOT NULL,
      agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
      data TEXT NOT NULL CHECK (json_valid(data)),
      chat_id TEXT NOT NULL,
      FOREIGN KEY (chat_id, agent_id) REFERENCES runtime_chats(id, agent_id) ON DELETE CASCADE
    ) STRICT;
    INSERT INTO runtime_chat_turns_v5 (rowid, turn_id, agent_id, data, chat_id)
      SELECT turns.rowid, turns.turn_id, turns.agent_id, turns.data, chats.id
      FROM runtime_chat_turns AS turns
      JOIN runtime_chats AS chats ON chats.agent_id = turns.agent_id;
    DROP TABLE runtime_chat_turns;
    ALTER TABLE runtime_chat_turns_v5 RENAME TO runtime_chat_turns;
    CREATE INDEX runtime_chat_turns_agent ON runtime_chat_turns(agent_id);
    CREATE INDEX runtime_chat_turns_chat ON runtime_chat_turns(chat_id);
    CREATE TABLE runtime_chat_sessions_v5 (
      chat_id TEXT PRIMARY KEY NOT NULL,
      agent_id TEXT NOT NULL,
      binding TEXT NOT NULL,
      session_id TEXT NOT NULL,
      FOREIGN KEY (chat_id, agent_id) REFERENCES runtime_chats(id, agent_id) ON DELETE CASCADE
    ) STRICT;
    INSERT INTO runtime_chat_sessions_v5
      SELECT chats.id, sessions.agent_id, sessions.binding, sessions.session_id
      FROM runtime_chat_sessions AS sessions
      JOIN runtime_chats AS chats ON chats.agent_id = sessions.agent_id;
    DROP TABLE runtime_chat_sessions;
    ALTER TABLE runtime_chat_sessions_v5 RENAME TO runtime_chat_sessions;
  `,
    // When the user last saw each chat: replies saved after it are unread.
    // Existing chats count as seen. NULL (rows written outside the app's
    // create path) means nothing is unread.
    `
    ALTER TABLE runtime_chats ADD COLUMN read_at INTEGER;
    UPDATE runtime_chats SET read_at = CAST(unixepoch('subsec') * 1000 AS INTEGER);
  `,
    // Compaction in place: the chat keeps its turns; its native session is
    // dropped and the next turn starts a fresh one from the continuation
    // note (cleared once that turn is saved). A note from a memory-off
    // session only opens another memory-off one. after_row is the chat's newest
    // turn when it was compacted. Sessions remember their last context use.
    `
    CREATE TABLE runtime_chat_compactions (
      chat_id TEXT NOT NULL,
      agent_id TEXT NOT NULL,
      at INTEGER NOT NULL,
      after_row INTEGER NOT NULL,
      continuation TEXT,
      memory_off INTEGER NOT NULL CHECK (memory_off IN (0, 1)),
      FOREIGN KEY (chat_id, agent_id) REFERENCES runtime_chats(id, agent_id) ON DELETE CASCADE
    ) STRICT;
    CREATE INDEX runtime_chat_compactions_chat ON runtime_chat_compactions(chat_id, after_row);
    ALTER TABLE runtime_chat_sessions ADD COLUMN context_tokens INTEGER;
    ALTER TABLE runtime_chat_sessions ADD COLUMN context_window INTEGER;
  `,
    `
    ALTER TABLE runtime_chat_turns ADD COLUMN seen INTEGER NOT NULL DEFAULT 0;
  `,
  ],
};
