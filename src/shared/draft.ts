import { z } from "zod";

export const runtimes = {
  claude: { label: "Claude Code", models: ["sonnet", "opus"] },
  codex: { label: "Codex", models: ["gpt-5.4", "gpt-5.3-codex"] },
} as const;
export const colors = ["Teal", "Blue", "Violet", "Amber"] as const;
const mode = z.enum(["read", "write"]);

const settings = z.strictObject({
  preset: z.enum(["personal", "blank"]),
  color: z.enum(colors),
  persona: z.string().max(8000),
  runtime: z.enum(["claude", "codex"]),
  model: z.string().max(50),
  effort: z.enum(["low", "medium", "high"]),
  fullAccess: z.boolean(),
});

function compatible(value: z.infer<typeof settings>) {
  return runtimes[value.runtime].models.some((model) => model === value.model);
}

export const name = z.string().trim().min(1).max(100);
export const config = settings
  .extend({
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
  })
  .refine(compatible, {
    path: ["model"],
    message: "Unsupported runtime model",
  });

export const draft = settings
  .extend({
    name,
    revisionId: z.uuid(),
    folders: z
      .array(z.strictObject({ id: z.uuid(), mode }))
      .max(32)
      .refine(
        (folders) =>
          new Set(folders.map(({ id }) => id)).size === folders.length,
        "Duplicate workspace folder",
      ),
  })
  .refine(compatible, {
    path: ["model"],
    message: "Unsupported runtime model",
  });

export type Draft = z.infer<typeof draft>;
