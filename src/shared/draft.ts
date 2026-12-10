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
  "static",
  "idle",
  "thinking",
  "working",
  "speaking",
  "listening",
] as const;
export const avatarState = z.enum(avatarStates);
export const imageExt = z.enum(["png", "jpg", "webp"]);
export const videoExt = z.enum(["mp4", "webm", "mov"]);
export const avatarExt = z.enum([...videoExt.options, ...imageExt.options]);
export const imageMime = {
  png: "image/png",
  jpg: "image/jpeg",
  webp: "image/webp",
} as const;

export function avatarMatches(
  state: (typeof avatarStates)[number],
  ext: z.infer<typeof avatarExt>,
) {
  return (state === "static" ? imageExt : videoExt).safeParse(ext).success;
}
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
  memoryGrants: z
    .array(
      z.strictObject({
        scope: z
          .string()
          .regex(/^[a-z][a-z0-9-]{0,62}$/)
          .refine((scope) => scope !== "private"),
        write: z.boolean(),
      }),
    )
    .max(16)
    .refine(
      (grants) =>
        new Set(grants.map((grant) => grant.scope)).size === grants.length,
    )
    .optional(),
  avatars: z
    .partialRecord(avatarState, avatarExt)
    .refine((refs) =>
      Object.entries(refs).every(([state, ext]) =>
        avatarMatches(avatarState.parse(state), ext),
      ),
    )
    .optional(),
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
  edit: z
    .strictObject({ agentId: z.uuid(), baseRevisionId: z.uuid() })
    .optional(),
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
