import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import type { Identity } from "../src/memory/protocol";
import { memoryTools } from "../src/memory/tools";
import { bridge } from "../src/tools/bridge";
import {
  allOrigins,
  defineTool,
  ToolCatalogue,
  type Origin,
} from "../src/tools/catalogue";
import { clockOutput, clockTools, readClock } from "../src/tools/clock";

const noHistory = { turn: async () => null, search: async () => [] };

const who = (origin: Origin = "user"): Identity => ({
  agentId: randomUUID(),
  turnId: randomUUID(),
  session: randomUUID(),
  origin,
  runtime: "codex",
  model: "test-model",
  grants: [],
});
const names = (tools: { name: string }[]) => tools.map(({ name }) => name);

const echo = (overrides: Partial<Parameters<typeof defineTool>[0]> = {}) =>
  defineTool({
    name: "echo",
    family: "test",
    description: "Echo a word.",
    kind: "system",
    core: false,
    hot: false,
    origins: ["user"],
    input: z.strictObject({ word: z.string().max(8) }),
    run: ({ word }) => ({ word }),
    ...overrides,
  });

describe("tool catalogue", () => {
  it("refuses a duplicate tool name and keeps the earlier registration", () => {
    const catalogue = new ToolCatalogue().register([echo()]);
    expect(() =>
      catalogue.register([echo({ name: "other" }), echo({ family: "x" })]),
    ).toThrow("Duplicate tool echo");
    // Nothing of a refused family is registered.
    expect(
      names(catalogue.list({ who: who(), families: new Set(["test", "x"]) })),
    ).toEqual(["echo"]);
    // A name repeated within one batch is refused too, before any insert.
    expect(() =>
      catalogue.register([
        echo({ name: "twin" }),
        echo({ name: "twin", description: "Second." }),
      ]),
    ).toThrow("Duplicate tool twin");
    expect(
      names(catalogue.list({ who: who(), families: new Set(["test"]) })),
    ).toEqual(["echo"]);
  });

  it("lists and calls a family's tools only when the turn grants it", async () => {
    const catalogue = new ToolCatalogue().register([echo()]);
    const granted = { who: who(), families: new Set(["test"]) };
    const denied = { who: granted.who, families: new Set<string>() };
    expect(catalogue.list(granted)).toEqual([
      {
        name: "echo",
        description: "Echo a word.",
        inputSchema: expect.objectContaining({
          type: "object",
          properties: { word: expect.objectContaining({ type: "string" }) },
          additionalProperties: false,
        }),
      },
    ]);
    expect(catalogue.list(denied)).toEqual([]);
    await expect(
      catalogue.call(granted, "echo", { word: "hi" }),
    ).resolves.toEqual({ word: "hi" });
    await expect(
      catalogue.call(denied, "echo", { word: "hi" }),
    ).rejects.toThrow("Tool unavailable");
    await expect(catalogue.call(granted, "missing", {})).rejects.toThrow(
      "Tool unavailable",
    );
  });

  it("validates input, origins, extra rules and declared output", async () => {
    const run = vi.fn(() => ({ word: 1 }));
    const catalogue = new ToolCatalogue().register([
      echo(),
      echo({
        name: "typed",
        output: z.strictObject({ word: z.string() }),
        run,
      }),
      echo({
        name: "guarded",
        origins: allOrigins,
        allowed: (identity) => identity.origin !== "system",
      }),
    ]);
    const families = new Set(["test"]);
    const user = { who: who(), families };
    await expect(
      catalogue.call(user, "echo", { word: "hi", extra: 1 }),
    ).rejects.toThrow();
    await expect(
      catalogue.call(user, "echo", { word: "far too long" }),
    ).rejects.toThrow();
    await expect(
      catalogue.call(user, "typed", { word: "hi" }),
    ).rejects.toThrow();
    expect(run).toHaveBeenCalledOnce();
    const untrusted = { who: who("untrusted"), families };
    expect(names(catalogue.list(untrusted))).toEqual(["guarded"]);
    await expect(
      catalogue.call(untrusted, "echo", { word: "hi" }),
    ).rejects.toThrow("Tool unavailable");
    await expect(
      catalogue.call({ who: who("system"), families }, "guarded", {
        word: "hi",
      }),
    ).rejects.toThrow("Tool unavailable");
  });

  it("serves core tools on every origin regardless of the turn's grants", async () => {
    const catalogue = new ToolCatalogue()
      .register(clockTools(() => new Date(0)))
      .register(memoryTools({ call: vi.fn() }, noHistory));
    for (const origin of allOrigins) {
      const context = { who: who(origin), families: new Set<string>() };
      expect(names(catalogue.list(context))).toEqual(["now"]);
      await expect(catalogue.call(context, "now", {})).resolves.toMatchObject({
        epochMs: 0,
      });
    }
    // The clock takes no arguments.
    await expect(
      catalogue.call({ who: who(), families: new Set() }, "now", {
        zone: "UTC",
      }),
    ).rejects.toThrow();
  });
});

