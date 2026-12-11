import { z } from "zod";
import type { Identity } from "../memory/protocol";

export type Origin = Identity["origin"];
export const allOrigins: readonly Origin[] = ["user", "system", "untrusted"];

/** What a tool call runs with: the host's turn identity (never the model's)
 *  and the turn's grant snapshot of non-core families. */
export type ToolContext = {
  who: Identity;
  families: ReadonlySet<string>;
};

export type ToolSpec<
  I extends z.ZodObject = z.ZodObject,
  O extends z.ZodType = z.ZodType,
> = {
  name: string;
  family: string;
  /** Says when to use the tool, and which shell habit it replaces. */
  description: string;
  /** Shell commands or habits this tool replaces, e.g. "`date`". They feed
   *  the tool-use preamble, so keep each one short. */
  preferOver?: readonly string[];
  /** Standing guidance for the tool-use preamble, one short line each. */
  guidance?: readonly string[];
  /** System tools have no outside credential; connectors use an account. */
  kind: "system" | "connector";
  /** Every agent has a core tool on every turn, with no grant. */
  core: boolean;
  /** Loaded up front on every turn where it is visible, never deferred
   *  behind a runtime's tool search: core tools and the most used families. */
  hot: boolean;
  origins: readonly Origin[];
  input: I;
  output?: O;
  /** A rule beyond origins that needs the parsed input. */
  allowed?(who: Identity, input: z.infer<I>): boolean;
  run(input: z.infer<I>, context: ToolContext): Promise<unknown> | unknown;
};

/** Keeps a spec's input type checked against its run() while storing it. */
export const defineTool = <I extends z.ZodObject, O extends z.ZodType>(
  spec: ToolSpec<I, O>,
) => spec as unknown as ToolSpec;

/** The tools served by one agent's bridge. Families register at start;
 *  each call checks visibility again before validating and running. */
export class ToolCatalogue {
  private readonly tools = new Map<string, ToolSpec>();

  register(specs: readonly ToolSpec[]) {
    const names = new Set(this.tools.keys());
    for (const { name } of specs) {
      if (names.has(name)) throw new Error("Duplicate tool " + name);
      names.add(name);
    }
    for (const spec of specs) this.tools.set(spec.name, spec);
    return this;
  }

  private visible({ who, families }: ToolContext, spec: ToolSpec) {
    return (
      spec.origins.includes(who.origin) &&
      (spec.core || families.has(spec.family))
    );
  }

  private specs(context: ToolContext) {
    return [...this.tools.values()].filter((spec) =>
      this.visible(context, spec),
    );
  }

  list(context: ToolContext) {
    // Registration order and static text only: the list stays byte-stable
    // across turns so the runtimes' prompt caches hit.
    return this.specs(context).map(({ name, description, input, hot }) => ({
      name,
      description,
      inputSchema: z.toJSONSchema(input, { io: "input" }),
      // Claude Code defers MCP tools behind its tool search unless a tool
      // asks to load up front. Codex only has a per-server switch, which its
      // runtime adapter sets, and ignores this.
      ...(hot && { _meta: { "anthropic/alwaysLoad": true } }),
    }));
  }

  /** The runtime-neutral tool-use preamble for one turn, generated from the
   *  tools that turn can see (never from the persona). Empty without tools. */
  preamble(context: ToolContext) {
    const specs = this.specs(context);
    if (!specs.length) return "";
    return [
      "<agentos_tools>",
      "Use the tools of the `agentos` server first. Use the shell only when no AgentOS tool fits.",
      ...specs.flatMap(({ name, preferOver }) =>
        preferOver?.length
          ? [`- Call \`${name}\` instead of ${preferOver.join(" or ")}.`]
          : [],
      ),
      ...specs.flatMap(({ guidance }) =>
        (guidance ?? []).map((line) => `- ${line}`),
      ),
      "</agentos_tools>",
      "",
      "",
    ].join("\n");
  }

  async call(context: ToolContext, name: string, args: unknown) {
    const spec = this.tools.get(name);
    if (!spec || !this.visible(context, spec))
      throw new Error("Tool unavailable");
    const input = spec.input.parse(args);
    if (spec.allowed && !spec.allowed(context.who, input))
      throw new Error("Tool unavailable");
    const value = await spec.run(input, context);
    return spec.output ? spec.output.parse(value) : value;
  }
}
