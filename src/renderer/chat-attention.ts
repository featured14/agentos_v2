import { useEffect, useState } from "react";
import { useMemoryView } from "./memory/api";
import { work } from "./work/api";

export type ChatAttention = { turnId: string; reviewId: string };

export function useChatAttention(active: boolean) {
  const { data: reviews } = useMemoryView(
    active ? { kind: "reviews", pendingOnly: true } : undefined,
  );
  const [chatChange, setChatChange] = useState(0);
  useEffect(() => {
    if (!active) return;
    return window.shell.onTasksChanged(() =>
      setChatChange((value) => value + 1),
    );
  }, [active]);
  const [resolved, setResolved] = useState<{
    chats: ReadonlyMap<string, ChatAttention>;
    agents: ReadonlySet<string>;
  }>();
  useEffect(() => {
    if (!reviews) return;
    let live = true;
    const groups = new Map<string, typeof reviews>();
    for (const review of reviews) {
      if (!review.turnId || review.state !== "pending") continue;
      const group = groups.get(review.agentId);
      if (group) group.push(review);
      else groups.set(review.agentId, [review]);
    }
    void Promise.all(
      [...groups].map(async ([agentId, group]) => {
        const [chats, projects, targets] = await Promise.all([
          work({ kind: "chats", agentId }),
          work({ kind: "projects", agentId }),
          Promise.all(
            group.map(async ({ turnId, id }) => ({
              chatId: turnId
                ? await work({ kind: "turnChat", agentId, turnId })
                : null,
              turnId,
              reviewId: id,
            })),
          ),
        ]);
        const activeProjects = new Set(
          projects.filter((project) => !project.archivedAt).map(({ id }) => id),
        );
        return { agentId, chats, activeProjects, targets };
      }),
    )
      .then((groups) => {
        if (!live) return;
        const chats = new Map<string, ChatAttention>();
        const agents = new Set<string>();
        for (const group of groups) {
          const current = new Map(
            group.chats.map((chat) => [chat.id, chat.projectId]),
          );
          for (const { chatId, turnId, reviewId } of group.targets) {
            const projectId = chatId ? current.get(chatId) : undefined;
            if (!chatId || !turnId || !projectId) continue;
            if (!chats.has(chatId)) chats.set(chatId, { turnId, reviewId });
            if (group.activeProjects.has(projectId)) agents.add(group.agentId);
          }
        }
        setResolved({ chats, agents });
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [reviews, chatChange]);
  return resolved;
}

export const attentionLabel = "Needs your attention";
export const markerLabel = (unread: number, attention: boolean) =>
  [
    unread ? `${unread} unread ${unread === 1 ? "reply" : "replies"}` : "",
    attention ? attentionLabel : "",
  ]
    .filter(Boolean)
    .join(", ");
