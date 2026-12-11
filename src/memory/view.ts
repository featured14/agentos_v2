import { randomUUID } from "node:crypto";
import type {
  MemoryAgentSummary,
  MemoryHealth,
  MemoryKind,
  MemoryRecord,
  MemoryRevision,
  MemoryViewRequest,
  MemoryViewResponse,
  RecallEntry,
  RecallItem,
  ShareReview,
} from "../shared/memory";
import { queryTerms, type Identity } from "./protocol";
import type { Memory, Recall, Store } from "./store";

/** A recall log row with the agent it belongs to. */
export type LogRow = { agentId: string; turn: string; recall: Recall };
/** When each turn was sent, by turn id. */
export type TurnTimes = ReadonlyMap<string, number>;

// Mirrors the engine's injection rule (see docs/memory-m1.md) so the UI can
// say why a candidate was or was not injected. Thresholds match store.ts.
const SEMANTIC_SUPPORT = 0.5;
const SEMANTIC_ONLY = 0.6;
type Scores = Recall["candidates"][number];

function relevant({ keyword, terms = 0, semantic }: Scores, count: number) {
  const lexical = keyword !== undefined && terms >= Math.min(2, count);
  if (semantic === undefined) return lexical;
  return (
    semantic >= SEMANTIC_ONLY ||
    lexical ||
    (keyword !== undefined && semantic >= SEMANTIC_SUPPORT)
  );
}

/** A short, plain reason for one recall candidate. */
export function recallReason(
  candidate: Scores,
  injected: boolean,
  termCount: number,
) {
  const { terms = 0, semantic, keyword } = candidate;
  const cosine = semantic === undefined ? "" : semantic.toFixed(2);
  const lexical =
    keyword === undefined
      ? ""
      : termCount <= 1 && terms >= 1
        ? "Matched the query term"
        : `Matched ${terms} query ${terms === 1 ? "term" : "terms"}`;
  if (injected) {
    if (semantic !== undefined && semantic >= SEMANTIC_ONLY)
      return lexical
        ? `${lexical} and a strong semantic match (${cosine})`
        : `Strong semantic match (${cosine})`;
    if (semantic !== undefined && semantic >= SEMANTIC_SUPPORT && lexical)
      return `${lexical} with semantic support (${cosine})`;
    return lexical || "Matched the query";
  }
  if (relevant(candidate, termCount))
    return "Relevant, but not injected: already recalled in this session, past the five-item limit or over the token budget";
  return lexical
    ? `${lexical}, below the evidence threshold`
    : `Weak semantic match (${cosine || "none"}), below the threshold`;
}

/** Shapes one recall log entry for display. Considered-but-not-injected
 *  candidates are capped so a busy store doesn't flood the trace. */
export function shapeRecall(
  row: LogRow,
  titles: ReadonlyMap<string, Pick<Memory, "title" | "kind">>,
  times: TurnTimes,
  considered = 5,
): RecallEntry {
  const { recall } = row;
  const injected = new Set(recall.injected.map((item) => item.id));
  const count = queryTerms(recall.query).length;
  const items: RecallItem[] = [];
  let skipped = 0;
  for (const candidate of [...recall.candidates].sort(
    (a, b) => b.score - a.score,
  )) {
    const used = injected.has(candidate.id);
    if (!used && skipped++ >= considered) continue;
    const memory = titles.get(candidate.id);
    items.push({
      id: candidate.id,
      ...(memory && { title: memory.title, kind: memory.kind }),
      score: candidate.score,
      ...(candidate.semantic !== undefined && {
        semantic: candidate.semantic,
      }),
      ...(candidate.terms !== undefined && { terms: candidate.terms }),
      injected: used,
      reason: recallReason(candidate, used, count),
    });
  }
  // Injected first, in the order the engine injected them.
  const order = recall.injected.map((item) => item.id);
  items.sort(
    (a, b) =>
      Number(b.injected) - Number(a.injected) ||
      (a.injected ? order.indexOf(a.id) - order.indexOf(b.id) : 0) ||
      b.score - a.score,
  );
  const at = times.get(row.turn);
  return {
    agentId: row.agentId,
    turnId: row.turn,
    ...(at !== undefined && { at }),
    query: recall.query,
    latency: Math.round(recall.latency),
    tokens: recall.tokens,
    timedOut: !!recall.timedOut,
    skipped: !!recall.skipped,
    profile: recall.profile !== undefined,
    items,
  };
}

/** How often each entry was injected, and the newest turn that used it. */
export function recallUsage(rows: LogRow[], times: TurnTimes) {
  const usage = new Map<string, { count: number; last?: number }>();
  for (const { turn, recall } of rows)
    for (const { id } of recall.injected) {
      const entry = usage.get(id) ?? { count: 0 };
      entry.count++;
      const at = times.get(turn);
      if (at !== undefined && (entry.last === undefined || at > entry.last))
        entry.last = at;
      usage.set(id, entry);
    }
  return usage;
}

/** One entry per stored memory across the agents in view. Shared entries
 *  are listed once, editable when some agent in view may write the scope. */
