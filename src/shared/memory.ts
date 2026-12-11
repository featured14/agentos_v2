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
      "memory_move",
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

const memoryId = z.string().regex(/^mem-[a-f0-9]{8}$/);

/** Read-only requests behind the Memory page, the agent Memory tab and the
 *  chat traces. Without an agentId they cover every agent. */
export const memoryViewRequest = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("library"), agentId: z.uuid().optional() }),
  z.strictObject({
    kind: z.literal("recalls"),
    agentId: z.uuid().optional(),
    /** Exactly these turns (for chat traces), however old. */
    turnIds: z.array(z.uuid()).min(1).max(2000).optional(),
  }),
  z.strictObject({ kind: z.literal("health") }),
  z.strictObject({
    kind: z.literal("revisions"),
    agentId: z.uuid(),
    id: memoryId,
  }),
]);
export type MemoryViewRequest = z.infer<typeof memoryViewRequest>;

export const memoryKinds = [
  "preference",
  "decision",
  "convention",
  "environment",
  "person",
  "fact",
  "procedure",
  "incident",
  "episode",
] as const;
export type MemoryKind = (typeof memoryKinds)[number];

/** The shared scope every main agent reads and writes unless its definition
 *  grants it otherwise. Writing to it stays an explicit act of a user turn. */
export const commonScope = "everyone";

/** A main agent's effective memory grants: its definition's, plus the common
 *  scope when the definition does not mention it. */
export function memoryGrants(
  grants: readonly { scope: string; write: boolean }[] = [],
) {
  return grants.some((grant) => grant.scope === commonScope)
    ? [...grants]
    : [...grants, { scope: commonScope, write: true }];
}

/** Where an entry is stored: an agent's private store or a shared scope. */
export type MemoryOwner =
  { type: "agent"; agentId: string } | { type: "shared"; scope: string };

export interface MemoryRecord {
  id: string;
  rev: number;
  title: string;
  content: string;
  why?: string;
  kind: MemoryKind;
  scope: string;
  /** The project a private entry is limited to; absent when it holds in
   *  every project. */
  project?: string;
  status: "active" | "obsolete";
  pinned: boolean;
  tags: string[];
  owner: MemoryOwner;
  /** The agent whose identity reads and edits this entry over IPC. */
  via: string;
  /** False when no agent in this view may write the entry's store. */
  writable: boolean;
  updated: string;
  confirmed: string;
  validTo?: string;
  supersededBy?: string;
  provenance: {
    /** "user" for the operator, otherwise the saving agent's name. */
    author: string;
    origin: string;
    runtime: string;
    model: string;
    created: string;
    turnId?: string;
  };
  links: { id: string; type: string }[];
  recalled: { count: number; last?: number };
}

export interface MemoryAgentSummary {
  id: string;
  name: string;
  color?: string;
  grants: { scope: string; write: boolean }[];
}

export interface MemoryLibrary {
  agents: MemoryAgentSummary[];
  memories: MemoryRecord[];
  /** The agent's profile block (agent view only). */
  profile?: string;
}

export interface RecallItem {
  id: string;
  title?: string;
  kind?: MemoryKind;
  /** Fused rank score from the engine. */
  score: number;
  /** Cosine similarity, when the embedder answered in time. */
  semantic?: number;
  /** Distinct query terms the entry matched. */
  terms?: number;
  injected: boolean;
  reason: string;
}

export interface RecallEntry {
  agentId: string;
  turnId: string;
  /** When the turn was sent, if the transcript still has it. */
  at?: number;
  query: string;
  latency: number;
  tokens: number;
  timedOut: boolean;
  skipped: boolean;
  profile: boolean;
  items: RecallItem[];
}

export interface MemoryHealth {
  agents: { id: string; name: string; color?: string; count: number }[];
  shared: { scope: string; count: number }[];
  kinds: { kind: MemoryKind; count: number }[];
  total: number;
  obsolete: number;
  recall: {
    turns: number;
    injected: number;
    p95?: number;
    timeouts: number;
    tokens?: number;
  };
  engine: { embedder?: string; rss?: number };
}

export interface MemoryRevision {
  rev: number;
  note: string;
  at: string;
  author: string;
  title: string;
}

export interface MemoryViewResponse {
  library: MemoryLibrary;
  recalls: RecallEntry[];
  health: MemoryHealth;
  revisions: MemoryRevision[];
}

/** One engine operation, as it starts and as it ends. */
export interface MemoryActivity {
  id: string;
  operation: "recall" | "save" | "update" | "forget" | "move";
  phase: "started" | "completed" | "failed";
  agentId: string;
  at: number;
  latency?: number;
  injected?: number;
  refused?: string;
}

/** Results of the operator's write tools, as the renderer reads them. */
export const memoryWriteResult = z.looseObject({
  refused: z.string().optional(),
  saved: z.looseObject({ id: memoryId }).nullable().optional(),
  moved: z.looseObject({ id: memoryId }).nullable().optional(),
  similar: z.array(z.looseObject({ title: z.string() })).optional(),
});
