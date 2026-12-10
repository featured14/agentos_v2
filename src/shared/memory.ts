import { z } from "zod";

export const memoryRequest = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("tool"),
    agentId: z.uuid(),
    name: z.enum([
      "memory_search",
      "memory_get",
      "memory_save",
      "memory_update",
      "memory_forget",
      "memory_proposals",
    ]),
    args: z.unknown(),
  }),
  z.strictObject({
    kind: z.literal("recallLog"),
    agentId: z.uuid(),
    turnId: z.uuid(),
  }),
  z.strictObject({
    kind: z.literal("profile"),
    agentId: z.uuid(),
    value: z.string().max(2000).optional(),
  }),
  z.strictObject({
    kind: z.literal("revisions"),
    agentId: z.uuid(),
    id: z.string().regex(/^mem-[a-f0-9]{8}$/),
  }),
  z.strictObject({
    kind: z.literal("shareable"),
    agentId: z.uuid(),
    id: z.string().regex(/^mem-[a-f0-9]{8}$/),
    value: z.boolean(),
  }),
]);
export type MemoryRequest = z.infer<typeof memoryRequest>;
