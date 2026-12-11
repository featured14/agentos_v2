import type { Schema } from "../storage/migrations";

/**
 * Each main agent's sealed schedule. A schedule belongs to one project of
 * the same agent for life (removed only with the agent). Runs are one per
 * planned time (their ID is the schedule and the planned time), plus Run
 * now runs and chain-stop notices. Wake-up chains share a budget row.
 */
export const scheduleSchema: Schema = {
  id: "schedule",
  dependencies: ["projects", "runtimes"],
  tablePrefix: "schedule_",
  migrations: [
    `
    CREATE TABLE schedule_chains (
      id TEXT PRIMARY KEY NOT NULL,
      agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
      deadline INTEGER NOT NULL,
      max_hops INTEGER NOT NULL CHECK (max_hops BETWEEN 1 AND 30),
      used_hops INTEGER NOT NULL CHECK (used_hops BETWEEN 0 AND max_hops),
      state TEXT NOT NULL CHECK (state IN
        ('active', 'completed', 'cancelled', 'deadline', 'hops', 'failed')),
      created_at INTEGER NOT NULL,
      ended_at INTEGER,
      UNIQUE (id, agent_id)
    ) STRICT;
    CREATE TABLE schedule_items (
      id TEXT PRIMARY KEY NOT NULL,
      agent_id TEXT NOT NULL,
      number INTEGER NOT NULL CHECK (number > 0),
      project_id TEXT NOT NULL,
      chat_id TEXT,
      action TEXT NOT NULL CHECK (action IN ('notify', 'wake')),
      importance TEXT NOT NULL CHECK (importance IN ('important', 'droppable')),
      expiry_minutes INTEGER
        CHECK (expiry_minutes IS NULL OR expiry_minutes BETWEEN 1 AND 525600),
      payload TEXT NOT NULL,
      timing TEXT NOT NULL,
      repeat_until INTEGER,
      rate TEXT NOT NULL CHECK (rate IN ('ordinary', 'budget')),
      authority TEXT CHECK (authority IN ('user-turn', 'desktop', 'chain')),
      chain_id TEXT,
      chain_hop INTEGER CHECK (chain_hop IS NULL OR chain_hop BETWEEN 1 AND 30),
      state TEXT NOT NULL CHECK (state IN ('active', 'completed', 'cancelled')),
      paused_at INTEGER,
      next_at INTEGER,
      created_by TEXT NOT NULL CHECK (created_by IN ('user', 'agent')),
      origin_chat_id TEXT,
      origin_turn_id TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      cancelled_at INTEGER,
      CHECK (importance = 'important' OR expiry_minutes IS NOT NULL),
      CHECK (action = 'notify' OR authority IS NOT NULL),
      CHECK ((chain_id IS NULL) = (chain_hop IS NULL)),
      CHECK (action = 'wake' OR chat_id IS NOT NULL),
      UNIQUE (agent_id, number),
      UNIQUE (id, agent_id),
      UNIQUE (chain_id, chain_hop),
      FOREIGN KEY (project_id, agent_id) REFERENCES projects(id, agent_id) ON DELETE CASCADE,
      FOREIGN KEY (chain_id, agent_id) REFERENCES schedule_chains(id, agent_id) ON DELETE CASCADE
    ) STRICT;
    CREATE INDEX schedule_items_due ON schedule_items(next_at)
      WHERE state = 'active' AND next_at IS NOT NULL;
    CREATE INDEX schedule_items_agent ON schedule_items(agent_id, state);
    CREATE INDEX schedule_items_origin_turn ON schedule_items(origin_turn_id)
      WHERE origin_turn_id IS NOT NULL;
    CREATE TRIGGER schedule_items_fixed
    BEFORE UPDATE OF id, agent_id, number, project_id, action, chain_id,
      chain_hop, created_by, origin_chat_id, origin_turn_id, created_at
    ON schedule_items
    BEGIN SELECT RAISE(ABORT, 'A schedule keeps its owner, project and kind'); END;
    CREATE TABLE schedule_runs (
      id TEXT PRIMARY KEY NOT NULL,
      schedule_id TEXT NOT NULL,
      agent_id TEXT NOT NULL,
      kind TEXT NOT NULL CHECK (kind IN ('planned', 'now', 'notice')),
      planned_at INTEGER NOT NULL,
      expires_at INTEGER,
      state TEXT NOT NULL CHECK (state IN ('pending', 'started', 'delivered',
        'finished', 'quiet', 'skipped', 'failed', 'cancelled', 'stopped')),
      reason TEXT,
      retry_at INTEGER,
      limited INTEGER NOT NULL DEFAULT 0 CHECK (limited IN (0, 1)),
      started_at INTEGER,
      ended_at INTEGER,
      late INTEGER NOT NULL DEFAULT 0 CHECK (late IN (0, 1)),
      rate TEXT CHECK (rate IS NULL OR rate IN ('ordinary', 'budget')),
      chat_id TEXT,
      turn_id TEXT,
      after_row INTEGER,
      new_chat INTEGER NOT NULL DEFAULT 0 CHECK (new_chat IN (0, 1)),
      fallback TEXT,
      -- The text as it was when the run started (edits don't rewrite it).
      payload TEXT,
      created_at INTEGER NOT NULL,
      FOREIGN KEY (schedule_id, agent_id) REFERENCES schedule_items(id, agent_id) ON DELETE CASCADE
    ) STRICT;
    CREATE INDEX schedule_runs_schedule ON schedule_runs(schedule_id, planned_at);
    CREATE INDEX schedule_runs_pending ON schedule_runs(planned_at)
      WHERE state = 'pending';
    CREATE INDEX schedule_runs_open ON schedule_runs(started_at)
      WHERE state = 'started';
    CREATE INDEX schedule_runs_starts ON schedule_runs(agent_id, started_at)
      WHERE started_at IS NOT NULL;
    CREATE INDEX schedule_runs_history ON schedule_runs(agent_id, planned_at);
    CREATE INDEX schedule_runs_chat ON schedule_runs(chat_id)
      WHERE chat_id IS NOT NULL;
  `,
  ],
};
