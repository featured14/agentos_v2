import { z } from "zod";

/** Board columns, in board order. */
export const taskStatuses = [
  "idea",
  "todo",
  "in_progress",
  "done",
  "wont_do",
] as const;
export const taskStatus = z.enum(taskStatuses);
export type TaskStatus = z.infer<typeof taskStatus>;
export const statusLabels: Record<TaskStatus, string> = {
  idea: "Idea",
  todo: "To Do",
  in_progress: "In Progress",
  done: "Done",
  wont_do: "Won’t Do",
};
/** Done and Won't Do archive themselves after this long. */
export const archiveAfterMs = 86_400_000;
export const isTerminal = (status: TaskStatus) =>
  status === "done" || status === "wont_do";

export const taskPriorities = ["high", "medium", "low"] as const;
export const taskPriority = z.enum(taskPriorities);
export type TaskPriority = z.infer<typeof taskPriority>;
export const priorityLabels: Record<TaskPriority, string> = {
  high: "High",
  medium: "Medium",
  low: "Low",
};

/** Who reported a task or wrote a comment: the user, the board's own agent,
 *  or a subagent working under it. */
export const taskAuthor = z.union([
  z.literal("user"),
  z.literal("agent"),
  z.string().regex(/^subagent:[A-Za-z0-9 ._-]{1,60}$/),
]);
export type TaskAuthor = z.infer<typeof taskAuthor>;

const text = (max: number) => z.string().max(max);
export const taskTitle = z.string().trim().min(1).max(200);
export const taskReason = z.string().trim().min(1).max(1000);
const link = z.string().trim().max(500);
/** Work links. Every field is optional; empty strings are dropped. */
export const taskLinks = z.strictObject({
  branch: link.optional(),
  pr: link.optional(),
  artifacts: z.array(link).max(20).optional(),
  jira: link.optional(),
});
export type TaskLinks = z.infer<typeof taskLinks>;

export const projectId = z.uuid();
export const project = z.strictObject({
  id: projectId,
  name: z.string(),
  general: z.boolean(),
  createdAt: z.number().int(),
  archivedAt: z.number().int().nullable(),
});
export type Project = z.infer<typeof project>;
export const projectName = z.string().trim().min(1).max(100);

export const chatSummary = z.strictObject({
  id: z.uuid(),
  projectId,
  title: z.string(),
  createdAt: z.number().int(),
  /** When the newest turn was sent, or the creation time. */
  lastAt: z.number().int(),
  /** Replies saved since the user last saw the chat. */
  unread: z.number().int().nonnegative(),
});
export type ChatSummary = z.infer<typeof chatSummary>;
/** A chat with its project, or null when it is not the agent's. */
export const chatInfo = z
  .strictObject({ chat: chatSummary, project })
  .nullable();
export type ChatInfo = z.infer<typeof chatInfo>;

export const taskComment = z.strictObject({
  id: z.uuid(),
  author: taskAuthor,
  kind: z.enum(["comment", "wont_do_reason"]),
  body: z.string(),
  createdAt: z.number().int(),
});
export type TaskComment = z.infer<typeof taskComment>;

/** One status change of a task, with who made it. */
export const taskStatusChange = z.strictObject({
  id: z.uuid(),
  from: taskStatus,
  to: taskStatus,
  actor: taskAuthor,
  reason: z.string().nullable(),
  createdAt: z.number().int(),
});
export type TaskStatusChange = z.infer<typeof taskStatusChange>;

export const task = z.strictObject({
  id: z.uuid(),
  /** Per-agent number agents use to name a task. */
  number: z.number().int().positive(),
  projectId,
  title: z.string(),
  description: z.string(),
  status: taskStatus,
  priority: taskPriority,
  reporter: taskAuthor,
  links: taskLinks,
  originChatId: z.uuid().nullable(),
  createdAt: z.number().int(),
  updatedAt: z.number().int(),
  /** When it entered Done or Won't Do. */
  closedAt: z.number().int().nullable(),
  /** The status it had before it was closed. */
  closedFrom: taskStatus.nullable(),
  /** When it archives itself; null while its project is archived. */
  dueAt: z.number().int().nullable(),
  archivedAt: z.number().int().nullable(),
  /** When its project was archived, if it is. */
  projectArchivedAt: z.number().int().nullable(),
  comments: z.number().int().nonnegative(),
});
export type Task = z.infer<typeof task>;
export const taskDetail = task.extend({
  thread: z.array(taskComment),
  /** Status changes, oldest first. */
  history: z.array(taskStatusChange),
});
export type TaskDetail = z.infer<typeof taskDetail>;

/** A page of an agent's changed tasks for the recall index (oldest change
 *  first), with the state of every project of the agent. */
export const taskFeed = z.strictObject({
  projects: z.array(z.strictObject({ id: projectId, archived: z.boolean() })),
  tasks: z.array(taskDetail),
  /** The change number of the page's last task, where the next page
   *  starts; the request's own when the page is empty. */
  cursor: z.number().int().nonnegative(),
});
export type TaskFeed = z.infer<typeof taskFeed>;

