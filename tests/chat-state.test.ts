import { expect, it } from "vitest";
import { chatReducer, clampChatWidth } from "../src/renderer/chat-state";

it("streams into one turn, tracks activity by ID and ignores stale or other-agent events", () => {
  const agentId = "agent";
  const turnId = "turn";
  const begin = chatReducer(
    {},
    { type: "send", agentId, turnId, prompt: "Hello", at: 1 },
  );
  const action = { type: "event", at: 2 } as const;
  const delta = { agentId, turnId, type: "delta", text: "Hel" } as const;
  expect(
    chatReducer(begin, { ...action, event: { ...delta, agentId: "other" } }),
  ).toBe(begin);
  expect(
    chatReducer(begin, { ...action, event: { ...delta, turnId: "old" } }),
  ).toBe(begin);
  const awaiting = chatReducer(begin, { ...action, event: delta });
  const activity = {
    agentId,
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
    event: { agentId, turnId, type: "final", text: "Hello back" },
  });
  expect(awaiting.agent?.turns[0]).toMatchObject({
    text: "Hel",
    state: "streaming",
  });
  expect(final.agent?.turns).toEqual([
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
    const agentId = "agent";
    const turnId = "turn";
    const pending = chatReducer(
      chatReducer({}, { type: "draft", agentId, draft: "Hello\nworld" }),
      { type: "send", agentId, turnId, prompt: "Hello\nworld", at: 1 },
    );
    const offline = chatReducer(pending, {
      type: "event",
      at: 2,
      event: {
        agentId,
        turnId,
        type: "error",
        code,
        message: "Unavailable",
      },
    });
    expect(offline.agent).toMatchObject({
      draft: "Hello\nworld",
      turns: [],
      unavailable: { code, message: "Unavailable" },
    });
  },
);

it("keeps a prompt only in the composer when stopped before start", () => {
  const agentId = "agent";
  const turnId = "turn";
  const pending = chatReducer(
    chatReducer({}, { type: "draft", agentId, draft: "Hello" }),
    { type: "send", agentId, turnId, prompt: "Hello", at: 1 },
  );
  const stopped = chatReducer(pending, {
    type: "event",
    at: 2,
    event: { agentId, turnId, type: "interrupted", beforeStart: true },
  });
  expect(stopped.agent).toMatchObject({ draft: "Hello", turns: [] });
});

it("retries a failed turn in place and retains an interrupted partial reply", () => {
  const agentId = "agent";
  const start = chatReducer(
    {},
    { type: "send", agentId, turnId: "first", prompt: "Hi", at: 1 },
  );
  const failed = chatReducer(start, {
    type: "event",
    at: 2,
    event: { agentId, turnId: "first", type: "error", message: "Failed" },
  });
  expect(failed.agent?.turns[0]).toMatchObject({
    state: "failed",
    error: "Failed",
  });
  const retried = chatReducer(failed, {
    type: "send",
    agentId,
    turnId: "retry",
    prompt: "Hi",
    at: 3,
    retryId: "first",
  });
  const started = chatReducer(retried, {
    type: "event",
    at: 4,
    event: { agentId, turnId: "retry", type: "start" },
  });
  const partial = chatReducer(started, {
    type: "event",
    at: 4,
    event: { agentId, turnId: "retry", type: "delta", text: "Par" },
  });
  const stopped = chatReducer(partial, {
    type: "event",
    at: 5,
    event: { agentId, turnId: "retry", type: "interrupted" },
  });
  expect(stopped.agent?.turns).toHaveLength(1);
  expect(stopped.agent?.turns[0]).toMatchObject({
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
      agentId: "a",
      page: { turns: [saved("c"), saved("d")], before: 3 },
    },
  );
  expect(opened.a).toMatchObject({ history: "ready", before: 3 });
  const loading = chatReducer(opened, { type: "olderLoading", agentId: "a" });
  expect(loading.a?.older).toBe("loading");
  // A turn already on screen is not shown twice.
  const older = chatReducer(loading, {
    type: "older",
    agentId: "a",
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
  const failed = chatReducer(loading, { type: "older", agentId: "a" });
  expect(failed.a).toMatchObject({ before: 3, older: "error" });
  expect(failed.a?.turns).toHaveLength(2);
});
