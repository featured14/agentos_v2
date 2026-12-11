import { z } from "zod";
import {
  archiveChange,
  archivePage,
  archiveQuery,
  project,
  projectName,
  task,
  taskAuthor,
  taskDetail,
  taskDraft,
  taskFeed,
  taskFilters,
  taskPatch,
  taskStatus,
} from "../shared/tasks";

const agentId = z.uuid();
/** Who acts: the user (shell) or the board's agent or one of its subagents
 *  (tools). The kernel sets it, never the caller. */
const actor = taskAuthor;

/** Storage requests of the tasks module. Every one names its agent; the
 *  repository never reads or writes another agent's rows. */
export const taskRequest = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("project.list"), agentId }),
  z.strictObject({
    type: z.literal("project.create"),
    agentId,
    projectId: z.uuid(),
    name: projectName,
  }),
  z.strictObject({
    type: z.literal("project.archive"),
    agentId,
    projectId: z.uuid(),
    actor,
    changes: z.array(archiveChange).max(500),
    now: z.number().int(),
  }),
  z.strictObject({
    type: z.literal("project.restore"),
    agentId,
    projectId: z.uuid(),
    now: z.number().int(),
  }),
  z.strictObject({
    type: z.literal("task.board"),
    agentId,
    filters: taskFilters,
  }),
  z.strictObject({
    type: z.literal("task.archive"),
    agentId,
    query: archiveQuery,
  }),
  z.strictObject({
    type: z.literal("task.get"),
    agentId,
    taskId: z.uuid().optional(),
    number: z.number().int().positive().optional(),
    /** Only a task of this project (agent tools). */
    projectId: z.uuid().optional(),
  }),
  z.strictObject({
    type: z.literal("task.create"),
    agentId,
    taskId: z.uuid(),
    actor,
    reporter: taskAuthor,
    draft: taskDraft,
    status: z.enum(["idea", "todo"]),
    originChatId: z.uuid().optional(),
    now: z.number().int(),
  }),
  z.strictObject({
    type: z.literal("task.update"),
    agentId,
    taskId: z.uuid(),
    projectId: z.uuid().optional(),
    actor,
    patch: taskPatch,
    now: z.number().int(),
  }),
  z.strictObject({
    type: z.literal("task.comment"),
    agentId,
    taskId: z.uuid(),
    projectId: z.uuid().optional(),
    actor,
    body: z.string().trim().min(1).max(4000),
    now: z.number().int(),
  }),
  z.strictObject({
    type: z.literal("task.find"),
    agentId,
    projectId: z.uuid(),
    query: z.string().max(400),
    statuses: z.array(taskStatus).max(5).optional(),
    includeArchived: z.boolean(),
    limit: z.number().int().min(1).max(50),
  }),
  z.strictObject({ type: z.literal("task.archiveDue"), now: z.number().int() }),
  /** The agent's tasks changed at or after `since` (then after task
   *  `after` at that time), oldest first, with every project's state: the
   *  memory engine's recall index follows the board with it. */
  z.strictObject({
    type: z.literal("task.feed"),
    agentId,
    since: z.number().int(),
    after: z.uuid().optional(),
    limit: z.number().int().min(1).max(100),
  }),
]);
export type TaskRequest = z.infer<typeof taskRequest>;

/** A broken rule, as a reply: its message is safe to show. */
export const ruleError = z.strictObject({ error: z.string().max(300) });
export const orRule = <T extends z.ZodType>(schema: T) =>
  z.union([schema, ruleError]);

export const taskReplies = {
  "project.list": z.array(project),
  "project.create": orRule(project),
  "project.archive": orRule(z.literal(true)),
  "project.restore": orRule(z.literal(true)),
  "task.board": z.array(task),
  "task.archive": archivePage,
  "task.get": taskDetail.nullable(),
  "task.create": orRule(taskDetail),
  "task.update": orRule(taskDetail),
  "task.comment": orRule(taskDetail),
  "task.find": z.array(task),
  "task.archiveDue": z.number().int().nonnegative(),
  "task.feed": taskFeed,
} satisfies Record<TaskRequest["type"], z.ZodType>;

/** A rule the caller broke: its message is safe to show to the user or
 *  the agent. The repository replies with it instead of failing. */
export class TaskRuleError extends Error {}