/** Filters shared by the board and the archive. */
export const taskFilters = z.strictObject({
  query: text(200).optional(),
  projectId: projectId.optional(),
  reporter: taskAuthor.optional(),
  priority: taskPriority.optional(),
});
export type TaskFilters = z.infer<typeof taskFilters>;
export const archivePageSize = 20;
export const archiveQuery = taskFilters.extend({
  statuses: z.array(taskStatus).max(5),
  archivedProjects: z.boolean(),
  page: z.number().int().min(1).max(10_000),
});
export type ArchiveQuery = z.infer<typeof archiveQuery>;
export const defaultArchiveStatuses: TaskStatus[] = [
  "idea",
  "todo",
  "in_progress",
];
export const archivePage = z.strictObject({
  tasks: z.array(task),
  total: z.number().int().nonnegative(),
});
export type ArchivePage = z.infer<typeof archivePage>;

/** A user's new task: always an Idea. */
export const taskDraft = z.strictObject({
  projectId,
  title: taskTitle,
  description: text(8000),
  priority: taskPriority,
  links: taskLinks,
});
export type TaskDraft = z.infer<typeof taskDraft>;
/** Edits the user or an agent may make. Project and reporter never change.
 *  An archived task (in an active project) takes only a status change from
 *  the user. */
export const taskPatch = z
  .strictObject({
    title: taskTitle,
    description: text(8000),
    priority: taskPriority,
    links: taskLinks,
    status: taskStatus,
    /** Required when the status becomes Won't Do; kept in the status
     *  history with any status change. */
    reason: taskReason,
  })
  .partial();
export type TaskPatch = z.infer<typeof taskPatch>;

/** One task's status change in the archive-project dialog. `from` is the
 *  status the dialog showed, so a task changed meanwhile is not overwritten. */
export const archiveChange = z.strictObject({
  taskId: z.uuid(),
  from: taskStatus,
  to: z.enum(["done", "wont_do"]),
  reason: taskReason.optional(),
});
export type ArchiveChange = z.infer<typeof archiveChange>;

/** Shell requests of the Tasks and Projects views. The kernel binds them to
 *  the user; agents use their own tools. */
export const workRequest = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("projects"), agentId: z.uuid() }),
  z.strictObject({
    kind: z.literal("projectCreate"),
    agentId: z.uuid(),
    name: projectName,
  }),
  z.strictObject({
    kind: z.literal("projectArchive"),
    agentId: z.uuid(),
    projectId,
    changes: z.array(archiveChange).max(500),
  }),
  z.strictObject({
    kind: z.literal("projectRestore"),
    agentId: z.uuid(),
    projectId,
  }),
  z.strictObject({ kind: z.literal("chats"), agentId: z.uuid() }),
  z.strictObject({
    kind: z.literal("turnChat"),
    agentId: z.uuid(),
    turnId: z.uuid(),
  }),
  z.strictObject({
    kind: z.literal("chatCreate"),
    agentId: z.uuid(),
    projectId,
    title: z.string().trim().max(120).optional(),
  }),
  z.strictObject({
    kind: z.literal("chatRename"),
    agentId: z.uuid(),
    chatId: z.uuid(),
    title: z.string().trim().min(1).max(120),
  }),
  /** Removes a chat the user left without sending a message. */
  z.strictObject({
    kind: z.literal("chatDiscard"),
    agentId: z.uuid(),
    chatId: z.uuid(),
  }),
  /** The user saw the chat's replies. */
  z.strictObject({
    kind: z.literal("chatRead"),
    agentId: z.uuid(),
    chatId: z.uuid(),
    after: z.number().int().nonnegative().optional(),
  }),
  /** Unread replies in the agent's active projects. */
  z.strictObject({ kind: z.literal("unread"), agentId: z.uuid() }),
  z.strictObject({
    kind: z.literal("board"),
    agentId: z.uuid(),
    filters: taskFilters,
  }),
  z.strictObject({
    kind: z.literal("archive"),
    agentId: z.uuid(),
    query: archiveQuery,
  }),
  z.strictObject({
    kind: z.literal("task"),
    agentId: z.uuid(),
    taskId: z.uuid(),
  }),
  z.strictObject({
    kind: z.literal("taskCreate"),
    agentId: z.uuid(),
    draft: taskDraft,
  }),
  z.strictObject({
    kind: z.literal("taskUpdate"),
    agentId: z.uuid(),
    taskId: z.uuid(),
    patch: taskPatch,
  }),
  z.strictObject({
    kind: z.literal("taskComment"),
    agentId: z.uuid(),
    taskId: z.uuid(),
    body: z.string().trim().min(1).max(4000),
  }),
]);
export type WorkRequest = z.infer<typeof workRequest>;
export type WorkResponse = {
  projects: Project[];
  projectCreate: Project;
  projectArchive: true;
  projectRestore: true;
  chats: ChatSummary[];
  turnChat: string | null;
  chatCreate: ChatSummary;
  chatRename: boolean;
  chatDiscard: boolean;
  chatRead: boolean;
  unread: number;
  board: Task[];
  archive: ArchivePage;
  task: TaskDetail | null;
  taskCreate: TaskDetail;
  taskUpdate: TaskDetail;
  taskComment: TaskDetail;
};
/** A failed work request: the message is safe to show. */
export type WorkResult<K extends WorkRequest["kind"]> =
  { ok: true; value: WorkResponse[K] } | { ok: false; error: string };
