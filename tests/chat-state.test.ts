import { expect, it } from "vitest";
import { chatReducer, clampChatWidth } from "../src/renderer/chat-state";
import { compactThreshold, needsCompaction } from "../src/shared/chat";

it("streams into one turn, tracks activity by ID and ignores stale or other-agent events", () => {
  const chatId = "chat";
  const turnId = "turn";
  const begin = chatReducer(
    {},
    { type: "send", chatId, turnId, prompt: "Hello", at: 1 },
  );
  const action = { type: "event", at: 2 } as const;
  const delta = {
    agentId: "agent",
    chatId,
    turnId,
    type: "delta",
    text: "Hel",
  } as const;
  expect(
    chatReducer(begin, { ...action, event: { ...delta, chatId: "other" } }),
  ).toBe(begin);
  expect(
    chatReducer(begin, { ...action, event: { ...delta, turnId: "old" } }),
  ).toBe(begin);
  const awaiting = chatReducer(begin, { ...action, event: delta });
  const activity = {
    agentId: "agent",
    chatId,
    turnId,
    type: "activity",
    id: "read",
    kind: "Read",
  } as const;
  const running = chatReducer(awaiting, {
    ...action,
    event: { ...activity, phase: "started" },
  });
  const done = chatReducer(running, {
    ...action,
    event: { ...activity, phase: "completed" },
  });
  const final = chatReducer(done, {
    ...action,
    event: {
      agentId: "agent",
      chatId,
      turnId,
      type: "final",
      text: "Hello back",
    },
  });
  expect(awaiting.chat?.turns[0]).toMatchObject({
    text: "Hel",
    state: "streaming",
  });
  expect(final.chat?.turns).toEqual([
    {
      turnId,
      prompt: "Hello",
      sentAt: 1,
      repliedAt: 2,
      text: "Hello back",
      state: undefined,
      activities: [{ id: "read", kind: "Read", phase: "completed" }],
    },
  ]);
  expect(chatReducer(final, { ...action, event: delta })).toBe(final);
});

it.each(["runtime-disconnected", "sandbox-unavailable"] as const)(
  "restores a draft blocked by %s without committing a message",
  (code) => {
    const chatId = "chat";
    const turnId = "turn";
    const pending = chatReducer(
      chatReducer({}, { type: "draft", chatId, draft: "Hello\nworld" }),
      { type: "send", chatId, turnId, prompt: "Hello\nworld", at: 1 },
    );
    const offline = chatReducer(pending, {
      type: "event",
      at: 2,
      event: {
        agentId: "agent",
        chatId,
        turnId,
        type: "error",
        code,
        message: "Unavailable",
      },
    });
    expect(offline.chat).toMatchObject({
      draft: "Hello\nworld",
      turns: [],
      unavailable: { code, message: "Unavailable" },
    });
  },
);

it("keeps a prompt only in the composer when stopped before start", () => {
  const chatId = "chat";
  const turnId = "turn";
  const pending = chatReducer(
    chatReducer({}, { type: "draft", chatId, draft: "Hello" }),
    { type: "send", chatId, turnId, prompt: "Hello", at: 1 },
  );
  const stopped = chatReducer(pending, {
    type: "event",
    at: 2,
    event: {
      agentId: "agent",
      chatId,
      turnId,
      type: "interrupted",
      beforeStart: true,
    },
  });
  expect(stopped.chat).toMatchObject({ draft: "Hello", turns: [] });
});

it("retries a failed turn in place and retains an interrupted partial reply", () => {
  const chatId = "chat";
  const start = chatReducer(
    {},
    { type: "send", chatId, turnId: "first", prompt: "Hi", at: 1 },
  );
  const failed = chatReducer(start, {
    type: "event",
    at: 2,
    event: {
      agentId: "agent",
      chatId,
      turnId: "first",
      type: "error",
      message: "Failed",
    },
  });
  expect(failed.chat?.turns[0]).toMatchObject({
    state: "failed",
    error: "Failed",
  });
  const retried = chatReducer(failed, {
    type: "send",
    chatId,
    turnId: "retry",
    prompt: "Hi",
    at: 3,
    retryId: "first",
  });
  const started = chatReducer(retried, {
    type: "event",
    at: 4,
    event: { agentId: "agent", chatId, turnId: "retry", type: "start" },
  });
  const partial = chatReducer(started, {
    type: "event",
    at: 4,
    event: {
      agentId: "agent",
      chatId,
      turnId: "retry",
      type: "delta",
      text: "Par",
    },
  });
  const stopped = chatReducer(partial, {
    type: "event",
    at: 5,
    event: { agentId: "agent", chatId, turnId: "retry", type: "interrupted" },
  });
  expect(stopped.chat?.turns).toHaveLength(1);
  expect(stopped.chat?.turns[0]).toMatchObject({
    sentAt: 1,
    repliedAt: 5,
    state: "interrupted",
    text: "Par",
  });
});

