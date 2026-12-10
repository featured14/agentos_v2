import type { SavedChatTurn } from "../shared/chat";
import { allOrigins, defineTool, type ToolSpec } from "../tools/catalogue";
import {
  descriptions,
  privateSpans,
  queryTerms,
  safeText,
  schemas,
  visible,
  type Identity,
  type Input,
  type Tool,
} from "./protocol";
import type { MemoryService } from "./service";

/** Shell habits a memory tool replaces, for the tool-use preamble. */
const preferOver: Partial<Record<Tool, readonly string[]>> = {
  memory_search: ["grepping files for past decisions or preferences"],
  history_search: ["searching transcript or log files"],
};

/** The most used memory tools load up front; the rest may be deferred. */
const hot = new Set<Tool>(["memory_search", "memory_get"]);

/** The memory family: memory and own-history tools, served by the kernel's
 *  memory engine and the agent's chat history. */
export function memoryTools(
  memory: Pick<MemoryService, "call">,
  history: () => Promise<SavedChatTurn[]>,
): ToolSpec[] {
  const ownHistory = async () =>
    (await history()).filter((turn) => !turn.noMemory);
  const engine = (who: Identity, name: Tool, args: unknown) =>
    memory.call({ kind: "tool", who, name, args });

  async function historyGet(who: Identity, { source }: Input<"history_get">) {
    if (/^mem-[a-f0-9]{8}$/.test(source)) {
      const result = await memory.call<{
        memories: { kind: string; scope: string; content: string }[];
      }>({ kind: "tool", who, name: "memory_get", args: { ids: [source] } });
      const match = result.memories.find(
        (m) =>
          (m.kind === "incident" || m.kind === "episode") &&
          m.scope === "private",
      );
      return {
        entry: match
          ? { ...match, content: safeText(match.content).slice(0, 4000) }
          : null,
      };
    }
    const match = /^message:([a-f0-9-]{36}):(user|assistant)$/.exec(source);
    if (!match) return { entry: null };
    const turn = (await ownHistory()).find((t) => t.turnId === match[1]);
    return {
      entry: turn
        ? {
            source,
            content: safeText(
              match[2] === "user" ? turn.prompt : turn.text,
              privateSpans(turn.prompt).map((span) => span.value),
            ).slice(0, 4000),
          }
        : null,
    };
  }

  async function historySearch(who: Identity, input: Input<"history_search">) {
    const limit = input.limit ?? 5;
    const terms = queryTerms(safeText(input.query));
    const hits = [];
    if (terms.length && (!input.kinds || input.kinds.includes("message"))) {
      for (const turn of (await ownHistory()).slice().reverse()) {
        for (const role of ["user", "assistant"] as const) {
          const date = new Date(
            role === "user" ? turn.sentAt : turn.repliedAt,
          ).toISOString();
          if (
            (input.since && date < input.since) ||
            (input.until && date.slice(0, 10) > input.until)
          )
            continue;
          const content = safeText(
            role === "user" ? turn.prompt : turn.text,
            privateSpans(turn.prompt).map((span) => span.value),
          );
          const normalized = content.toLowerCase(),
            index = normalized.indexOf(terms[0] ?? "");
          if (index < 0 || !terms.every((term) => normalized.includes(term)))
            continue;
          hits.push({
            source: "message:" + turn.turnId + ":" + role,
            kind: "message",
            date,
            snippet: content.slice(Math.max(0, index - 80), index + 240),
          });
          if (hits.length >= limit) return { hits };
        }
      }
    }
    const kinds = (input.kinds ?? ["incident", "episode"]).filter(
      (kind) => kind === "incident" || kind === "episode",
    );
    if (kinds.length) {
      const experience = await memory.call<{
        hits: { id: string; updated: string }[];
      }>({
        kind: "tool",
        who,
        name: "memory_search",
        args: {
          query: input.query,
          scope: "private",
          kinds,
          since: input.since,
          limit,
        },
      });
      hits.push(
        ...experience.hits
          .filter(
            (hit) => !input.until || hit.updated.slice(0, 10) <= input.until,
          )
          .map((hit) => ({ ...hit, source: hit.id })),
      );
    }
    return { hits: hits.slice(0, limit) };
  }

  const base = <K extends Tool>(name: K) => ({
    name,
    family: "memory",
    description: descriptions[name],
    preferOver: preferOver[name],
    kind: "system" as const,
    core: false,
    hot: hot.has(name),
    // Which origins may call it, by the memory store's own rule.
    origins: allOrigins.filter((origin) => visible({ origin }, name)),
    input: schemas[name],
  });
  const viaEngine = <K extends Tool>(name: K) =>
    defineTool({
      ...base(name),
      run: (input: Input<K>, { who }) => engine(who, name, input),
    });
  return [
    viaEngine("memory_search"),
    viaEngine("memory_get"),
    viaEngine("memory_save"),
    viaEngine("memory_update"),
    viaEngine("memory_forget"),
    defineTool({
      ...base("memory_proposals"),
      // A scheduled (system) turn may list proposals, never act on them.
      allowed: (who, input) =>
        who.origin !== "system" || input.action === "list",
      run: (input, { who }) => engine(who, "memory_proposals", input),
    }),
    defineTool({
      ...base("history_search"),
      run: (input, { who }) => historySearch(who, input),
    }),
    defineTool({
      ...base("history_get"),
      run: (input, { who }) => historyGet(who, input),
    }),
  ];
}
