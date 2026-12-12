import { expect, it, vi } from "vitest";
import type { ChatEvent } from "../src/shared/chat";
import { createMessageChime } from "../src/renderer/message-chime-trigger";

const reply = {
  agentId: "agent",
  chatId: "chat",
  turnId: "turn",
  type: "final",
  text: "Hello",
} satisfies ChatEvent;

it("rings only for an unread reply outside the focused chat", async () => {
  let focused: string | undefined = reply.chatId;
  const isUnread = vi.fn(async () => true);
  const play = vi.fn(async () => {});
  const chime = createMessageChime({
    focusedChat: () => focused,
    isUnread,
    getSound: async () => "message-chime",
    play,
  });

  await chime(reply);
  focused = undefined;
  await chime({ ...reply, type: "start" });
  await chime({ ...reply, type: "delta" });
  await chime({ ...reply, text: "NO_REPLY" });
  expect(isUnread).not.toHaveBeenCalled();

  isUnread.mockResolvedValueOnce(false);
  await chime(reply);
  expect(play).not.toHaveBeenCalled();

  const pending = chime(reply);
  focused = reply.chatId;
  await pending;
  expect(play).not.toHaveBeenCalled();

  focused = "other-chat";
  await chime(reply);
  expect(isUnread).toHaveBeenLastCalledWith(reply.agentId, reply.chatId);
  expect(play).toHaveBeenCalledTimes(1);
});

it("rings once across chats, including later replies to an already unread chat", async () => {
  let now = 0;
  const play = vi.fn(async () => {});
  const chime = createMessageChime({
    focusedChat: () => undefined,
    isUnread: async () => true,
    now: () => now,
    getSound: async () => "message-chime",
    play,
  });

  await chime(reply);
  now += 9_000;
  await chime({ ...reply, agentId: "other-agent", chatId: "other-chat" });
  now += 9_999;
  await chime({ ...reply, turnId: "another-turn" });
  expect(play).toHaveBeenCalledTimes(1);

  now += 10_000;
  await chime({ ...reply, turnId: "later-turn" });
  expect(play).toHaveBeenCalledTimes(2);
});

it("uses the current choice and skips muted replies without consuming the next burst", async () => {
  const play = vi.fn(async () => {});
  const getSound = vi
    .fn<() => Promise<"wood-tap" | undefined>>()
    .mockResolvedValueOnce(undefined)
    .mockResolvedValue("wood-tap");
  const chime = createMessageChime({
    focusedChat: () => undefined,
    isUnread: async () => true,
    now: () => 0,
    getSound,
    play,
  });

  await chime(reply);
  expect(play).not.toHaveBeenCalled();
  await chime(reply);
  expect(play).toHaveBeenCalledExactlyOnceWith("wood-tap");
});
