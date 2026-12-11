import { z } from "zod";
import {
  statusLabels,
  taskLinks,
  taskPriority,
  taskReason,
  taskStatus,
  taskTitle,
  type Task,
  type TaskDetail,
} from "../shared/tasks";
import { defineTool, type ToolSpec } from "../tools/catalogue";

const number = z.number().int().positive();
const description = z.string().max(8000);

/** A board operation an agent host asks the kernel for. It never names a
 *  project or an agent: the kernel derives both from the turn's chat. */
export const taskOp = z.discriminatedUnion("op", [
  z.strictObject({
    op: z.literal("list"),
    statuses: z.array(taskStatus).max(5).optional(),
    query: z.string().max(400).optional(),
    includeArchived: z.boolean(),
    limit: z.number().int().min(1).max(50),
  }),
  z.strictObject({ op: z.literal("get"), number }),
  z.strictObject({
    op: z.literal("create"),
    title: taskTitle,
    description,
    priority: taskPriority,
    status: z.enum(["idea", "todo"]),
    reporter: z.enum(["user", "agent"]),
    links: taskLinks,
  }),
  z.strictObject({
    op: z.literal("update"),
    number,
    patch: z
      .strictObject({
        title: taskTitle,
        description,
        priority: taskPriority,
        status: taskStatus,
        reason: taskReason,
        links: taskLinks,
      })
      .partial(),
  }),
  z.strictObject({
    op: z.literal("comment"),
    number,
    body: z.string().trim().min(1).max(4000),
  }),
]);
export type TaskOp = z.infer<typeof taskOp>;

/** A task as an agent reads it. */
export function agentView(value: Task | TaskDetail, full = false) {
  return {
    number: value.number,
    title: value.title,
    status: value.status,
    priority: value.priority,
    reporter: value.reporter,
    description: full
      ? value.description
      : value.description.length > 280
        ? value.description.slice(0, 279) + "…"
        : value.description,
    links: value.links,
    comments: value.comments,
    archived: value.archivedAt !== null || value.projectArchivedAt !== null,
    ...("thread" in value &&
      full && {
        thread: value.thread.map(({ author, kind, body, createdAt }) => ({
          author,
          ...(kind === "wont_do_reason" && { kind: "won't do reason" }),
          body,
          at: new Date(createdAt).toISOString(),
        })),
      }),
  };
}

const statusList = Object.entries(statusLabels)
  .map(([id, label]) => `${id} (${label})`)
  .join(", ");

/** The `tasks` family: the agent's own board, limited to the project of the
 *  chat the turn runs in. Served by the kernel through `run`. */
export function taskTools(run: (op: TaskOp) => Promise<unknown>): ToolSpec[] {
  const base = {
    family: "tasks",
    kind: "system" as const,
    core: true,
    hot: false,
    // Board writes act for the user; untrusted turns get no board access.
    origins: ["user", "system"] as const,
  };
  return [
    defineTool({
      ...base,
      name: "task_list",
      description: `List tasks on your board in this chat's project, highest priority first. Statuses: ${statusList}. Archived tasks are left out unless include_archived is true.`,
      preferOver: ["keeping a TODO list in a file"],
      input: z.strictObject({
        status: z.array(taskStatus).max(5).optional(),
        include_archived: z.boolean().optional(),
        limit: z.number().int().min(1).max(50).optional(),
      }),
      run: ({ status, include_archived, limit }) =>
        run({
          op: "list",
          ...(status && { statuses: status }),
          includeArchived: include_archived ?? false,
          limit: limit ?? 30,
        }),
    }),
    defineTool({
      ...base,
      name: "task_search",
      description:
        "Search tasks and their comments in this chat's project, including archived Done and Won't Do tasks and the reasons ideas were rejected. Use it before proposing work that may already exist or was decided against.",
      input: z.strictObject({
        query: z.string().trim().min(1).max(400),
        include_archived: z.boolean().optional(),
        limit: z.number().int().min(1).max(20).optional(),
      }),
      run: ({ query, include_archived, limit }) =>
        run({
          op: "list",
          query,
          includeArchived: include_archived ?? true,
          limit: limit ?? 10,
        }),
    }),
    defineTool({
      ...base,
      name: "task_get",
      description:
        "Read one task of this chat's project by number, with its description, links and comments.",
      input: z.strictObject({ number }),
      run: ({ number }) => run({ op: "get", number }),
    }),
    defineTool({
      ...base,
      name: "task_create",
      description:
        "Add a task to this chat's project. Work the user raises starts as an idea; use status todo only after you confirmed its details and scope with the user. reported_by is user when the user asked for it.",
      input: z.strictObject({
        title: taskTitle,
        description: description.optional(),
        priority: taskPriority.optional(),
        status: z.enum(["idea", "todo"]).optional(),
        reported_by: z.enum(["user", "agent"]).optional(),
        links: taskLinks.optional(),
      }),
      run: (input) =>
        run({
          op: "create",
          title: input.title,
          description: input.description ?? "",
          priority: input.priority ?? "medium",
          status: input.status ?? "idea",
          reporter: input.reported_by ?? "user",
          links: input.links ?? {},
        }),
    }),
    defineTool({
      ...base,
      name: "task_update",
      description:
        "Change a task of this chat's project: title, description, priority, links or status. Promote an idea to todo only after confirming its scope. Moving to wont_do needs a short reason, saved as a comment. A task never changes project.",
      input: z.strictObject({
        number,
        title: taskTitle.optional(),
        description: description.optional(),
        priority: taskPriority.optional(),
        status: taskStatus.optional(),
        reason: taskReason.optional(),
        links: taskLinks.optional(),
      }),
      run: ({ number, ...patch }) => run({ op: "update", number, patch }),
    }),
    defineTool({
      ...base,
      name: "task_comment",
      description:
        "Add a comment to a task of this chat's project: findings, decisions or progress notes.",
      input: z.strictObject({
        number,
        body: z.string().trim().min(1).max(4000),
      }),
      run: ({ number, body }) => run({ op: "comment", number, body }),
    }),
  ];
}
