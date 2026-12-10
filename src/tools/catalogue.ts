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
  description: string;
  /** System tools have no outside credential; connectors use an account. */
  kind: "system" | "connector";
  /** Every agent has a core tool on every turn, with no grant. */
  core: boolean;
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

  list(context: ToolContext) {
    return [...this.tools.values()]
      .filter((spec) => this.visible(context, spec))
      .map(({ name, description, input }) => ({
        name,
        description,
        inputSchema: z.toJSONSchema(input, { io: "input" }),
      }));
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
