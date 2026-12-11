import { randomUUID } from "node:crypto";
import { ipcMain, type WebContents } from "electron";
import { channels } from "../shared/shell";
import {
  workRequest,
  type WorkRequest,
  type WorkResponse,
  type WorkResult,
} from "../shared/tasks";
import type { loadStorage } from "../storage/module";
import type { shellAuthorization } from "./agent-ipc";

type Storage = Pick<
  ReturnType<typeof loadStorage>,
  "registry" | "chats" | "tasks"
>;

const unavailable = "This change could not be saved. Try again.";

/**
 * The Tasks and Projects views: the user's board and project actions for
 * one agent at a time. The user is the actor; agents use their own tools
 * (src/tasks/tools.ts). Rule failures come back as messages to show.
 */
export function installWorkIpc(
  authorize: ReturnType<typeof shellAuthorization>,
  storage: Storage,
  ready: () => boolean,
  sender?: WebContents,
  hooks: {
    /** Whether a message is being sent in the chat or its turn runs. */
    chatBusy?(agentId: string, chatId: string): boolean;
    /** The user renamed a chat. */
    renamed?(chatId: string): void;
    /** A project was archived or restored. */
    projectsChanged?(agentId: string): void;
  } = {},
) {
  /** Tells the window an agent's board or projects changed. */
  function changed(agentId: string) {
    if (sender && !sender.isDestroyed())
      sender.send(channels.tasksChanged, agentId);
  }

  async function run(request: WorkRequest): Promise<unknown> {
    const { agentId } = request;
    const now = Date.now();
    switch (request.kind) {
      case "projects":
        return storage.tasks({ type: "project.list", agentId });
      case "projectCreate":
        return storage.tasks({
          type: "project.create",
          agentId,
          projectId: randomUUID(),
          name: request.name,
        });
      case "projectArchive":
        return storage.tasks({
          type: "project.archive",
          agentId,
          projectId: request.projectId,
          actor: "user",
          changes: request.changes,
          now,
        });
      case "projectRestore":
        return storage.tasks({
          type: "project.restore",
          agentId,
          projectId: request.projectId,
          now,
        });
      case "chats":
        return storage.chats.list(agentId);
      case "turnChat":
        return storage.chats.ofTurn(agentId, request.turnId);
      case "chatCreate":
        return storage.chats.create(
          agentId,
          randomUUID(),
          request.projectId,
          request.title ?? "",
        );
      case "chatRename":
        // Before the write: a pending automatic title must not replace it.
        hooks.renamed?.(request.chatId);
        return storage.chats.rename(agentId, request.chatId, request.title);
      case "chatDiscard":
        // Never while its first message is on its way. The check and the
        // storage request run without an await between them, so a send
        // that arrives later finds the chat gone.
        if (hooks.chatBusy?.(agentId, request.chatId)) return false;
        return storage.chats.discard(agentId, request.chatId);
      case "chatRead":
        return storage.chats.read(agentId, request.chatId, request.after);
      case "unread":
        return storage.chats.unread(agentId);
      case "board":
        return storage.tasks({
          type: "task.board",
          agentId,
          filters: request.filters,
        });
      case "archive":
        return storage.tasks({
          type: "task.archive",
          agentId,
          query: request.query,
        });
      case "task":
        return storage.tasks({
          type: "task.get",
          agentId,
          taskId: request.taskId,
        });
      case "taskCreate":
        // The user's new work is always an Idea.
        return storage.tasks({
          type: "task.create",
          agentId,
          taskId: randomUUID(),
          actor: "user",
          reporter: "user",
          status: "idea",
          draft: request.draft,
          now,
        });
      case "taskUpdate":
        return storage.tasks({
          type: "task.update",
          agentId,
          taskId: request.taskId,
          actor: "user",
          patch: request.patch,
          now,
        });
      case "taskComment":
        return storage.tasks({
          type: "task.comment",
          agentId,
          taskId: request.taskId,
          actor: "user",
          body: request.body,
          now,
        });
    }
  }

  const reads = new Set<WorkRequest["kind"]>([
    "projects",
    "chats",
    "turnChat",
    "unread",
    "board",
    "archive",
    "task",
  ]);
  ipcMain.handle(
    channels.work,
    async (event, ...args: unknown[]): Promise<WorkResult<"projects">> => {
      authorize(event, args, 1);
      const parsed = workRequest.safeParse(args[0]);
      if (!parsed.success) return { ok: false, error: "Invalid request." };
      const request = parsed.data;
      if (!ready()) return { ok: false, error: unavailable };
      try {
        // Main agents only: each has its own sealed board.
        const entry = await storage.registry.get(request.agentId);
        if (entry?.revision?.definition.kind !== "main")
          return { ok: false, error: "Agent not found." };
        const value = await run(request);
        if (value && typeof value === "object" && "error" in value)
          return { ok: false, error: String(value.error) };
        if (
          !reads.has(request.kind) &&
          !(request.kind === "chatRead" && value === false)
        )
          changed(request.agentId);
        if (
          request.kind === "projectArchive" ||
          request.kind === "projectRestore"
        )
          hooks.projectsChanged?.(request.agentId);
        return { ok: true, value: value as WorkResponse["projects"] };
      } catch {
        return { ok: false, error: unavailable };
      }
    },
  );
  return { changed };
}
