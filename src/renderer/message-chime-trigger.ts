import type { ChatEvent } from "../shared/chat";
import type { SoundId } from "../shared/notifications";

const burstMs = 10_000;

/** Rings once until unread replies have been quiet for ten seconds. */
export function createMessageChime({
  focusedChat,
  getSound,
  isUnread,
  now = () => performance.now(),
  play,
}: {
  focusedChat: () => string | undefined;
  isUnread: (agentId: string, chatId: string) => Promise<boolean>;
  now?: () => number;
  getSound: () => Promise<SoundId | undefined>;
  play: (sound: SoundId) => Promise<void>;
}) {
  let lastUnreadReply = -Infinity;
  return async (event: ChatEvent) => {
    if (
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

    const sound = await getSound();
    if (!sound || event.chatId === focusedChat()) return;

    const at = now();
    const newBurst = at - lastUnreadReply >= burstMs;
    lastUnreadReply = at;
    if (newBurst) await play(sound);
  };
}
