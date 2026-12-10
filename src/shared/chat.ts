import { z } from "zod";

export const chatRequest = z.strictObject({
  agentId: z.uuid(),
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

export type ChatEvent = TurnEvent & Pick<ChatRequest, "agentId" | "turnId">;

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
