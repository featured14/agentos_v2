import { z } from "zod";
import { scheduleMark, type ScheduleMark } from "./schedule";

export const chatRequest = z.strictObject({
  agentId: z.uuid(),
  /** The agent's chat: the kernel checks it is the agent's and active. */
  chatId: z.uuid(),
  turnId: z.uuid(),
  retryId: z.uuid().optional(),
  noMemory: z.boolean().optional(),
  prompt: z
    .string()
    .max(65536)
    .refine((value) => value.trim().length > 0),
});

export const chatActivity = z.strictObject({
  id: z.string(),
  kind: z.string(),
  phase: z.enum(["started", "updated", "completed"]),
});

export const savedChatTurn = z.strictObject({
  turnId: z.uuid(),
  prompt: chatRequest.shape.prompt,
  text: z.string(),
  sentAt: z.number().int().nonnegative(),
  repliedAt: z.number().int().nonnegative(),
  activities: z.array(chatActivity),
  state: z.enum(["failed", "interrupted"]).optional(),
  noMemory: z.literal(true).optional(),
  error: z.string().optional(),
});
export const chatHistory = z.array(savedChatTurn);
export type SavedChatTurn = z.infer<typeof savedChatTurn>;

/** Turns per chat history page. */
export const chatPageSize = 50;
/** How full a chat's native context was after its last reply. */
export const contextUsage = z.strictObject({
  tokens: z.number().int().nonnegative(),
  window: z.number().int().positive(),
});
export type ContextUsage = z.infer<typeof contextUsage>;
/** A chat compacts itself after a reply that filled this share of the
 *  model's context window. */
export const compactThreshold = 0.85;
/** Whether a reply's context usage calls for compaction. */
export const needsCompaction = (usage: ContextUsage | null | undefined) =>
  !!usage && usage.tokens >= usage.window * compactThreshold;
/** A compacted chat's continuation note (the agent's own summary). */
export const continuationNote = z.string().trim().min(1).max(32_000);
/** What a compaction's summary produced: the kernel swaps the session. */
export const compactionNote = z.strictObject({
  sessionId: z.uuid(),
  continuation: continuationNote,
  /** The session ran with memory off: its note only opens another. */
  memoryOff: z.boolean(),
});
export type CompactionNote = z.infer<typeof compactionNote>;
/** Where a chat was compacted: after its turn `after`, at `at`. */
export const chatCompaction = z.strictObject({
  at: z.number().int().nonnegative(),
  after: z.uuid(),
});
export type ChatCompaction = z.infer<typeof chatCompaction>;

/** Where an older page starts: the storage row of the oldest turn already
 *  loaded. Rows keep their order and position when a turn is retried. */
export const historyCursor = z.number().int().positive();
/** A page of a chat, oldest turn first, and the cursor of the page before
 *  it (null when it is the first). */
export const chatPage = z.strictObject({
  turns: chatHistory,
  before: historyCursor.nullable(),
  /** Compactions after a turn of this page. */
  compactions: z.array(chatCompaction).max(200).optional(),
  /** The scheduler's cards, markers and notices around this page's turns. */
  schedule: z.array(scheduleMark).max(1000).optional(),
  /** The newest page only: the context usage of the chat's native session,
   *  null when unknown (none yet, or just compacted). */
  context: contextUsage.nullable().optional(),
});
export type ChatPage = z.infer<typeof chatPage>;

/** A search of the agent's own remembered messages (history_search). */
export const historyQuery = z.strictObject({
  query: z.string().max(8000),
  since: z.iso.date().optional(),
  until: z.iso.date().optional(),
  limit: z.number().int().min(1).max(10),
});
export type HistoryQuery = z.infer<typeof historyQuery>;
export const historyHits = z
  .array(
    z.strictObject({
      source: z.string().max(128),
      kind: z.literal("message"),
      date: z.string().max(64),
      snippet: z.string().max(2000),
    }),
  )
  .max(10);
export type HistoryHit = z.infer<typeof historyHits>[number];
/** An agent's own remembered history (turns with memory on), read a bounded
 *  piece at a time. Search runs next to the database, not in the caller. */
export interface HistoryReader {
  /** The newest remembered turn. */
  last(): Promise<SavedChatTurn | null>;
  turn(turnId: string): Promise<SavedChatTurn | null>;
  search(query: HistoryQuery): Promise<HistoryHit[]>;
}

export type ChatRequest = z.infer<typeof chatRequest>;

export type ChatUnavailableCode =
  "runtime-disconnected" | "sandbox-unavailable" | "turn-unavailable";

export type TurnEvent =
  | { type: "start" }
  | { type: "queued"; until: number }
  | { type: "delta"; text: string }
  | {
      type: "activity";
      id: string;
      kind: string;
      phase: "started" | "updated" | "completed";
    }
  | {
      type: "usage";
      inputTokens: number;
      outputTokens: number;
      cachedInputTokens: number;
    }
  /** The native context after the reply (before "final"). */
  | ({ type: "context" } & ContextUsage)
  /** A compaction of the chat starts (its own turn ID, no prompt). */
  | { type: "compacting"; auto?: true }
  /** The compaction ended: the chat's next turn starts a fresh native
   *  session from the continuation note. */
  | { type: "compacted"; at: number }
  | { type: "final"; text: string }
  | { type: "error"; message: string; code?: ChatUnavailableCode }
  | { type: "interrupted"; beforeStart?: true };

/** A scheduled wake-up's turn starts (kernel to window only): the chat
 *  shows its marker and streams the reply under this turn ID. */
export type ScheduledEvent = {
  type: "scheduled";
  prompt: string;
  mark: ScheduleMark;
};

export type ChatEvent = (TurnEvent | ScheduledEvent) &
  Pick<ChatRequest, "agentId" | "chatId" | "turnId">;

const unavailableCode = z.enum([
  "runtime-disconnected",
  "sandbox-unavailable",
  "turn-unavailable",
]);
/** Runtime validation of a TurnEvent crossing a process boundary. */
export const turnEvent = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("start") }),
  z.strictObject({
    type: z.literal("queued"),
    until: z.number().int().positive(),
  }),
  z.strictObject({ type: z.literal("delta"), text: z.string() }),
  chatActivity.extend({ type: z.literal("activity") }),
  z.strictObject({
    type: z.literal("usage"),
    inputTokens: z.number().int().nonnegative(),
    outputTokens: z.number().int().nonnegative(),
    cachedInputTokens: z.number().int().nonnegative(),
  }),
  contextUsage.extend({ type: z.literal("context") }),
  z.strictObject({
    type: z.literal("compacting"),
    auto: z.literal(true).optional(),
  }),
  z.strictObject({
    type: z.literal("compacted"),
    at: z.number().int().nonnegative(),
  }),
  z.strictObject({ type: z.literal("final"), text: z.string() }),
  z.strictObject({
    type: z.literal("error"),
    message: z.string().max(1000),
    code: unavailableCode.optional(),
  }),
  z.strictObject({
    type: z.literal("interrupted"),
    beforeStart: z.literal(true).optional(),
  }),
]) satisfies z.ZodType<TurnEvent>;
