import { randomUUID } from "node:crypto";
import { bridge } from "../src/memory/bridge";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  runtimeAdapter,
  unavailableRuntimeLaunch,
} from "../src/core/runtime-adapter";
import type { TurnEvent } from "../src/shared/chat";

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

    it("attaches the same authenticated stdio memory tools", async () => {
      const call = vi.fn().mockResolvedValue({ hits: [{ title: "canary" }] });
      const broker = await bridge(
        { call },
        {
          agentId: randomUUID(),
          turnId: randomUUID(),
          session: randomUUID(),
          runtime,
          model: turn.model,
          origin: "user",
          grants: [],
        },
        async () => [],
        ["private-canary"],
      );
      try {
        const denied = await fetch(broker.env.AGENTOS_MEMORY_URL, {
          method: "POST",
          headers: {
            Authorization: "Bearer " + broker.env.AGENTOS_MEMORY_TOKEN,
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
          (await fetch(broker.env.AGENTOS_MEMORY_URL, { method: "POST" }))
            .status,
        ).toBe(404);
        expect(
          await adapter.run(
            {
              ...turn,
              prompt: "memory-contract",
              env: broker.env,
              memoryBridge: {
                command: process.execPath,
                script: resolve("out/memory/stdio.js"),
              },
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
