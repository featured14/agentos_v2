/* Pure display helpers for the memory views (unit-tested). */
import type {
  MemoryAgentSummary,
  MemoryKind,
  MemoryRecord,
  RecallItem,
} from "../../shared/memory";

export const kindLabel = (kind: MemoryKind) =>
  kind[0]!.toUpperCase() + kind.slice(1);

export const scopeLabel = (scope: string) =>
  scope === "private"
    ? "Private"
    : scope
        .split("-")
        .map((word, i) => (i ? word : word[0]!.toUpperCase() + word.slice(1)))
        .join(" ");

/** "Mira · Private" for a private entry, the scope name for a shared one. */
export function ownerLabel(
  memory: Pick<MemoryRecord, "owner" | "scope">,
  agents: Pick<MemoryAgentSummary, "id" | "name">[],
) {
  if (memory.owner.type === "shared")
    return `Shared · ${scopeLabel(memory.scope)}`;
  const { agentId } = memory.owner;
  const name = agents.find((agent) => agent.id === agentId)?.name ?? "Agent";
  return `${name} · Private`;
}

/** Where the operator can move an entry: a private one (through its owner)
 *  to every project or to a shared scope its owner writes; a shared one to
 *  the private store of an agent that writes its scope, or to another scope
 *  that agent writes. */
export function moveTargets(
  memory: Pick<MemoryRecord, "owner" | "scope" | "project">,
  agents: Pick<MemoryAgentSummary, "id" | "name" | "grants">[],
) {
  const targets: {
    value: string;
    label: string;
    agentId: string;
    to: string;
  }[] = [];
  const seen = new Set<string>([memory.scope]);
  const shared = (agent: (typeof agents)[number]) => {
    for (const grant of agent.grants)
      if (grant.write && !seen.has(grant.scope)) {
        seen.add(grant.scope);
        targets.push({
          value: `${agent.id}:${grant.scope}`,
          label: `Shared · ${scopeLabel(grant.scope)}`,
          agentId: agent.id,
          to: grant.scope,
        });
      }
  };
  if (memory.owner.type === "agent") {
    const { agentId } = memory.owner;
    const owner = agents.find((agent) => agent.id === agentId);
    if (!owner) return targets;
    if (memory.project)
      targets.push({
        value: `${owner.id}:private`,
        label: `${owner.name} · Private, every project`,
        agentId: owner.id,
        to: "private",
      });
    shared(owner);
    return targets;
  }
  const writers = agents.filter((agent) =>
    agent.grants.some((grant) => grant.scope === memory.scope && grant.write),
  );
  for (const agent of writers)
    targets.push({
      value: `${agent.id}:private`,
      label: `${agent.name} · Private`,
      agentId: agent.id,
      to: "private",
    });
  for (const agent of writers) shared(agent);
  return targets;
}

const day = new Intl.DateTimeFormat(undefined, {
  day: "numeric",
  month: "short",
});
const stamp = new Intl.DateTimeFormat(undefined, {
  day: "numeric",
  month: "short",
  hour: "2-digit",
  minute: "2-digit",
});
export const shortDate = (value: string | number) =>
  day.format(new Date(value));
export const dateTime = (value: string | number) =>
  stamp.format(new Date(value));

/** The score shown beside a recalled memory: the cosine when the embedder
 *  answered, otherwise the number of matched terms. */
export function scoreLabel(item: Pick<RecallItem, "semantic" | "terms">) {
  if (item.semantic !== undefined) return item.semantic.toFixed(2);
  if (item.terms !== undefined)
    return `${item.terms} ${item.terms === 1 ? "term" : "terms"}`;
  return "—";
}

export const provenanceLabel = (provenance: MemoryRecord["provenance"]) =>
  provenance.author === "user"
    ? "You · Direct instruction"
    : `${provenance.author} saved it · ${provenance.runtime}${
        provenance.model && provenance.model !== "none"
          ? ` / ${provenance.model}`
          : ""
      }`;

export interface LibraryFilter {
  /** "all", an agent id or "shared". */
  who: string;
  scope: string;
  kind: string;
  query: string;
  status: "active" | "pending" | "obsolete" | "any";
}

export const defaultFilter: LibraryFilter = {
  who: "all",
  scope: "all",
  kind: "all",
  query: "",
  status: "active",
};

/** Plain substring matching over title, content, why and tags: the operator
 *  library filter, separate from the engine's recall ranking. */
export function filterMemories(
  memories: MemoryRecord[],
  filter: LibraryFilter,
) {
  const words = filter.query.toLowerCase().split(/\s+/).filter(Boolean);
  return memories.filter((memory) => {
    if (filter.status !== "any" && memory.status !== filter.status)
      return false;
    if (filter.who === "shared" && memory.owner.type !== "shared") return false;
    if (
      filter.who !== "all" &&
      filter.who !== "shared" &&
      !(memory.owner.type === "agent" && memory.owner.agentId === filter.who)
    )
      return false;
    if (filter.scope !== "all" && memory.scope !== filter.scope) return false;
    if (filter.kind !== "all" && memory.kind !== filter.kind) return false;
    if (!words.length) return true;
    const text = [
      memory.title,
      memory.content,
      memory.why ?? "",
      ...memory.tags,
    ]
      .join(" ")
      .toLowerCase();
    return words.every((word) => text.includes(word));
  });
}

/** Which fields matched the search, for "Why it matched". */
export function matchedFields(memory: MemoryRecord, query: string) {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const fields: [string, string][] = [
    ["title", memory.title],
    ["content", memory.content],
    ["why", memory.why ?? ""],
    ["tags", memory.tags.join(" ")],
  ];
  return fields
    .filter(([, text]) =>
      words.some((word) => text.toLowerCase().includes(word)),
    )
    .map(([name]) => name);
}

/** Groups and colours for the graph: by owning agent (and Shared) or by scope. */
export function graphModel(
  memories: MemoryRecord[],
  agents: Pick<MemoryAgentSummary, "id" | "name" | "color">[],
  by: "agent" | "scope",
  colour: (agent?: string) => number,
) {
  const groups: { key: string; label: string; color: number }[] = [];
  const groupOf = new Map<string, number>();
  const palette = [0x55d9e2, 0xc6b6ff, 0xffc478, 0x9ad6a9, 0xffa3a3, 0x8ab4ff];
  const add = (key: string, label: string, color: number) => {
    let g = groupOf.get(key);
    if (g === undefined) {
      g = groups.length;
      groups.push({ key, label, color });
      groupOf.set(key, g);
    }
    return g;
  };
  const nodes = memories.map((memory) => {
    let group: number;
    if (by === "scope")
      group = add(
        memory.scope,
        scopeLabel(memory.scope),
        palette[groupOf.size % palette.length]!,
      );
    else if (memory.owner.type === "shared")
      group = add("shared", "Shared", 0x9ad6a9);
    else {
      const { agentId } = memory.owner;
      const agent = agents.find((entry) => entry.id === agentId);
      group = add(agentId, agent?.name ?? "Agent", colour(agent?.color));
    }
    return {
      id: memory.id,
      label: memory.title,
      group,
      color: groups[group]!.color,
    };
  });
  const index = new Map(memories.map((memory, i) => [memory.id, i]));
  const links: [number, number][] = [];
  memories.forEach((memory, i) => {
    for (const link of memory.links) {
      const j = index.get(link.id);
      if (j !== undefined && j !== i) links.push([i, j]);
    }
  });
  return {
    nodes,
    groups: groups.map(({ label, color }) => ({ label, color })),
    links,
  };
}
