import { z } from "zod";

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
/** Where an older page starts: the storage row of the oldest turn already
 *  loaded. Rows keep their order and position when a turn is retried. */
export const historyCursor = z.number().int().positive();
/** A page of a chat, oldest turn first, and the cursor of the page before
 *  it (null when it is the first). */
export const chatPage = z.strictObject({
  turns: chatHistory,
  before: historyCursor.nullable(),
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
  | { type: "final"; text: string }
  | { type: "error"; message: string; code?: ChatUnavailableCode }
  | { type: "interrupted"; beforeStart?: true };

export type ChatEvent = TurnEvent &
  Pick<ChatRequest, "agentId" | "chatId" | "turnId">;

const unavailableCode = z.enum([
  "runtime-disconnected",
  "sandbox-unavailable",
  "turn-unavailable",
]);
/** Runtime validation of a TurnEvent crossing a process boundary. */
export const turnEvent = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("start") }),
  z.strictObject({ type: z.literal("delta"), text: z.string() }),
  chatActivity.extend({ type: z.literal("activity") }),
  z.strictObject({
    type: z.literal("usage"),
    inputTokens: z.number().int().nonnegative(),
    outputTokens: z.number().int().nonnegative(),
    cachedInputTokens: z.number().int().nonnegative(),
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
