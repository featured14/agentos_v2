import { z } from "zod";
import type { HistoryReader } from "../shared/chat";
import { allOrigins, defineTool, type ToolSpec } from "../tools/catalogue";
import {
  descriptions,
  privateSpans,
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

/** Standing guidance a memory tool adds to the tool-use preamble. */
const guidance: Partial<Record<Tool, readonly string[]>> = {
  memory_save: [
    'Saving a memory: choose the scope each time. "everyone" (shared): facts about the user, their preferences, how AgentOS works, conventions all agents need. "private": your own project work. Don\'t default to private; when unsure about something general, propose shared (the user approves it).',
  ],
};

/** The most used memory tools load up front; the rest may be deferred. */
const hot = new Set<Tool>(["memory_search", "memory_get"]);

/** The memory family: memory and own-history tools, served by the kernel's
 *  memory engine and the agent's remembered chat history. */
export function memoryTools(
  memory: Pick<MemoryService, "call">,
  history: Pick<HistoryReader, "turn" | "search">,
): ToolSpec[] {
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
    if (!match || !z.uuid().safeParse(match[1]).success) return { entry: null };
    const turn = await history.turn(match[1]!);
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
    const hits: { source: string }[] =
      !input.kinds || input.kinds.includes("message")
        ? await history.search({
            query: input.query,
            limit,
            ...(input.since && { since: input.since }),
            ...(input.until && { until: input.until }),
          })
        : [];
    if (hits.length >= limit) return { hits };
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
    guidance: guidance[name],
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
    viaEngine("memory_move"),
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
