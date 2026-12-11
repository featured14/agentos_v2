import type { ChatEvent } from "../shared/chat";

const messageChimeEnabled = true;
const burstMs = 10_000;

/** Rings once until unread replies have been quiet for ten seconds. */
export function createMessageChime({
  focusedChat,
  isUnread,
  now = () => performance.now(),
  play,
}: {
  focusedChat: () => string | undefined;
  isUnread: (agentId: string, chatId: string) => Promise<boolean>;
  now?: () => number;
  play: () => Promise<void>;
}) {
  let lastUnreadReply = -Infinity;
  return async (event: ChatEvent) => {
    if (
      !messageChimeEnabled ||
      event.type !== "final" ||
      event.text.trim() === "NO_REPLY" ||
      event.chatId === focusedChat()
    )
      return;
    if (
      !(await isUnread(event.agentId, event.chatId)) ||
      event.chatId === focusedChat()
    )
      return;

    const at = now();
    const newBurst = at - lastUnreadReply >= burstMs;
    lastUnreadReply = at;
    if (newBurst) await play();
  };
}