describe("tool-use preamble", () => {
  const full = () =>
    new ToolCatalogue()
      .register(clockTools(() => new Date(0)))
      .register(memoryTools({ call: vi.fn() }, noHistory));
  const memoryOn = new Set(["memory"]);

  it("tells the agent to use AgentOS tools first, with the prefer-over lines of its visible tools", () => {
    expect(full().preamble({ who: who(), families: memoryOn })).toBe(
      [
        "<agentos_tools>",
        "Use the tools of the `agentos` server first. Use the shell only when no AgentOS tool fits.",
        "- Call `now` instead of running `date` or trusting a date already in your system prompt.",
        "- Call `memory_search` instead of grepping files for past decisions or preferences.",
        "- Call `history_search` instead of searching transcript or log files.",
        '- Saving a memory: choose the scope each time. "everyone" (shared): facts about the user, their preferences, how AgentOS works, conventions all agents need. "private": your own project work. Don\'t default to private; when unsure about something general, propose shared (the user approves it).',
        "</agentos_tools>",
        "",
        "",
      ].join("\n"),
    );
  });

  it("follows the turn's origin and grants, and is empty without tools", () => {
    const lines = (origin: Origin, families: Set<string>) =>
      full()
        .preamble({ who: who(origin), families })
        .split("\n")
        .filter((line) => line.startsWith("- "));
    // Memory off: only the core clock.
    expect(lines("user", new Set())).toEqual([
      "- Call `now` instead of running `date` or trusting a date already in your system prompt.",
    ]);
    // An untrusted turn sees only what it may call: never history_search.
    expect(lines("untrusted", memoryOn)).toEqual([
      "- Call `now` instead of running `date` or trusting a date already in your system prompt.",
      "- Call `memory_search` instead of grepping files for past decisions or preferences.",
    ]);
    expect(lines("system", memoryOn)).toEqual(lines("user", memoryOn));
    // A granted tool without preferOver gets no line of its own.
    const plain = new ToolCatalogue().register([echo()]);
    expect(
      plain.preamble({ who: who(), families: new Set(["test"]) }),
    ).toContain("Use the shell only when no AgentOS tool fits.");
    expect(plain.preamble({ who: who(), families: new Set() })).toBe("");
    expect(
      new ToolCatalogue().preamble({ who: who(), families: memoryOn }),
    ).toBe("");
  });

  it("stays within its token budget and every tool says when to use it", () => {
    const catalogue = full();
    const context = { who: who(), families: memoryOn };
    // Sent on every turn: keep it under ~250 tokens (bytes / 3, as recall),
    // with the memory scope guidance.
    expect(
      Buffer.byteLength(catalogue.preamble(context)) / 3,
    ).toBeLessThanOrEqual(250);
    for (const { name, description } of catalogue.list(context))
      expect(description, name).toMatch(/^(Use this|Read )/);
    expect(
      catalogue.list(context).find((t) => t.name === "now")?.description,
    ).toContain("don't run `date`");
  });
});

