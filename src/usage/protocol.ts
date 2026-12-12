import { z } from "zod";
import { chatSettings } from "../shared/agent-protocol";
import { quota } from "../shared/usage";

export const pollAccountId = z.uuid();
export const pollTarget = z.strictObject({
  accountId: pollAccountId,
  bin: z
    .string()
    .regex(/^\/[^\0]*$/)
    .max(4096),
  env: z.partialRecord(
    z.enum(["HOME", "TMPDIR", "CODEX_HOME", "PATH", "LANG"]),
    z.string().max(16384),
  ),
});
export type PollTarget = z.infer<typeof pollTarget>;
export const pollResult = z.union([
  z.array(quota).max(2),
  z.literal("unlimited"),
]);
export const pollRequest = z.discriminatedUnion("type", [
  z.strictObject({
    type: z.literal("start"),
    settings: chatSettings.pick({
      data: true,
      home: true,
      app: true,
      tempDir: true,
      executableDirs: true,
    }),
  }),
  z.strictObject({ type: z.literal("poll"), target: pollTarget }),
  z.strictObject({ type: z.literal("cancel"), accountId: pollAccountId }),
  z.strictObject({ type: z.literal("visible"), visible: z.boolean() }),
]);
export type PollRequest = z.infer<typeof pollRequest>;
export const pollReply = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("ready") }),
  z.strictObject({ type: z.literal("ok") }),
  z.strictObject({ type: z.literal("poll-failed") }),
  z.strictObject({ type: z.literal("quota"), result: pollResult }),
]);
export type PollReply = z.infer<typeof pollReply>;
export const pollEvent = z.strictObject({
  type: z.literal("tick"),
  poll: z.boolean(),
  prune: z.boolean(),
});
export type PollEvent = z.infer<typeof pollEvent>;