export function shapeLibrary(
  agents: MemoryAgentSummary[],
  stores: { agentId: string; memories: Memory[] }[],
  usage: ReturnType<typeof recallUsage>,
): MemoryRecord[] {
  const names = new Map(agents.map((agent) => [agent.id, agent.name]));
  const records = new Map<string, MemoryRecord>();
  for (const { agentId, memories } of stores) {
    const agent = agents.find((entry) => entry.id === agentId);
    if (!agent) continue;
    for (const memory of memories) {
      if (memory.status === "forgotten") continue;
      const shared = memory.scope !== "private";
      const writer = shared
        ? agents.find((entry) =>
            entry.grants.some(
              (grant) => grant.scope === memory.scope && grant.write,
            ),
          )
        : agent;
      const existing = records.get(memory.id);
      if (existing && (existing.writable || !writer)) continue;
      const { provenance: source } = memory;
      records.set(memory.id, {
        id: memory.id,
        rev: memory.rev,
        title: memory.title,
        content: memory.content,
        ...(memory.why && { why: memory.why }),
        kind: memory.kind,
        scope: memory.scope,
        ...(memory.project && { project: memory.project }),
        status: memory.status,
        pinned: memory.pinned,
        tags: memory.tags ?? [],
        owner: shared
          ? { type: "shared", scope: memory.scope }
          : { type: "agent", agentId },
        via: writer?.id ?? agentId,
        writable: !!writer,
        updated: memory.updated,
        confirmed: memory.confirmed,
        ...(memory.valid_to && { validTo: memory.valid_to }),
        ...(memory.superseded_by && { supersededBy: memory.superseded_by }),
        provenance: {
          author:
            source.author === "user"
              ? "user"
              : (names.get(source.author) ?? "Another agent"),
          origin: source.origin,
          runtime: source.runtime,
          model: source.model,
          created: source.created,
          ...(source.turn && { turnId: source.turn }),
        },
        links: memory.links.map(({ id, type }) => ({ id, type })),
        recalled: usage.get(memory.id) ?? { count: 0 },
      });
    }
  }
  return [...records.values()].sort((a, b) =>
    b.updated.localeCompare(a.updated),
  );
}

const percentile = (values: number[], p: number) => {
  if (!values.length) return undefined;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil(p * sorted.length) - 1)];
};

export function shapeHealth(
  agents: MemoryAgentSummary[],
  memories: MemoryRecord[],
  rows: LogRow[],
  engine: MemoryHealth["engine"],
): MemoryHealth {
  const active = memories.filter((memory) => memory.status === "active");
  const kinds = new Map<MemoryKind, number>();
  const shared = new Map<string, number>();
  for (const memory of active) {
    kinds.set(memory.kind, (kinds.get(memory.kind) ?? 0) + 1);
    if (memory.owner.type === "shared")
      shared.set(memory.scope, (shared.get(memory.scope) ?? 0) + 1);
  }
  const ran = rows.filter(({ recall }) => !recall.skipped);
  const tokens = ran.map(({ recall }) => recall.tokens);
  return {
    agents: agents.map(({ id, name, color }) => ({
      id,
      name,
      ...(color && { color }),
      count: active.filter(
        (memory) =>
          memory.owner.type === "agent" && memory.owner.agentId === id,
      ).length,
    })),
    shared: [...shared].map(([scope, count]) => ({ scope, count })),
    kinds: [...kinds]
      .map(([kind, count]) => ({ kind, count }))
      .sort((a, b) => b.count - a.count),
    total: active.length,
    obsolete: memories.filter((memory) => memory.status === "obsolete").length,
    recall: {
      turns: rows.length,
      injected: rows.reduce((sum, row) => sum + row.recall.injected.length, 0),
      ...(ran.length && {
        p95: Math.round(
          percentile(
            ran.map(({ recall }) => recall.latency),
            0.95,
          )!,
        ),
        tokens: Math.round(
          tokens.reduce((sum, value) => sum + value, 0) / tokens.length,
        ),
      }),
      timeouts: rows.filter(({ recall }) => recall.timedOut).length,
    },
    engine,
  };
}

export function shapeRevisions(
  rows: {
    rev: unknown;
    snapshot: Partial<Memory>;
    change_note: unknown;
    provenance: { author?: string };
  }[],
  names: ReadonlyMap<string, string>,
): MemoryRevision[] {
  return rows.map((row) => ({
    rev: Number(row.rev),
    note: String(row.change_note),
    at: String(row.snapshot.updated ?? ""),
    title: String(row.snapshot.title ?? ""),
    author:
      row.provenance.author === "user"
        ? "user"
        : (names.get(row.provenance.author ?? "") ?? "Another agent"),
  }));
}

/** One agent's share requests for its approval cards, oldest first. A
 *  request the agent withdrew before the user decided shows as withdrawn. */