describe("memory family", () => {
  const catalogue = (call = vi.fn()) =>
    new ToolCatalogue().register(memoryTools({ call }, noHistory));
  const memory = new Set(["memory"]);

  it("keeps the memory tool names, order and origin rules", () => {
    const tools = catalogue();
    expect(names(tools.list({ who: who("user"), families: memory }))).toEqual([
      "memory_search",
      "memory_get",
      "memory_save",
      "memory_update",
      "memory_forget",
      "memory_move",
      "memory_proposals",
      "history_search",
      "history_get",
    ]);
    expect(names(tools.list({ who: who("system"), families: memory }))).toEqual(
      [
        "memory_search",
        "memory_get",
        "memory_save",
        "memory_proposals",
        "history_search",
        "history_get",
      ],
    );
    expect(
      names(tools.list({ who: who("untrusted"), families: memory })),
    ).toEqual(["memory_search", "memory_get"]);
  });

  it("tells the model how to share a memory or change its project scope", () => {
    const listed = catalogue().list({ who: who(), families: memory });
    const schema = (name: string) =>
      listed.find((tool) => tool.name === name)?.inputSchema as {
        properties: Record<string, { description?: string }>;
        required?: string[];
      };
    const move = listed.find((tool) => tool.name === "memory_move");
    expect(move?.description).toMatch(/every agent.*"everyone"/);
    expect(schema("memory_move").required).toEqual(["id", "to", "reason"]);
    expect(Object.keys(schema("memory_move").properties)).toEqual([
      "id",
      "to",
      "global",
      "copy",
      "reason",
    ]);
    for (const field of ["to", "global", "copy"])
      expect(schema("memory_move").properties[field]?.description).toBeTruthy();
    expect(schema("memory_save").properties.scope?.description).toContain(
      '"everyone"',
    );
  });

  it("loads the clock and memory search and get up front, the rest on demand", () => {
    const tools = new ToolCatalogue()
      .register(clockTools())
      .register(memoryTools({ call: vi.fn() }, noHistory));
    const hot = tools
      .list({ who: who(), families: memory })
      .filter((tool) => "_meta" in tool);
    expect(names(hot)).toEqual(["now", "memory_search", "memory_get"]);
    for (const tool of hot)
      expect(tool._meta).toEqual({ "anthropic/alwaysLoad": true });
  });

  it("keeps the tool list and preamble byte-stable across turns", () => {
    // Two turns, different identities and clocks: nothing per-turn may leak
    // into what the runtimes cache.
    const turn = (at: number, origin: Origin = "user") => {
      const tools = new ToolCatalogue()
        .register(clockTools(() => new Date(at)))
        .register(memoryTools({ call: vi.fn() }, noHistory));
      const context = { who: who(origin), families: memory };
      return JSON.stringify([tools.list(context), tools.preamble(context)]);
    };
    expect(turn(0)).toBe(turn(Date.now()));
    expect(turn(0, "system")).toBe(turn(1, "system"));
  });

  it("forwards validated input to the memory engine with the host identity", async () => {
    const call = vi.fn().mockResolvedValue({ hits: [] });
    const user = who();
    await catalogue(call).call(
      { who: user, families: memory },
      "memory_search",
      {
        query: "  canary  ",
      },
    );
    expect(call).toHaveBeenCalledWith({
      kind: "tool",
      who: user,
      name: "memory_search",
      args: { query: "canary" },
    });
  });

  it("lets a system turn list proposals but never act on them", async () => {
    const call = vi.fn().mockResolvedValue({ proposals: [] });
    const tools = catalogue(call);
    const system = { who: who("system"), families: memory };
    await tools.call(system, "memory_proposals", { action: "list" });
    await expect(
      tools.call(system, "memory_proposals", { action: "accept", id: "p1" }),
    ).rejects.toThrow("Tool unavailable");
    expect(call).toHaveBeenCalledOnce();
  });
});

describe("clock", () => {
  // 2026-12-10 20:40:27.897 UTC, a Thursday.
  const at = new Date(Date.UTC(2026, 11, 10, 20, 40, 27, 897));

  it("reports the v1 now shape in the host time zone", () => {
    const value = readClock(at, "Europe/Bucharest");
    expect(value).toEqual({
      localIso: "2026-12-10T22:40:27.897+02:00",
      timeZone: "Europe/Bucharest",
      weekday: "Thursday",
      localText: "Thursday, 2026-12-10 22:40:27 Europe/Bucharest (UTC+02:00)",
      utcIso: "2026-12-10T20:40:27.897Z",
      epochMs: at.getTime(),
    });
    expect(clockOutput.parse(value)).toEqual(value);
  });

  it("formats negative, fractional and zero offsets and the local date", () => {
    expect(readClock(at, "America/St_Johns")).toMatchObject({
      localIso: "2026-12-10T17:10:27.897-03:30",
      weekday: "Thursday",
    });
    expect(readClock(at, "Asia/Kolkata").localIso).toBe(
      "2026-12-11T02:10:27.897+05:30",
    );
    expect(readClock(at, "Asia/Kolkata").weekday).toBe("Friday");
    expect(readClock(at, "UTC").localText).toBe(
      "Thursday, 2026-12-10 20:40:27 UTC (UTC+00:00)",
    );
    // Midnight is 00, not 24.
    expect(
      readClock(new Date(Date.UTC(2026, 6, 1, 21)), "Europe/Bucharest")
        .localIso,
    ).toBe("2026-07-02T00:00:00.000+03:00");
    for (const zone of ["America/St_Johns", "Asia/Kolkata", "UTC"]) {
      const value = readClock(at, zone);
      expect(new Date(value.localIso).getTime()).toBe(at.getTime());
    }
  });

  it("runs as the core now tool from the injected clock", async () => {
    const [now] = clockTools(() => at);
    expect(now).toMatchObject({
      name: "now",
      family: "clock",
      kind: "system",
      core: true,
      origins: ["user", "system", "untrusted"],
    });
    const value = await new ToolCatalogue()
      .register(clockTools(() => at))
      .call({ who: who(), families: new Set() }, "now", {});
    expect(value).toEqual(readClock(at));
  });
});

