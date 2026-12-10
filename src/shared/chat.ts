import { z } from "zod";

export const chatRequest = z.strictObject({
  agentId: z.uuid(),
  turnId: z.uuid(),
  prompt: z
    .string()
    .max(65536)
    .refine((value) => value.trim().length > 0),
});

export type ChatRequest = z.infer<typeof chatRequest>;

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
  | { type: "error"; message: string }
  | { type: "interrupted" };

export type ChatEvent = TurnEvent & Pick<ChatRequest, "agentId" | "turnId">;
