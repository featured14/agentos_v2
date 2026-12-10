import { z } from "zod";
import { config, name } from "../shared/draft";

// No arbitrary settings, environment variables, or credential values.
// Keychain references are broker-issued IDs, not user-supplied lookup strings.
const definition = z.strictObject({
  name,
  kind: z.enum(["main", "delegated"]),
  config: config.optional(),
  keychainRef: z.uuid().optional(),
});
const agentId = z.uuid();
const revisionId = z.uuid();
export const agent = z.strictObject({
  id: agentId,
  enabled: z.boolean(),
  activeRevisionId: revisionId.nullable(),
});
export const revision = z.strictObject({
  id: revisionId,
  agentId,
  schemaVersion: z.literal(1),
  author: z.string().trim().min(1).max(100),
  createdAt: z.iso.datetime(),
  reason: z.string().trim().min(1).max(500),
  definition,
});

export const registryRequest = z.discriminatedUnion("type", [
  z.strictObject({
    type: z.literal("registry.create"),
    agentId,
    revisionId,
    author: revision.shape.author,
    reason: revision.shape.reason,
    definition,
  }),
  z.strictObject({
    type: z.literal("registry.list"),
    after: agentId.optional(),
    limit: z.int().min(1).max(100),
  }),
  z.strictObject({
    type: z.literal("registry.get"),
    agentId,
    revisionId: revisionId.optional(),
  }),
  z.strictObject({
    type: z.literal("registry.activate"),
    agentId,
    revisionId,
    enabled: z.boolean(),
  }),
  z.strictObject({ type: z.literal("registry.delete"), agentId }),
]);
export type RegistryRequest = z.infer<typeof registryRequest>;

export const registryReplies = {
  "registry.create": revision,
  "registry.list": z.array(agent),
  "registry.get": z
    .strictObject({ agent, revision: revision.nullable() })
    .nullable(),
  "registry.activate": agent,
  // The deleted revisions, and the folders their definitions granted.
  "registry.delete": z.strictObject({
    revisions: z.array(revisionId),
    folders: z.array(z.string()),
  }),
};

export type RegistryReply = z.output<
  (typeof registryReplies)[keyof typeof registryReplies]
>;
