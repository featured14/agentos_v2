import { randomUUID } from "node:crypto";
import { memoryTools } from "../src/memory/tools";
import { bridge } from "../src/tools/bridge";
import { ToolCatalogue } from "../src/tools/catalogue";
import { clockTools } from "../src/tools/clock";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { codexContext } from "../src/runtimes/codex-context";
import {
  runtimeAdapter,
  unavailableRuntimeLaunch,
} from "../src/core/runtime-adapter";
import type { TurnEvent } from "../src/shared/chat";

const noHistory = { turn: async () => null, search: async () => [] };

const fixture = resolve("tests/fixtures/runtime-chat/cli.mjs");

describe.each(["claude", "codex"] as const)(
  "%s runtime capability contract",
  (runtime) => {
    const turn = {
      bin: fixture,
      model: "test-model",
      effort: "high",
      context: { cwd: process.cwd(), agentId: "agent", revisionId: "revision" },
      env: {},
      prompt: "hello",
      signal: new AbortController().signal,
    };
    const launcher = vi.fn(({ bin, args }) => ({
      bin: process.execPath,
      args: [bin, ...args],
    }));
    const adapter = runtimeAdapter(runtime, launcher);

    if (runtime === "claude") {
      it("reports the last quota event attempt and retains the last valid reading", async () => {
        const observe = vi.fn();
        await adapter.run(
          { ...turn, prompt: "check quota" },
          () => {},
          observe,
        );
        expect(observe).toHaveBeenCalledExactlyOnceWith(
          expect.objectContaining({
            claudeAttempt: { at: expect.any(Number), hasReading: false },
            readings: [
              expect.objectContaining({ window: "fiveHour", used: 0.25 }),
            ],
          }),
        );
      });
    }

    it("streams text and activity before the final message, reports usage, and resumes by ID", async () => {
      const events: TurnEvent[] = [];
      const result = await adapter.run(turn, (event) => events.push(event));
      expect(launcher).toHaveBeenCalledWith(
        expect.objectContaining({ bin: fixture }),
        turn.context,
      );
      expect(events[0]).toEqual({ type: "start" });
      expect(events).toContainEqual(
        expect.objectContaining({
          type: "activity",
          phase: "started",
          kind: runtime === "claude" ? "Bash" : "command_execution",
        }),
      );
      expect(events).toContainEqual(
        expect.objectContaining({ type: "activity", phase: "completed" }),
      );
      expect(
        events
          .filter((event) => event.type === "delta")
          .map(({ text }) => text)
          .join(""),
      ).toBe("Hello world");
      expect(events).toContainEqual({
        type: "usage",
        inputTokens: 10,
        cachedInputTokens: 2,
        outputTokens: 4,
      });
      expect(events.at(-1)).toEqual({ type: "final", text: "Hello world" });
      expect(result?.sessionId).toBe("39d97b84-2c22-4df5-b6d1-1b4e655fbf51");
      expect(
        await adapter.run(
          { ...turn, prompt: "resume", sessionId: result?.sessionId },
          () => {},
        ),
      ).toEqual(result);
    });

    const who = () => ({
      agentId: randomUUID(),
      turnId: randomUUID(),
      session: randomUUID(),
      runtime,
      model: turn.model,
      origin: "user" as const,
      grants: [],
    });
    const toolBridge = { command: resolve("out/tools/agentos-mcp") };
    const memoryNames = [
      "memory_search",
      "memory_get",
      "memory_save",
      "memory_update",
      "memory_forget",
      "memory_move",
      "memory_proposals",
      "history_search",
      "history_get",
    ];

    it("reports the native context after the reply, from the newest model call", async () => {
      // Claude reports it in its stream, Codex in its session log.
      const home = await mkdtemp(join(tmpdir(), "agentos-codex-home-"));
      try {
        const env = runtime === "codex" ? { CODEX_HOME: home } : {};
        const contextOf = async (prompt: string, logs = env) => {
          const events: TurnEvent[] = [];
          await adapter.run({ ...turn, env: logs, prompt }, (event) =>
            events.push(event),
          );
          const context = events.filter((event) => event.type === "context");
          // Before the final message, so a turn saves it with the reply.
          if (context.length)
            expect(events.indexOf(context[0]!)).toBe(events.length - 2);
          return context;
        };
        expect(await contextOf("hello")).toEqual([
          { type: "context", tokens: 10_500, window: 200_000 },
        ]);
        expect(await contextOf("fill")).toEqual([
          { type: "context", tokens: 180_500, window: 200_000 },
        ]);
        if (runtime === "codex") {
          // Without its session log there is nothing to report.
          expect(await contextOf("hello", {})).toEqual([]);
        }
      } finally {
        await rm(home, { recursive: true, force: true });
      }
    });

    it("lists and calls the core now tool through the agentos bridge with no grants", async () => {
      const call = vi.fn();
      const catalogue = new ToolCatalogue()
        .register(clockTools())
        .register(memoryTools({ call }, noHistory));
      const broker = await bridge(catalogue, {
        who: who(),
        families: new Set(),
      });
      try {
        const events: TurnEvent[] = [];
        expect(
          await adapter.run(
            {
              ...turn,
              prompt: "tools-contract",
              env: { ...broker.env, AGENTOS_EXPECT_TOOLS: "now" },
              toolBridge,
            },
            (event) => events.push(event),
          ),
        ).toMatchObject({ text: "Hello world" });
        // The same trace entry on every runtime.
        for (const phase of ["started", "completed"])
          expect(events).toContainEqual({
            type: "activity",
            id: "now",
            kind: "mcp__agentos__now",
            phase,
          });
        expect(call).not.toHaveBeenCalled();
      } finally {
        broker.close();
      }
    });

    it("attaches the same authenticated stdio memory tools", async () => {
      const call = vi.fn().mockResolvedValue({ hits: [{ title: "canary" }] });
      const catalogue = new ToolCatalogue()
        .register(clockTools())
        .register(memoryTools({ call }, noHistory));
      const broker = await bridge(
        catalogue,
        { who: who(), families: new Set(["memory"]) },
        ["private-canary"],
      );
      try {
        const denied = await fetch(broker.env.AGENTOS_TOOLS_URL, {
          method: "POST",
          headers: {
            Authorization: "Bearer " + broker.env.AGENTOS_TOOLS_TOKEN,
          },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "tools/call",
            params: {
              name: "memory_update",
              arguments: {
                id: "mem-01234567",
                expected_rev: 1,
                patch: { content: "echo private-canary" },
                change_note: "fixture edit",
              },
            },
          }),
        });
        expect(await denied.json()).toMatchObject({
          result: { isError: true },
        });
        expect(call).not.toHaveBeenCalled();
        expect(
          (await fetch(broker.env.AGENTOS_TOOLS_URL, { method: "POST" }))
            .status,
        ).toBe(404);
        expect(
          await adapter.run(
            {
              ...turn,
              prompt: "tools-contract",
              env: {
                ...broker.env,
                AGENTOS_EXPECT_TOOLS: ["now", ...memoryNames].join(","),
              },
              toolBridge,
            },
            () => {},
          ),
        ).toMatchObject({ text: "Hello world" });
        expect(call).toHaveBeenCalledWith(
          expect.objectContaining({ kind: "tool", name: "memory_search" }),
        );
      } finally {
        broker.close();
      }
    });

    it("reports unsuccessful exits without returning a session", async () => {
      const emit = vi.fn();
      expect(
        await adapter.run({ ...turn, prompt: "fail" }, emit),
      ).toBeUndefined();
      expect(emit.mock.lastCall).toEqual([
        expect.objectContaining({ type: "error" }),
      ]);
      expect(emit).not.toHaveBeenCalledWith(
        expect.objectContaining({ type: "final" }),
      );
    });

    it("interrupts a live CLI and does not report a final message", async () => {
      const abort = new AbortController();
      const events: TurnEvent[] = [];
      const result = await adapter.run(
        { ...turn, prompt: "interrupt", signal: abort.signal },
        (event) => {
          events.push(event);
          if (event.type === "delta") abort.abort();
        },
      );
      expect(result).toBeUndefined();
      expect(events.at(-1)).toEqual({ type: "interrupted" });
      expect(events.some((event) => event.type === "final")).toBe(false);
    });

    it("accepts multiple lines beyond the previous total output cap", async () => {
      expect(
        await adapter.run({ ...turn, prompt: "large-output" }, () => {}),
      ).toMatchObject({ text: "Hello world" });
    });

    it.each([
      ["long-line", {}, /stdout line larger than 2 MiB/],
      ["interrupt", { idleTimeout: 500 }, /idle time limit/],
      [
        "active",
        { idleTimeout: 500, overallTimeout: 900 },
        /overall turn time limit/,
      ],
    ] as const)(
      "reports a safe reason for %s",
      async (prompt, limits, message) => {
        const emit = vi.fn();
        expect(
          await runtimeAdapter(runtime, launcher, limits).run(
            { ...turn, prompt },
            emit,
          ),
        ).toBeUndefined();
        expect(emit.mock.lastCall).toEqual([
          { type: "error", message: expect.stringMatching(message) },
        ]);
      },
    );

    it("fails closed when the executor is unavailable", async () => {
      const emit = vi.fn();
      expect(
        await runtimeAdapter(runtime, unavailableRuntimeLaunch).run(turn, emit),
      ).toBeUndefined();
      expect(emit.mock.lastCall).toEqual([
        {
          type: "error",
          message: "The sandbox launcher is not available.",
          code: "sandbox-unavailable",
        },
      ]);
    });

    it("fails closed when the launcher rejects a turn", async () => {
      const emit = vi.fn();
      expect(
        await runtimeAdapter(runtime, () => {
          throw new Error("No executor.");
        }).run(turn, emit),
      ).toBeUndefined();
      expect(emit.mock.calls).toEqual([
        [
          {
            type: "error",
            message: "The runtime executor is unavailable.",
            code: "turn-unavailable",
          },
        ],
      ]);
    });
  },
);

it("never follows a linked Codex sessions folder", async () => {
  const home = await mkdtemp(join(tmpdir(), "agentos-codex-home-"));
  const elsewhere = await mkdtemp(join(tmpdir(), "agentos-elsewhere-"));
  try {
    const day = join(elsewhere, "2026", "01", "01");
    await mkdir(day, { recursive: true });
    const usage = { input_tokens: 1, output_tokens: 1 };
    await writeFile(
      join(day, "rollout-x-39d97b84-2c22-4df5-b6d1-1b4e655fbf51.jsonl"),
      JSON.stringify({
        type: "event_msg",
        payload: {
          type: "token_count",
          info: { last_token_usage: usage, model_context_window: 10 },
        },
      }) + "\n",
    );
    await symlink(elsewhere, join(home, "sessions"));
    expect(
      await codexContext(home, "39d97b84-2c22-4df5-b6d1-1b4e655fbf51"),
    ).toBeUndefined();
  } finally {
    await rm(home, { recursive: true, force: true });
    await rm(elsewhere, { recursive: true, force: true });
  }
});
