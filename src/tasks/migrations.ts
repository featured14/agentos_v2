import type { Schema } from "../storage/migrations";

/** A random RFC 9562 version 4 UUID, in SQL (for rows a migration or a
 *  trigger creates). */
export const sqlUuid = `lower(hex(randomblob(4))) || '-' || lower(hex(randomblob(2))) || '-4' || substr(lower(hex(randomblob(2))), 2) || '-' || substr('89ab', 1 + abs(random()) % 4, 1) || substr(lower(hex(randomblob(2))), 2) || '-' || lower(hex(randomblob(6)))`;
const sqlNow = `CAST(unixepoch('subsec') * 1000 AS INTEGER)`;

/**
 * Projects: folders of chats, per agent. Every agent has one permanent,
 * never archived General project (created with the agent). Projects are
 * never deleted, except with their whole agent (agent_deletions).
 */
export const projectsSchema: Schema = {
  id: "projects",
  dependencies: ["agent_registry"],
  tablePrefix: "projects",
  migrations: [
    `
    CREATE TABLE projects (
      id TEXT PRIMARY KEY NOT NULL,
      agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
      name TEXT NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 100),
      general INTEGER NOT NULL DEFAULT 0 CHECK (general IN (0, 1)),
      created_at INTEGER NOT NULL,
      archived_at INTEGER,
      CHECK (general = 0 OR archived_at IS NULL),
      UNIQUE (id, agent_id)
    ) STRICT;
    CREATE UNIQUE INDEX projects_one_general ON projects(agent_id) WHERE general = 1;
    CREATE UNIQUE INDEX projects_unique_name ON projects(agent_id, lower(trim(name)));
    CREATE TRIGGER projects_no_delete BEFORE DELETE ON projects
    WHEN NOT EXISTS (SELECT 1 FROM agent_deletions WHERE agent_id = OLD.agent_id)
    BEGIN SELECT RAISE(ABORT, 'Projects cannot be deleted'); END;
    CREATE TRIGGER projects_fixed BEFORE UPDATE OF id, agent_id, general ON projects
    BEGIN SELECT RAISE(ABORT, 'Project identity is fixed'); END;
    CREATE TRIGGER projects_general_for_agent AFTER INSERT ON agents
    BEGIN
      INSERT INTO projects (id, agent_id, name, general, created_at)
      VALUES (${sqlUuid}, NEW.id, 'General', 1, ${sqlNow});
    END;
    INSERT INTO projects (id, agent_id, name, general, created_at)
      SELECT ${sqlUuid}, id, 'General', 1, ${sqlNow} FROM agents;
  `,
  ],
};

/**
 * Each main agent's sealed task board. A task belongs to one project of the
 * same agent for life; tasks are never deleted except with their agent.
 */
export const tasksSchema: Schema = {
  id: "tasks",
  dependencies: ["projects"],
  tablePrefix: "task_",
  migrations: [
    `
    CREATE TABLE task_items (
      id TEXT PRIMARY KEY NOT NULL,
      agent_id TEXT NOT NULL,
      number INTEGER NOT NULL CHECK (number > 0),
      project_id TEXT NOT NULL,
      title TEXT NOT NULL CHECK (length(trim(title)) BETWEEN 1 AND 200),
      description TEXT NOT NULL,
      status TEXT NOT NULL
        CHECK (status IN ('idea', 'todo', 'in_progress', 'done', 'wont_do')),
      priority TEXT NOT NULL CHECK (priority IN ('high', 'medium', 'low')),
      reporter TEXT NOT NULL,
      links TEXT NOT NULL CHECK (json_valid(links)),
      origin_chat_id TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      closed_at INTEGER,
      closed_from TEXT,
      due_at INTEGER,
      paused_ms INTEGER,
      archived_at INTEGER,
      CHECK ((status IN ('done', 'wont_do')) = (closed_at IS NOT NULL)),
      UNIQUE (agent_id, number),
      FOREIGN KEY (project_id, agent_id) REFERENCES projects(id, agent_id) ON DELETE CASCADE
    ) STRICT;
    CREATE INDEX task_items_project ON task_items(project_id);
    CREATE INDEX task_items_due ON task_items(due_at)
      WHERE due_at IS NOT NULL AND archived_at IS NULL;
    CREATE TRIGGER task_items_fixed
    BEFORE UPDATE OF id, agent_id, number, project_id, reporter ON task_items
    BEGIN SELECT RAISE(ABORT, 'A task keeps its owner and project'); END;
    CREATE TRIGGER task_items_no_delete BEFORE DELETE ON task_items
    WHEN NOT EXISTS (SELECT 1 FROM agent_deletions WHERE agent_id = OLD.agent_id)
    BEGIN SELECT RAISE(ABORT, 'Tasks cannot be deleted'); END;
    CREATE TABLE task_comments (
      id TEXT PRIMARY KEY NOT NULL,
      task_id TEXT NOT NULL REFERENCES task_items(id) ON DELETE CASCADE,
      author TEXT NOT NULL,
      kind TEXT NOT NULL CHECK (kind IN ('comment', 'wont_do_reason')),
      body TEXT NOT NULL CHECK (length(trim(body)) > 0),
      created_at INTEGER NOT NULL
    ) STRICT;
    CREATE INDEX task_comments_task ON task_comments(task_id);
  `,
    // Status history: one row per status change, with who made it and the
    // reason when one was given. Additive; older changes have no rows.
    `
    CREATE TABLE task_status_changes (
      id TEXT PRIMARY KEY NOT NULL,
      task_id TEXT NOT NULL REFERENCES task_items(id) ON DELETE CASCADE,
      from_status TEXT NOT NULL
        CHECK (from_status IN ('idea', 'todo', 'in_progress', 'done', 'wont_do')),
      to_status TEXT NOT NULL
        CHECK (to_status IN ('idea', 'todo', 'in_progress', 'done', 'wont_do')),
      actor TEXT NOT NULL,
      reason TEXT,
      created_at INTEGER NOT NULL
    ) STRICT;
    CREATE INDEX task_status_changes_task ON task_status_changes(task_id);
  `,
    // A change sequence, independent of the clock: every insert, edit and
    // comment moves the task to the next number. The memory engine's recall
    // index follows the board by it (task.feed). Additive; existing tasks
    // are numbered once in table order.
    `
    ALTER TABLE task_items ADD COLUMN change_seq INTEGER;
    UPDATE task_items SET change_seq = rowid;
    CREATE INDEX task_items_change ON task_items(agent_id, change_seq);
    CREATE INDEX task_items_change_max ON task_items(change_seq);
    CREATE TRIGGER task_items_change_insert AFTER INSERT ON task_items
    BEGIN
      UPDATE task_items SET change_seq =
        (SELECT coalesce(max(change_seq), 0) + 1 FROM task_items)
      WHERE id = NEW.id;
    END;
    CREATE TRIGGER task_items_change_update
    AFTER UPDATE OF title, description, status, priority, links, updated_at,
      closed_at, archived_at ON task_items
    BEGIN
      UPDATE task_items SET change_seq =
        (SELECT coalesce(max(change_seq), 0) + 1 FROM task_items)
      WHERE id = NEW.id;
    END;
    CREATE TRIGGER task_comments_change AFTER INSERT ON task_comments
    BEGIN
      UPDATE task_items SET change_seq =
        (SELECT coalesce(max(change_seq), 0) + 1 FROM task_items)
      WHERE id = NEW.task_id;
    END;
  `,
  ],
};
