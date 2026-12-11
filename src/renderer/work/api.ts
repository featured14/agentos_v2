import { useCallback, useEffect, useState } from "react";
import type {
  ChatSummary,
  Project,
  TaskAuthor,
  WorkRequest,
  WorkResponse,
} from "../../shared/tasks";

/** Runs a Tasks or Projects request; rejects with a message to show. */
export async function work<R extends WorkRequest>(
  request: R,
): Promise<WorkResponse[R["kind"]]> {
  const result = await window.shell.work(request);
  if (!result.ok) throw new Error(result.error);
  return result.value;
}

export const errorText = (error: unknown) =>
  error instanceof Error && error.message
    ? error.message
    : "Something went wrong. Try again.";

/** Calls `listener` when the agent's board or projects change (by the
 *  user, the agent's tools or the 24-hour archiver). */
export function useTasksChanged(agentId: string, listener: () => void) {
  useEffect(
    () =>
      window.shell.onTasksChanged((changed) => {
        if (changed === null || changed === agentId) listener();
      }),
    [agentId, listener],
  );
}

/** The agent's projects and chats, kept current. Data of a previously
 *  selected agent is never returned for another one. */
export function useWorkspace(agentId: string | undefined) {
  const [data, setData] = useState<{
    agentId: string;
    projects: Project[];
    chats: ChatSummary[];
  }>();
  const [failed, setFailed] = useState(false);
  const reload = useCallback(async () => {
    if (!agentId) return undefined;
    try {
      const [projects, chats] = await Promise.all([
        work({ kind: "projects", agentId }),
        work({ kind: "chats", agentId }),
      ]);
      const next = { agentId, projects, chats };
      setData(next);
      setFailed(false);
      return next;
    } catch {
      setFailed(true);
      return undefined;
    }
  }, [agentId]);
  useEffect(() => {
    void reload();
  }, [reload]);
  useTasksChanged(agentId ?? "", reload);
  const current = data && data.agentId === agentId ? data : undefined;
  return {
    projects: current?.projects,
    chats: current?.chats,
    failed,
    reload,
  };
}
export type Workspace = ReturnType<typeof useWorkspace>;

/** The agents with unread replies in their active projects, kept current
 *  as chats change (a reply saved, a chat read). */
export function useUnreadAgents(agentIds: readonly string[]) {
  const [unread, setUnread] = useState<ReadonlySet<string>>(new Set());
  const key = agentIds.join(",");
  const load = useCallback(
    async (only?: string) => {
      const ids = key ? key.split(",") : [];
      const counts = await Promise.all(
        ids
          .filter((id) => !only || id === only)
          .map((agentId) =>
            work({ kind: "unread", agentId }).then(
              (count) => [agentId, count] as const,
              () => undefined,
            ),
          ),
      );
      setUnread((current) => {
        const next = new Set(only ? current : []);
        for (const entry of counts) {
          if (!entry) continue;
          if (entry[1] > 0) next.add(entry[0]);
          else next.delete(entry[0]);
        }
        for (const id of next) if (!ids.includes(id)) next.delete(id);
        return next;
      });
    },
    [key],
  );
  useEffect(() => {
    void load();
    return window.shell.onTasksChanged(
      (changed) => void load(changed ?? undefined),
    );
  }, [load]);
  return unread;
}

/** How a reporter or comment author reads in the UI. */
export function authorName(author: TaskAuthor, agentName: string) {
  if (author === "user") return "You";
  if (author === "agent") return agentName;
  return author.slice("subagent:".length) + " (subagent)";
}

export const dateText = new Intl.DateTimeFormat(undefined, {
  day: "numeric",
  month: "short",
  year: "numeric",
});
export const dateTimeText = new Intl.DateTimeFormat(undefined, {
  day: "numeric",
  month: "short",
  hour: "2-digit",
  minute: "2-digit",
});
