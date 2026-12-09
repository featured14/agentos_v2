import { z } from "zod";
import { effortId, modelId, runtimeId } from "./runtimes";
export { runtimes } from "./runtimes";

export const colors = {
  Teal: "#52d8bd",
  Blue: "#77aaff",
  Violet: "#b299ff",
  Amber: "#eabc69",
} as const;
export const hex = z.string().regex(/^#[0-9a-fA-F]{6}$/);
export const avatarStates = [
  "idle",
  "thinking",
  "working",
  "speaking",
  "listening",
] as const;
export const avatarState = z.enum(avatarStates);
export const avatarExt = z.enum(["mp4", "webm", "mov"]);
export const maxAvatarBytes = 20 * 1024 * 1024;
const mode = z.enum(["read", "write"]);

const settings = z.strictObject({
  preset: z.enum(["personal", "blank"]),
  color: z.union([z.enum(["Teal", "Blue", "Violet", "Amber"]), hex]),
  persona: z.string().max(8000),
  runtime: runtimeId,
  accountId: z.uuid().optional(),
  model: modelId,
  effort: effortId.nullable(),
  fullAccess: z.boolean(),
});

export const name = z.string().trim().min(1).max(100);
export const config = settings.extend({
  avatars: z.partialRecord(avatarState, avatarExt).optional(),
  folders: z
    .array(
      z.strictObject({
        path: z
          .string()
          .min(1)
          .max(4096)
          .regex(/^\/[^\0]*$/),
        mode,
      }),
    )
    .max(32),
});

export const draft = settings.extend({
  name,
  revisionId: z.uuid(),
  accountId: z.uuid(),
  avatars: z.partialRecord(avatarState, z.uuid()).optional(),
  folders: z
    .array(z.strictObject({ id: z.uuid(), mode }))
    .max(32)
    .refine(
      (folders) => new Set(folders.map(({ id }) => id)).size === folders.length,
      "Duplicate workspace folder",
    ),
});

export type Draft = z.infer<typeof draft>;
