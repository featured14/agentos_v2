import { expect, it, vi } from "vitest";
import { createChatStore } from "../src/renderer/chat-store";
import type { ChatEvent, ChatPage } from "../src/shared/chat";
import type { ScheduleChanged } from "../src/shared/schedule";

function fixture() {
  let chatEvent!: (event: ChatEvent) => void;
  let scheduleEvent!: (event: ScheduleChanged) => void;
  const offChat = vi.fn();
  const offSchedule = vi.fn();
  const shell = {
    onChatEvent(listener: typeof chatEvent) {
      chatEvent = listener;
      return offChat;
    },
    onScheduleChanged(listener: typeof scheduleEvent) {
      scheduleEvent = listener;
      return offSchedule;
    },
    chatHistory: vi.fn(async (): Promise<ChatPage> => ({
      turns: [],
      before: null,
    })),
    chatSend: vi.fn(async () => {}),
    chatInterrupt: vi.fn(async () => {}),
    chatCompact: vi.fn(async () => {}),
  };
  const store = createChatStore(shell);
  const disconnect = store.connect();
  return {
    shell,
    store,
    chat: (event: ChatEvent) => chatEvent(event),
    schedule: (event: ScheduleChanged) => scheduleEvent(event),
    offChat,
    offSchedule,
    disconnect,
  };
}

it("notifies only the changed chat throughout a fixed streamed trace, preserving switched drafts", async () => {
  const f = fixture();
  f.store.ensure("agent", "a");
  f.store.ensure("agent", "b");
  await vi.waitFor(() => expect(f.store.get("b").history).toBe("ready"));
  const a = vi.fn();
  const b = vi.fn();
  f.store.subscribe("a", a);
  const offB = f.store.subscribe("b", b);
  f.store.conversation("agent", "a").draftChange("hello");
  f.store.conversation("agent", "b").draftChange("kept draft");
  await f.store.conversation("agent", "a").send();
  const turnId = f.store.get("a").turns[0]!.turnId;
  const event = { agentId: "agent", chatId: "a", turnId };
  f.chat({ ...event, type: "start" });
  a.mockClear();
  b.mockClear();
  const bSnapshot = f.store.get("b");
  for (let i = 0; i < 100; i++) f.chat({ ...event, type: "delta", text: "." });
  expect(a).toHaveBeenCalledTimes(100);
  expect(b).not.toHaveBeenCalled();
  expect(f.store.get("b")).toBe(bSnapshot);
  expect(f.store.get("a").turns[0]!.text).toBe(".".repeat(100));
  f.chat({ ...event, type: "final", text: "Complete" });
  expect(f.store.get("a").turns[0]!.state).toBeUndefined();
  expect(f.store.conversation("agent", "b").draft).toBe("kept draft");
  expect(f.store.started("a")).toBe(true);
  offB();
  f.store.conversation("agent", "b").draftChange("later");
  expect(b).not.toHaveBeenCalled();
  f.disconnect();
  expect(f.offChat).toHaveBeenCalledOnce();
  expect(f.offSchedule).toHaveBeenCalledOnce();
});

it("serializes sends per agent, waits for completion before compacting, and restores rejected drafts", async () => {
  const f = fixture();
  f.store.ensure("agent", "a");
  f.store.ensure("agent", "b");
  await vi.waitFor(() => expect(f.store.get("a").history).toBe("ready"));
  let finish!: () => void;
  f.shell.chatSend.mockImplementationOnce(
    () =>
      new Promise<void>((done) => {
        finish = done;
      }),
  );
  f.store.conversation("agent", "a").draftChange("first");
  f.store.conversation("agent", "b").draftChange("second");
  const sending = f.store.conversation("agent", "a").send();
  await f.store.conversation("agent", "b").send();
  expect(f.shell.chatSend).toHaveBeenCalledOnce();
  const compact = f.store.conversation("agent", "a").compact();
  expect(f.shell.chatCompact).not.toHaveBeenCalled();
  finish();
  await sending;
  await compact;
  expect(f.shell.chatCompact).toHaveBeenCalledWith("agent", "a");
  f.shell.chatSend.mockRejectedValueOnce(new Error("unavailable"));
  await f.store.conversation("agent", "b").send();
  expect(f.store.get("b")).toMatchObject({
    draft: "second",
    turns: [],
    unavailable: { code: "turn-unavailable" },
  });
  f.store.clearUnavailable("b");
  expect(f.store.get("b").unavailable).toBeUndefined();
  f.disconnect();
});

it("deduplicates history and older-page reads and defers scheduler refresh until a stream settles", async () => {
  const f = fixture();
  f.shell.chatHistory.mockResolvedValueOnce({ turns: [], before: 12 });
  f.store.ensure("agent", "a");
  f.store.ensure("agent", "a");
  await vi.waitFor(() => expect(f.store.get("a").history).toBe("ready"));
  expect(f.shell.chatHistory).toHaveBeenCalledTimes(1);
  await Promise.all([
    f.store.conversation("agent", "a").loadOlder(),
    f.store.conversation("agent", "a").loadOlder(),
  ]);
  expect(f.shell.chatHistory).toHaveBeenCalledTimes(2);
  f.store.conversation("agent", "a").draftChange("hello");
  await f.store.conversation("agent", "a").send();
  const turnId = f.store.get("a").turns[0]!.turnId;
  f.schedule({ agentId: "agent", chatIds: ["a", "unloaded"] });
  expect(f.shell.chatHistory).toHaveBeenCalledTimes(2);
  f.chat({
    agentId: "agent",
    chatId: "a",
    turnId,
    type: "final",
    text: "reply",
  });
  await vi.waitFor(() => expect(f.shell.chatHistory).toHaveBeenCalledTimes(3));
  f.disconnect();
});