describe("agentos MCP stdio helper", () => {
  const helper = resolve("out/tools/agentos-mcp");
  const line = (method: string) =>
    JSON.stringify({ jsonrpc: "2.0", id: 1, method }) + "\n";
  // Async: the bridge under test runs in this process's event loop.
  // `open` leaves stdin open after the input, as a CLI would.
  const run = (env: Record<string, string>, input: string, open = false) =>
    new Promise<{ status: number | null; stdout: string }>((done, fail) => {
      const child = spawn(helper, [], { env });
      let stdout = "";
      child.stdout.setEncoding("utf8").on("data", (chunk) => (stdout += chunk));
      child.on("error", fail);
      child.on("close", (status) => done({ status, stdout }));
      child.stdin.on("error", () => {});
      if (open) child.stdin.write(input);
      else child.stdin.end(input);
    });

  it("forwards lines with the turn token and refuses a bad setup, token or size", async () => {
    const broker = await bridge(new ToolCatalogue().register(clockTools()), {
      who: who(),
      families: new Set(),
    });
    try {
      const ok = await run(broker.env, line("ping") + line("tools/list"));
      expect(ok.status).toBe(0);
      expect(
        ok.stdout
          .trim()
          .split("\n")
          .map((reply) => JSON.parse(reply).result),
      ).toEqual([{}, { tools: [expect.objectContaining({ name: "now" })] }]);
      // Bad or missing setup: exits before reading anything.
      for (const env of [
        {},
        { ...broker.env, AGENTOS_TOOLS_URL: "http://example.com:80/mcp" },
        { ...broker.env, AGENTOS_TOOLS_TOKEN: "short" },
      ])
        expect((await run(env, line("ping"))).status).toBe(1);
      // A wrong token is refused by the bridge; the helper stops quietly.
      const wrong = await run(
        { ...broker.env, AGENTOS_TOOLS_TOKEN: "0".repeat(64) },
        line("ping") + line("ping"),
      );
      expect([wrong.status, wrong.stdout]).toEqual([0, ""]);
      // An oversized line ends the session without forwarding it, as
      // soon as it crosses the limit, even with no newline and stdin open.
      const big = await run(
        broker.env,
        JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "x".repeat(70_000),
        }) +
          "\n" +
          line("ping"),
      );
      expect([big.status, big.stdout]).toEqual([0, ""]);
      const endless = await run(broker.env, "x".repeat(70_000), true);
      expect([endless.status, endless.stdout]).toEqual([0, ""]);
    } finally {
      broker.close();
    }
  });

  it("forwards a line of exactly 64 KB and ends at the first byte past it", async () => {
    const broker = await bridge(new ToolCatalogue(), {
      who: who(),
      families: new Set(),
    });
    try {
      const head = '{"jsonrpc":"2.0","id":1,"method":"ping","pad":"';
      const full = head + "x".repeat(65536 - head.length - 2) + '"}';
      expect(full.length).toBe(65536);
      const ok = await run(broker.env, full + "\r\n" + line("ping"));
      expect([ok.status, ok.stdout.trim().split("\n").length]).toEqual([0, 2]);
      // With stdin left open, the helper must not wait for more bytes.
      for (const input of ["x".repeat(65537), "x".repeat(65536) + "\rx"]) {
        const over = await run(broker.env, input, true);
        expect([over.status, over.stdout]).toEqual([0, ""]);
      }
    } finally {
      broker.close();
    }
  });
});