it("clamps the shown width without losing the wider preference", () => {
  expect(clampChatWidth(512, 740 - 256)).toBe(324);
  expect(clampChatWidth(512, 740 - 48)).toBe(512);
  expect(clampChatWidth(120, 1200)).toBe(304);
  expect(clampChatWidth(950, 1200)).toBe(820);
});

it("pages history in: the newest page first, earlier pages prepended once", () => {
  const saved = (turnId: string) => ({
    turnId,
    prompt: turnId,
    text: "",
    sentAt: 1,
    repliedAt: 2,
    activities: [],
  });
  const opened = chatReducer(
    {},
    {
      type: "history",
      chatId: "a",
      page: { turns: [saved("c"), saved("d")], before: 3 },
    },
  );
  expect(opened.a).toMatchObject({ history: "ready", before: 3 });
  const loading = chatReducer(opened, { type: "olderLoading", chatId: "a" });
  expect(loading.a?.older).toBe("loading");
  // A turn already on screen is not shown twice.
  const older = chatReducer(loading, {
    type: "older",
    chatId: "a",
    page: { turns: [saved("a"), saved("b"), saved("c")], before: null },
  });
  expect(older.a?.turns.map((turn) => turn.turnId)).toEqual([
    "a",
    "b",
    "c",
    "d",
  ]);
  expect(older.a).toMatchObject({ before: null, older: "idle" });
  // A failed page keeps what is shown and its cursor, for a retry.
  const failed = chatReducer(loading, { type: "older", chatId: "a" });
  expect(failed.a).toMatchObject({ before: 3, older: "error" });
  expect(failed.a?.turns).toHaveLength(2);
});

it("compacts at the threshold of the context window, never without usage", () => {
  expect(compactThreshold).toBe(0.85);
  expect(needsCompaction(null)).toBe(false);
  expect(needsCompaction(undefined)).toBe(false);
  expect(needsCompaction({ tokens: 169_999, window: 200_000 })).toBe(false);
  expect(needsCompaction({ tokens: 170_000, window: 200_000 })).toBe(true);
  expect(needsCompaction({ tokens: 900_000, window: 1_000_000 })).toBe(true);
});

it("shows a running compaction, then its divider after the newest turn, and resets the context", () => {
  const chatId = "chat";
  const ids = { agentId: "agent", chatId };
  const turn = {
    turnId: "11111111-1111-4111-8111-111111111111",
    prompt: "Hello",
    text: "Hi",
    sentAt: 1,
    repliedAt: 2,
    activities: [],
  };
  const loaded = chatReducer(
    {},
    {
      type: "history",
      chatId,
      page: {
        turns: [turn],
        before: null,
        compactions: [],
        context: { tokens: 10, window: 100 },
      },
    },
  );
  expect(loaded.chat).toMatchObject({
    compactions: [],
    context: { tokens: 10, window: 100 },
  });
  // A reply's context use updates the meter.
  const used = chatReducer(loaded, {
    type: "event",
    at: 3,
    event: {
      ...ids,
      turnId: turn.turnId,
      type: "context",
      tokens: 90,
      window: 100,
    },
  });
  expect(used.chat?.context).toEqual({ tokens: 90, window: 100 });
  const compacting = chatReducer(used, {
    type: "event",
    at: 4,
    event: { ...ids, turnId: "compaction", type: "compacting", auto: true },
  });
  expect(compacting.chat?.compacting).toEqual({
    turnId: "compaction",
    auto: true,
  });
  // Events of other turns don't end it.
  expect(
    chatReducer(compacting, {
      type: "event",
      at: 5,
      event: { ...ids, turnId: "other", type: "compacted", at: 5 },
    }),
  ).toBe(compacting);
  const done = chatReducer(compacting, {
    type: "event",
    at: 6,
    event: { ...ids, turnId: "compaction", type: "compacted", at: 6 },
  });
  expect(done.chat).toMatchObject({
    turns: [turn],
    compactions: [{ at: 6, after: turn.turnId }],
    context: null,
  });
  expect(done.chat?.compacting).toBeUndefined();
  // A failed compaction says why until dismissed; nothing else changes.
  const again = chatReducer(done, {
    type: "event",
    at: 7,
    event: { ...ids, turnId: "second", type: "compacting" },
  });
  const failed = chatReducer(again, {
    type: "event",
    at: 8,
    event: { ...ids, turnId: "second", type: "error", message: "Nope" },
  });
  expect(failed.chat).toMatchObject({
    compactError: "Nope",
    compactions: [{ at: 6, after: turn.turnId }],
    turns: [turn],
  });
  expect(failed.chat?.compacting).toBeUndefined();
  expect(
    chatReducer(failed, { type: "compactError", chatId }).chat?.compactError,
  ).toBeUndefined();
  // Earlier pages bring their own dividers.
  const older = chatReducer(
    { chat: { ...done.chat!, before: 5 } },
    {
      type: "older",
      chatId,
      page: {
        turns: [{ ...turn, turnId: "22222222-2222-4222-8222-222222222222" }],
        before: null,
        compactions: [{ at: 1, after: "22222222-2222-4222-8222-222222222222" }],
      },
    },
  );
  expect(older.chat?.compactions).toEqual([
    { at: 1, after: "22222222-2222-4222-8222-222222222222" },
    { at: 6, after: turn.turnId },
  ]);
});