export function shapeReviews(
  agent: Pick<MemoryAgentSummary, "id" | "name">,
  memories: Memory[],
  { turnIds, pendingOnly }: { turnIds?: string[]; pendingOnly?: boolean },
): ShareReview[] {
  const turns = turnIds && new Set(turnIds);
  const byId = new Map(memories.map((memory) => [memory.id, memory]));
  return memories
    .flatMap((memory): ShareReview[] => {
      const { review, provenance: source } = memory;
      if (!review || source.author !== agent.id) return [];
      const state =
        memory.status === "pending"
          ? "pending"
          : (review.decision ?? "withdrawn");
      if (pendingOnly && state !== "pending") return [];
      if (turns && !(source.turn && turns.has(source.turn))) return [];
      const replaced = review.supersedes
        ? byId.get(review.supersedes)
        : undefined;
      const moved =
        state === "approved" && review.request === "move" && review.source
          ? byId.get(review.source.id)
          : undefined;
      const original =
        moved?.status === "obsolete" && moved.superseded_by === memory.id
          ? "retired"
          : moved?.status === "active" && moved.rev !== review.source?.rev
            ? "kept"
            : undefined;
      return [
        {
          id: memory.id,
          rev: memory.rev,
          title: memory.title,
          content: memory.content,
          ...(memory.why && { why: memory.why }),
          ...(memory.tags?.length && { tags: memory.tags }),
          kind: memory.kind,
          scope: memory.scope,
          request: review.request,
          state,
          agentId: agent.id,
          author: agent.name,
          ...(source.turn && { turnId: source.turn }),
          requested: review.requested,
          ...(review.decided && { decided: review.decided }),
          ...(review.supersedes && {
            replaces: {
              id: review.supersedes,
              title: replaced?.title ?? review.supersedes,
              by:
                replaced?.provenance.author === "user"
                  ? "user"
                  : replaced?.provenance.author === agent.id
                    ? "self"
                    : "other",
            },
          }),
          ...(original && { original }),
        },
      ];
    })
    .sort((a, b) => a.requested.localeCompare(b.requested));
}

/** The Memory UI's identity for an agent: an operator, never a chat turn. */
export function operator(
  agentId: string,
  grants: Identity["grants"],
  turnId: string = randomUUID(),
): Identity {
  return {
    agentId,
    turnId,
    session: randomUUID(),
    origin: "user",
    operator: true,
    runtime: "app",
    model: "none",
    grants,
  };
}

/** Recall log entries read per agent for the views. */
const logLimit = 500;

/** A Memory page view, gathered and shaped next to the store (in the memory
 *  worker) so the kernel only forwards the result. */
export type ViewInput = {
  request: MemoryViewRequest;
  /** The enabled main agents in view, from the registry. */
  agents: MemoryAgentSummary[];
  /** When each relevant turn was sent: [turn ID, sentAt]. */
  times: [string, number][];
};

export function memoryView(
  store: Pick<
    Store,
    "list" | "logs" | "profile" | "engine" | "revisions" | "reviews"
  >,
  { request, agents, times: pairs }: ViewInput,
): MemoryViewResponse[keyof MemoryViewResponse] {
  const times = new Map(pairs);
  const gather = (turns?: string[]) => {
    const stores: { agentId: string; memories: Memory[] }[] = [];
    const rows: LogRow[] = [];
    for (const agent of agents) {
      const who = operator(agent.id, agent.grants);
      stores.push({ agentId: agent.id, memories: store.list(who) });
      rows.push(
        ...store
          .logs(who, turns ? turns.length : logLimit, turns)
          .map((row) => ({ ...row, agentId: agent.id })),
      );
    }
    return { stores, rows };
  };
  switch (request.kind) {
    case "library": {
      const { stores, rows } = gather();
      return {
        agents,
        memories: shapeLibrary(agents, stores, recallUsage(rows, times)),
        ...(request.agentId && {
          profile: store.profile(operator(request.agentId, agents[0]!.grants)),
        }),
      };
    }
    case "recalls": {
      const { stores, rows } = gather(request.turnIds);
      const titles = new Map(
        stores.flatMap(({ memories }) =>
          memories.map((entry) => [entry.id, entry] as const),
        ),
      );
      return rows
        .map((row) => shapeRecall(row, titles, times))
        .sort((a, b) => (b.at ?? 0) - (a.at ?? 0));
    }
    case "health": {
      const { stores, rows } = gather();
      return shapeHealth(
        agents,
        shapeLibrary(agents, stores, recallUsage(rows, times)),
        rows,
        store.engine(),
      );
    }
    case "reviews":
      return agents.flatMap((agent) => {
        const who = operator(agent.id, agent.grants);
        // The memories a replacement may name come from the same stores.
        const memories = [...store.reviews(who), ...store.list(who)];
        return shapeReviews(
          agent,
          [...new Map(memories.map((m) => [m.id, m])).values()],
          request,
        );
      });
    case "revisions": {
      const [agent] = agents;
      return shapeRevisions(
        store.revisions(
          operator(agent!.id, agent!.grants),
          request.id,
        ) as Parameters<typeof shapeRevisions>[0],
        new Map([[agent!.id, agent!.name]]),
      );
    }
  }
}
