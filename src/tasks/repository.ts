import { randomUUID } from "node:crypto";
import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import {
  archiveAfterMs,
  archivePageSize,
  isTerminal,
  task as taskSchema,
  taskComment,
  taskLinks,
  taskStatusChange,
  type Project,
  type Task,
  type TaskAuthor,
  type TaskFilters,
  type TaskLinks,
  type TaskStatus,
} from "../shared/tasks";
import { transaction } from "../storage/migrations";
import { TaskRuleError, type TaskRequest } from "./storage";

type Row = Record<string, SQLInputValue>;

const selectTasks = `SELECT t.*, p.archived_at AS project_archived_at,
  (SELECT count(*) FROM task_comments AS c WHERE c.task_id = t.id) AS comment_count
  FROM task_items AS t JOIN projects AS p ON p.id = t.project_id`;
const priorityRank = `CASE t.priority WHEN 'high' THEN 0 WHEN 'medium' THEN 1 ELSE 2 END`;
/** Everything a task search matches: title, description, links and comments. */
const haystack = `lower(t.title || ' ' || t.description || ' ' || t.links || ' ' ||
  coalesce((SELECT group_concat(c.body, ' ') FROM task_comments AS c WHERE c.task_id = t.id), ''))`;

/** Drops empty link fields, so a blank form field stores nothing. */
export function cleanLinks(links: TaskLinks): TaskLinks {
  const artifacts = links.artifacts?.filter(Boolean);
  return taskLinks.parse({
    ...(links.branch && { branch: links.branch }),
    ...(links.pr && { pr: links.pr }),
    ...(artifacts?.length && { artifacts }),
    ...(links.jira && { jira: links.jira }),
  });
}

function readTask(row: Row): Task {
  return taskSchema.parse({
    id: row.id,
    number: row.number,
    projectId: row.project_id,
    title: row.title,
    description: row.description,
    status: row.status,
    priority: row.priority,
    reporter: row.reporter,
    links: JSON.parse(String(row.links)),
    originChatId: row.origin_chat_id ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    closedAt: row.closed_at ?? null,
    closedFrom: row.closed_from ?? null,
    dueAt: row.due_at ?? null,
    archivedAt: row.archived_at ?? null,
    projectArchivedAt: row.project_archived_at ?? null,
    comments: row.comment_count,
  });
}

function readProject(row: Row): Project {
  return {
    id: String(row.id),
    name: String(row.name),
    general: row.general === 1,
    createdAt: Number(row.created_at),
    archivedAt: row.archived_at === null ? null : Number(row.archived_at),
  };
}

/** SQL conditions and values for the shared filters. Search terms must all
 *  appear (case-insensitive) in the title, description, links or comments. */
function filterSql(filters: TaskFilters) {
  const where: string[] = [];
  const values: SQLInputValue[] = [];
  if (filters.projectId) {
    where.push("t.project_id = ?");
    values.push(filters.projectId);
  }
  if (filters.reporter) {
    where.push("t.reporter = ?");
    values.push(filters.reporter);
  }
  if (filters.priority) {
    where.push("t.priority = ?");
    values.push(filters.priority);
  }
  for (const term of (filters.query ?? "")
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 12)) {
    where.push(`instr(${haystack}, ?) > 0`);
    values.push(term);
  }
  return { where, values };
}

/**
 * Whether `actor` may move a task from `from` to `to`. The user moves any
 * task to any status. For agents, new work starts as an Idea that only
 * becomes To Do (or Won't Do) once its scope is confirmed; a task closed
 * straight from Idea reopens only as an Idea, others never return to Idea.
 */
export function transitionError(
  from: TaskStatus,
  to: TaskStatus,
  actor: TaskAuthor,
  closedFrom: TaskStatus | null,
): string | undefined {
  if (from === to || actor === "user") return;
  if (isTerminal(from) && !isTerminal(to)) {
    if (closedFrom === "idea" ? to !== "idea" : to === "idea")
      return closedFrom === "idea"
        ? "This task was closed as an Idea. Reopen it as an Idea."
        : "A task that left Idea does not return to Idea.";
    return;
  }
  if (to === "idea") return "A task that left Idea does not return to Idea.";
  // Confirmed scope comes first: an Idea becomes To Do (or Won't Do), never
  // In Progress or Done directly. Archiving a project may still close it.
  if (from === "idea" && to !== "todo" && to !== "wont_do")
    return "Promote the Idea to To Do once its scope is confirmed, then move it on.";
  return;
}

