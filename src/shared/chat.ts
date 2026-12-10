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