it("keeps a divider on its turn while that turn is retried", () => {
  const chatId = "chat";
  const failed = {
    turnId: "11111111-1111-4111-8111-111111111111",
    prompt: "Hello",
    text: "",
    sentAt: 1,
    repliedAt: 2,
    activities: [],
    state: "failed" as const,
  };
  const loaded = chatReducer(
    {},
    {
      type: "history",
      chatId,
      page: {
        turns: [failed],
        before: null,
        compactions: [{ at: 3, after: failed.turnId }],
      },
    },
  );
  const retrying = chatReducer(loaded, {
    type: "send",
    chatId,
    turnId: "retry",
    prompt: "Hello",
    at: 4,
    retryId: failed.turnId,
  });
  expect(retrying.chat?.compactions).toEqual([{ at: 3, after: "retry" }]);
  // A retry that never starts puts the turn and its divider back.
  const restored = chatReducer(retrying, {
    type: "event",
    at: 5,
    event: {
      agentId: "agent",
      chatId,
      turnId: "retry",
      type: "interrupted",
      beforeStart: true,
    },
  });
  expect(restored.chat?.turns).toEqual([failed]);
  expect(restored.chat?.compactions).toEqual([{ at: 3, after: failed.turnId }]);
});

it("streams a scheduled wake-up into a loaded chat and reloads the newest page after the scheduler", () => {
  const chatId = "chat";
  const saved = (turnId: string, sentAt: number) => ({
    turnId,
    prompt: "Hi",
    text: "Hello",
    sentAt,
    repliedAt: sentAt,
    activities: [],
  });
  const mark = {
    kind: "wake" as const,
    id: "run",
    scheduleId: "00000000-0000-4000-8000-000000000001",
    title: "Morning briefing",
    at: 5,
    plannedAt: 5,
    late: false,
    turnId: "wake",
    chain: null,
    newChat: false,
    fallback: null,
  };
  const event = {
    type: "event" as const,
    at: 5,
    event: {
      agentId: "agent",
      chatId,
      turnId: "wake",
      type: "scheduled" as const,
      prompt: "Check my calendar",
      mark,
    },
  };
  // Not loaded yet: nothing to stream into.
  expect(chatReducer({}, event)).toEqual({});
  const loaded = chatReducer(
    {},
    {
      type: "history",
      chatId,
      page: { turns: [saved("a", 1)], before: null },
    },
  );
  const waking = chatReducer(loaded, event);
  expect(waking[chatId]!.turns.map((turn) => turn.state)).toEqual([
    undefined,
    "streaming",
  ]);
  expect(waking[chatId]!.schedule).toEqual([mark]);
  const reminder = {
    kind: "reminder" as const,
    id: "rem",
    scheduleId: mark.scheduleId,
    title: "Stretch",
    text: "Stretch",
    at: 6,
    plannedAt: 6,
    late: false,
    after: "a",
    seen: false,
  };
  const refreshed = chatReducer(waking, {
    type: "refresh",
    chatId,
    page: {
      turns: [
        saved("a", 1),
        { ...saved("wake", 5), prompt: "Check my calendar" },
      ],
      before: null,
      schedule: [mark, reminder],
    },
  });
  expect(refreshed[chatId]!.turns.map((turn) => turn.turnId)).toEqual([
    "a",
    "wake",
  ]);
  expect(refreshed[chatId]!.turns[1]!.state).toBeUndefined();
  expect(refreshed[chatId]!.schedule.map((item) => item.id)).toEqual([
    "run",
    "rem",
  ]);
});