export function taskRepository(db: DatabaseSync) {
  const getProject = db.prepare(
    "SELECT * FROM projects WHERE id = ? AND agent_id = ?",
  );
  const comments = db.prepare(
    // Write order, which the clock may not follow: the newest Won't Do
    // reason is the one written last.
    "SELECT * FROM task_comments WHERE task_id = ? ORDER BY rowid",
  );
  const insertComment = db.prepare(
    "INSERT INTO task_comments (id, task_id, author, kind, body, created_at) VALUES (?, ?, ?, ?, ?, ?)",
  );
  const history = db.prepare(
    "SELECT * FROM task_status_changes WHERE task_id = ? ORDER BY created_at, rowid",
  );
  const insertChange = db.prepare(
    `INSERT INTO task_status_changes (id, task_id, from_status, to_status, actor, reason, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)`,
  );

  function oneTask(agentId: string, taskId: string) {
    const row = db
      .prepare(`${selectTasks} WHERE t.agent_id = ? AND t.id = ?`)
      .get(agentId, taskId);
    return row ? readTask(row) : null;
  }

  function detail(agentId: string, taskId: string) {
    const found = oneTask(agentId, taskId);
    if (!found) return null;
    return {
      ...found,
      thread: comments.all(taskId).map((row) =>
        taskComment.parse({
          id: row.id,
          author: row.author,
          kind: row.kind,
          body: row.body,
          createdAt: row.created_at,
        }),
      ),
      history: history.all(taskId).map((row) =>
        taskStatusChange.parse({
          id: row.id,
          from: row.from_status,
          to: row.to_status,
          actor: row.actor,
          reason: row.reason ?? null,
          createdAt: row.created_at,
        }),
      ),
    };
  }

  /** The task, writable by this caller: the agent's, in `projectId` when a
   *  tool names one, and neither archived nor in an archived project. The
   *  user may still change the status of an archived task (`statusOnly`). */
  function writable(
    agentId: string,
    taskId: string,
    projectId?: string,
    statusOnly = false,
  ) {
    const found = oneTask(agentId, taskId);
    if (!found || (projectId && found.projectId !== projectId))
      throw new TaskRuleError("Task not found.");
    if (found.projectArchivedAt !== null)
      throw new TaskRuleError(
        "Tasks of an archived project are read-only. Restore the project first.",
      );
    if (found.archivedAt !== null && !statusOnly)
      throw new TaskRuleError("Archived tasks are read-only.");
    return found;
  }

  function comment(
    taskId: string,
    author: TaskAuthor,
    kind: "comment" | "wont_do_reason",
    body: string,
    now: number,
  ) {
    insertComment.run(randomUUID(), taskId, author, kind, body, now);
  }

  /** Writes a status change and records it in the history. Closing starts
   *  the 24-hour timer (from now), reopening clears it. An archived task
   *  leaves the archive when it reopens and stays archived when it moves
   *  between Done and Won't Do. */
  function setStatus(
    current: Task,
    to: TaskStatus,
    now: number,
    actor: TaskAuthor,
    reason?: string,
  ) {
    if (current.status === to) return;
    const closing = isTerminal(to);
    const archived = closing ? current.archivedAt : null;
    db.prepare(
      `UPDATE task_items SET status = ?, closed_at = ?, closed_from = ?,
        due_at = ?, paused_ms = NULL, archived_at = ?, updated_at = ? WHERE id = ?`,
    ).run(
      to,
      closing ? now : null,
      closing
        ? isTerminal(current.status)
          ? current.closedFrom
          : current.status
        : null,
      closing && archived === null ? now + archiveAfterMs : null,
      archived,
      now,
      current.id,
    );
    insertChange.run(
      randomUUID(),
      current.id,
      current.status,
      to,
      actor,
      reason ?? null,
      now,
    );
  }

  function activeProject(agentId: string, projectId: string) {
    const row = getProject.get(projectId, agentId);
    if (!row || row.archived_at !== null)
      throw new TaskRuleError("Choose an active project of this agent.");
    return readProject(row);
  }

  function handle(request: TaskRequest) {
    switch (request.type) {
      case "project.list":
        return db
          .prepare(
            "SELECT * FROM projects WHERE agent_id = ? ORDER BY general DESC, lower(name), created_at",
          )
          .all(request.agentId)
          .map(readProject);
      case "project.create": {
        const { agentId, projectId, name } = request;
        const clean = name.trim();
        if (
          db
            .prepare(
              "SELECT 1 FROM projects WHERE agent_id = ? AND lower(trim(name)) = lower(?)",
            )
            .get(agentId, clean)
        )
          throw new TaskRuleError("A project with this name already exists.");
        db.prepare(
          "INSERT INTO projects (id, agent_id, name, general, created_at) VALUES (?, ?, ?, 0, ?)",
        ).run(projectId, agentId, clean, Date.now());
        return readProject(getProject.get(projectId, agentId)!);
      }
      case "project.archive": {
        const { agentId, projectId, changes, actor, now } = request;
        return transaction(db, () => {
          const row = getProject.get(projectId, agentId);
          if (!row) throw new TaskRuleError("Project not found.");
          if (row.general === 1)
            throw new TaskRuleError(
              "General is permanent and cannot be archived.",
            );
          if (row.archived_at !== null)
            throw new TaskRuleError("This project is already archived.");
          // Only the tasks the user changed; the others keep their status.
          for (const change of changes) {
            const current = oneTask(agentId, change.taskId);
            if (
              !current ||
              current.projectId !== projectId ||
              current.archivedAt !== null
            )
              throw new TaskRuleError("Task not found in this project.");
            if (current.status !== change.from)
              throw new TaskRuleError(
                "A task changed while the dialog was open. Review the tasks and try again.",
              );
            setStatus(current, change.to, now, actor, change.reason);
            if (change.to === "wont_do" && change.reason)
              comment(current.id, actor, "wont_do_reason", change.reason, now);
          }
          // Done and Won't Do timers pause with the project.
          db.prepare(
            `UPDATE task_items SET paused_ms = max(0, due_at - ?), due_at = NULL
            WHERE project_id = ? AND due_at IS NOT NULL AND archived_at IS NULL`,
          ).run(now, projectId);
          db.prepare("UPDATE projects SET archived_at = ? WHERE id = ?").run(
            now,
            projectId,
          );
          return true as const;
        });
      }
      case "project.restore": {
        const { agentId, projectId, now } = request;
        return transaction(db, () => {
          const row = getProject.get(projectId, agentId);
          if (!row) throw new TaskRuleError("Project not found.");
          if (row.archived_at === null)
            throw new TaskRuleError("This project is not archived.");
          db.prepare(
            `UPDATE task_items SET due_at = ? + paused_ms, paused_ms = NULL
            WHERE project_id = ? AND paused_ms IS NOT NULL`,
          ).run(now, projectId);
          db.prepare("UPDATE projects SET archived_at = NULL WHERE id = ?").run(
            projectId,
          );
          return true as const;
        });
      }
      case "task.board": {
        const { where, values } = filterSql(request.filters);
        return db
          .prepare(
            `${selectTasks} WHERE t.agent_id = ? AND t.archived_at IS NULL AND p.archived_at IS NULL
            ${where.map((sql) => "AND " + sql).join(" ")}
            ORDER BY ${priorityRank}, t.updated_at DESC LIMIT 2000`,
          )
          .all(request.agentId, ...values)
          .map(readTask);
      }
      case "task.archive": {
        const { query } = request;
        const { where, values } = filterSql(query);
        // Archived projects (when shown) and tasks archived after 24 hours
        // in active projects, of the selected statuses. Filters apply before
        // paging.
        const scope = `FROM task_items AS t JOIN projects AS p ON p.id = t.project_id
          WHERE t.agent_id = ?
          AND t.status IN (SELECT value FROM json_each(?))
          AND ((p.archived_at IS NOT NULL AND ?) OR (p.archived_at IS NULL AND t.archived_at IS NOT NULL))
          ${where.map((sql) => "AND " + sql).join(" ")}`;
        const args = [
          request.agentId,
          JSON.stringify(query.statuses),
          query.archivedProjects ? 1 : 0,
          ...values,
        ];
        const total = Number(
          db.prepare(`SELECT count(*) AS n ${scope}`).get(...args)?.n ?? 0,
        );
        const tasks = db
          .prepare(
            `SELECT t.*, p.archived_at AS project_archived_at,
            (SELECT count(*) FROM task_comments AS c WHERE c.task_id = t.id) AS comment_count
            ${scope}
            ORDER BY coalesce(t.archived_at, p.archived_at) DESC, t.number DESC
            LIMIT ? OFFSET ?`,
          )
          .all(...args, archivePageSize, (query.page - 1) * archivePageSize)
          .map(readTask);
        return { tasks, total };
      }
      case "task.get": {
        const { agentId, taskId, number, projectId } = request;
        const row = taskId
          ? db
              .prepare(
                "SELECT id FROM task_items WHERE agent_id = ? AND id = ?",
              )
              .get(agentId, taskId)
          : number
            ? db
                .prepare(
                  "SELECT id FROM task_items WHERE agent_id = ? AND number = ?",
                )
                .get(agentId, number)
            : undefined;
        const found = row ? detail(agentId, String(row.id)) : null;
        return found && (!projectId || found.projectId === projectId)
          ? found
          : null;
      }
      case "task.create": {
        const { agentId, taskId, draft, status, actor, reporter, now } =
          request;
        return transaction(db, () => {
          activeProject(agentId, draft.projectId);
          if (status !== "idea" && actor === "user")
            throw new TaskRuleError("New work starts as an Idea.");
          if (
            request.originChatId &&
            !db
              .prepare(
                "SELECT 1 FROM runtime_chats WHERE id = ? AND agent_id = ? AND project_id = ?",
              )
              .get(request.originChatId, agentId, draft.projectId)
          )
            throw new TaskRuleError("Chat not found in this project.");
          const number =
            Number(
              db
                .prepare(
                  "SELECT max(number) AS n FROM task_items WHERE agent_id = ?",
                )
                .get(agentId)?.n ?? 0,
            ) + 1;
          db.prepare(
            `INSERT INTO task_items (id, agent_id, number, project_id, title, description,
              status, priority, reporter, links, origin_chat_id, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          ).run(
            taskId,
            agentId,
            number,
            draft.projectId,
            draft.title.trim(),
            draft.description.trim(),
            status,
            draft.priority,
            reporter,
            JSON.stringify(cleanLinks(draft.links)),
            request.originChatId ?? null,
            now,
            now,
          );
          return detail(agentId, taskId)!;
        });
      }
      case "task.update": {
        const { agentId, taskId, projectId, patch, actor, now } = request;
        return transaction(db, () => {
          const { status, reason } = patch;
          const statusOnly =
            actor === "user" &&
            status !== undefined &&
            Object.keys(patch).every(
              (key) => key === "status" || key === "reason",
            );
          const current = writable(agentId, taskId, projectId, statusOnly);
          if (status && status !== current.status) {
            const error = transitionError(
              current.status,
              status,
              actor,
              current.closedFrom,
            );
            if (error) throw new TaskRuleError(error);
            if (status === "wont_do" && !reason)
              throw new TaskRuleError("Give a short reason for Won’t Do.");
          }
          const fields: [string, SQLInputValue][] = [];
          if (patch.title !== undefined) fields.push(["title", patch.title]);
          if (patch.description !== undefined)
            fields.push(["description", patch.description.trim()]);
          if (patch.priority !== undefined)
            fields.push(["priority", patch.priority]);
          if (patch.links !== undefined)
            fields.push(["links", JSON.stringify(cleanLinks(patch.links))]);
          if (fields.length)
            db.prepare(
              `UPDATE task_items SET ${fields.map(([name]) => name + " = ?").join(", ")}, updated_at = ? WHERE id = ?`,
            ).run(...fields.map(([, value]) => value), now, taskId);
          if (status && status !== current.status) {
            setStatus(current, status, now, actor, reason);
            // The reason is stored with the change, attributed to its author.
            if (status === "wont_do" && reason)
              comment(taskId, actor, "wont_do_reason", reason, now);
          }
          return detail(agentId, taskId)!;
        });
      }
      case "task.comment": {
        const { agentId, taskId, projectId, actor, body, now } = request;
        return transaction(db, () => {
          writable(agentId, taskId, projectId);
          comment(taskId, actor, "comment", body, now);
          db.prepare("UPDATE task_items SET updated_at = ? WHERE id = ?").run(
            now,
            taskId,
          );
          return detail(agentId, taskId)!;
        });
      }
      case "task.find": {
        const { agentId, projectId, query, statuses, includeArchived, limit } =
          request;
        const { where, values } = filterSql({ query, projectId });
        return db
          .prepare(
            `${selectTasks} WHERE t.agent_id = ?
            ${statuses ? "AND t.status IN (SELECT value FROM json_each(?))" : ""}
            ${includeArchived ? "" : "AND t.archived_at IS NULL"}
            ${where.map((sql) => "AND " + sql).join(" ")}
            ORDER BY t.archived_at IS NOT NULL, ${priorityRank}, t.updated_at DESC LIMIT ?`,
          )
          .all(
            agentId,
            ...(statuses ? [JSON.stringify(statuses)] : []),
            ...values,
            limit,
          )
          .map(readTask);
      }
      case "task.archiveDue":
        // Catches up after sleep: everything already due archives at once,
        // dated when it was due.
        return Number(
          db
            .prepare(
              `UPDATE task_items SET archived_at = due_at, due_at = NULL
              WHERE due_at IS NOT NULL AND due_at <= ? AND archived_at IS NULL`,
            )
            .run(request.now).changes,
        );
      case "task.feed": {
        const { agentId, after, limit } = request;
        const rows = db
          .prepare(
            `SELECT id, change_seq FROM task_items
            WHERE agent_id = ? AND change_seq > ?
            ORDER BY change_seq LIMIT ?`,
          )
          .all(agentId, after, limit);
        return {
          projects: db
            .prepare("SELECT id, archived_at FROM projects WHERE agent_id = ?")
            .all(agentId)
            .map((row) => ({
              id: String(row.id),
              archived: row.archived_at !== null,
            })),
          tasks: rows.map((row) => detail(agentId, String(row.id))!),
          cursor: Number(rows.at(-1)?.change_seq ?? after),
        };
      }
    }
  }

  return (request: TaskRequest) => {
    try {
      return handle(request);
    } catch (error) {
      if (error instanceof TaskRuleError) return { error: error.message };
      throw error;
    }
  };
}
