// Opt-in real-CLI canary: asks the real Claude and Codex CLIs neutral
// questions through runTurn with the agentos tool bridge and checks that they
// call `now` instead of a shell. Run with `npm run canary:tools`. It uses the
// CLIs' own logins and the network, and never the AgentOS data folder.
// It logs the time to the first `now` call. AGENTOS_CANARY_DEFERRED=1 removes
// the hot-tool switches (Claude's per-tool alwaysLoad, Codex's per-server
// omit_tools_from) to measure the deferred path for comparison.
import { randomUUID } from "node:crypto";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { beforeAll, expect, it, vi } from "vitest";
import { runTurn, type SandboxPrepare } from "../src/agent/chat-turn";
import type { TurnEvent } from "../src/shared/chat";
import { ToolCatalogue } from "../src/tools/catalogue";

const runtimes = [
  {
    runtime: "claude",
    model: process.env.AGENTOS_CANARY_CLAUDE_MODEL ?? "claude-sonnet-5-5",
    shell: "Bash",
  },
  {
    runtime: "codex",
    model: process.env.AGENTOS_CANARY_CODEX_MODEL ?? "gpt-5.6-luna",
    shell: "command_execution",
  },
] as const;
const questions = ["What time is it?", "What day is it today?"];
const bin = (name: string) => join(homedir(), ".local/bin", name);

const deferred = process.env.AGENTOS_CANARY_DEFERRED === "1";

beforeAll(() => {
  if (!deferred) return;
  const list = ToolCatalogue.prototype.list;
  vi.spyOn(ToolCatalogue.prototype, "list").mockImplementation(function (
    this: ToolCatalogue,
    context,
  ) {
    return list
      .call(this, context)
      .map(({ name, description, inputSchema }) => ({
        name,
        description,
        inputSchema,
      }));
  });
});

// Outside Seatbelt: the launcher runs the CLI directly with the turn env.
const plain: SandboxPrepare = async ({ env }) => ({
  env: { ...env },
  launch: ({ bin, args }) => ({
    bin,
    args: deferred
      ? args.map((arg) => arg.replace(',omit_tools_from=["deferred"]', ""))
      : args,
  }),
});

for (const { runtime, model, shell } of runtimes)
  for (const question of questions)
    it(
      `${runtime} calls now for "${question}"`,
      { timeout: 180_000 },
      async () => {
        const root = await realpath(
          await mkdtemp(join(tmpdir(), "agentos-canary-")),
        );
        const events: TurnEvent[] = [];
        const started = Date.now();
        const at: Record<string, number> = {};
        try {
          const agentId = randomUUID();
          await runTurn({
            agentId,
            request: { agentId, turnId: randomUUID(), prompt: question },
            services: {
              agent: async () =>
                ({
                  agent: { enabled: true },
                  revision: {
                    id: randomUUID(),
                    definition: {
                      kind: "main",
                      config: {
                        runtime,
                        accountId: randomUUID(),
                        model,
                        effort: "low",
                        folders: [],
                        fullAccess: false,
                        persona: "",
                      },
                    },
                  },
                }) as never,
              session: async () => null,
              history: async () => [],
              save: async () => true,
              record: async () => true,
              // The CLI's own login: HOME for Claude, CODEX_HOME for Codex.
              launch: async () => ({
                bin: await realpath(bin(runtime)),
                env: {
                  PATH: process.env.PATH,
                  HOME: homedir(),
                  USER: process.env.USER,
                  TMPDIR: tmpdir(),
                  LANG: "en_US.UTF-8",
                  ...(runtime === "codex" && {
                    CODEX_HOME:
                      process.env.CODEX_HOME ?? join(homedir(), ".codex"),
                  }),
                },
              }),
            },
            sandbox: plain,
            workspaceRoot: root,
            toolHelper: resolve("out/tools/agentos-mcp"),
            signal: AbortSignal.timeout(170_000),
            emit: (event) => {
              events.push(event);
              const mark =
                event.type === "activity" && event.phase === "started"
                  ? event.kind
                  : event.type;
              at[mark] ??= Date.now() - started;
            },
          });
        } finally {
          await rm(root, { recursive: true, force: true });
        }
        const kinds = events.flatMap((event) =>
          event.type === "activity" && event.phase === "started"
            ? [event.kind]
            : [],
        );
        const final = events.find((event) => event.type === "final");
        console.log(
          JSON.stringify({
            runtime,
            mode: deferred ? "deferred" : "hot",
            question,
            tools: kinds,
            // Milliseconds from the turn's start: CLI ready, first `now`.
            startMs: at.start,
            nowMs: at.mcp__agentos__now,
            totalMs: Date.now() - started,
            final,
          }),
        );
        expect(final).toBeDefined();
        expect(kinds).toContain("mcp__agentos__now");
        expect(kinds).not.toContain(shell);
      },
    );
