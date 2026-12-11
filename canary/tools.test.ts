// Opt-in real-CLI canary (`npm run canary:tools`): asks the real Claude and
// Codex CLIs neutral questions through runTurn with the agentos tool bridge
// and checks that the bridge served them `now` and that they used no shell.
//
// By default each turn runs under the app's Seatbelt launcher, in a
// throwaway data folder shaped like the app's, signed in with a dedicated
// canary login (AGENTOS_CANARY_CODEX_AUTH, AGENTOS_CANARY_CLAUDE_TOKEN; see
// "Runtime canary" in docs/agent-definitions.md). A runtime without one is
// skipped. Needs an unconfined macOS host and the network.
//
// AGENTOS_CANARY_UNSANDBOXED=1 runs the CLIs outside Seatbelt instead, with
// their own logins (HOME, CODEX_HOME) and their usual full-access flags in a
// temporary workspace, where a model could touch host files.
//
// It logs the time to the first `now` the bridge served. With
// AGENTOS_CANARY_DEFERRED=1 it removes the hot-tool switches (Claude's
// per-tool alwaysLoad, Codex's per-server omit_tools_from) to measure the
// deferred path for comparison.
import { randomUUID } from "node:crypto";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { beforeAll, expect, it, vi } from "vitest";
import { runTurn, type SandboxPrepare } from "../src/agent/chat-turn";
import type { TurnEvent } from "../src/shared/chat";
import { ToolCatalogue } from "../src/tools/catalogue";
import {
  canaryAccount,
  canaryBin,
  canaryData,
  canaryLogin,
  canarySeatbelt,
  sweepCanaryRuns,
} from "./fixtures";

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

const unsandboxed = process.env.AGENTOS_CANARY_UNSANDBOXED === "1";
const deferred = process.env.AGENTOS_CANARY_DEFERRED === "1";
// Successful tool calls at the bridge, with their time.
const served: { name: string; at: number }[] = [];

beforeAll(async () => {
  if (!unsandboxed) await sweepCanaryRuns();
  const call = ToolCatalogue.prototype.call;
  vi.spyOn(ToolCatalogue.prototype, "call").mockImplementation(async function (
    this: ToolCatalogue,
    context,
    name,
    args,
  ) {
    const value = await call.call(this, context, name, args);
    served.push({ name, at: Date.now() });
    return value;
  });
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

const strip = (args: string[]) =>
  deferred
    ? args.map((arg) => arg.replace(',omit_tools_from=["deferred"]', ""))
    : args;

// Outside Seatbelt: the launcher runs the CLI directly with the turn env.
const plain: SandboxPrepare = async ({ env }) => ({
  env: { ...env },
  launch: ({ bin, args }) => ({ bin, args: strip(args) }),
});

// The app's Seatbelt launcher for `data`, with the deferred switch applied
// to the CLI's arguments before they are wrapped.
const seatbelt =
  (data: string): SandboxPrepare =>
  async (turn) => {
    const prepared = await canarySeatbelt(data)(turn);
    return {
      ...prepared,
      launch: (command, context) =>
        prepared.launch({ ...command, args: strip(command.args) }, context),
    };
  };

// Where a turn runs: its sandbox, workspace root and runtime launch.
async function setup(runtime: "claude" | "codex") {
  if (unsandboxed) {
    const root = await realpath(
      await mkdtemp(join(tmpdir(), "agentos-canary-")),
    );
    return {
      root,
      sandbox: plain,
      workspaceRoot: root,
      // The CLI's own login: HOME for Claude, CODEX_HOME for Codex.
      launch: async () => ({
        bin: await realpath(canaryBin[runtime]),
        env: {
          PATH: process.env.PATH,
          HOME: homedir(),
          USER: process.env.USER,
          TMPDIR: tmpdir(),
          LANG: "en_US.UTF-8",
          ...(runtime === "codex" && {
            CODEX_HOME: process.env.CODEX_HOME ?? join(homedir(), ".codex"),
          }),
        },
      }),
    };
  }
  const root = await canaryData();
  return {
    root,
    sandbox: seatbelt(root),
    workspaceRoot: join(root, "agent-workspaces"),
    // The app's chat environment for a dedicated canary account.
    launch: async ({ accountId }: { accountId: string }) => ({
      bin: canaryBin[runtime],
      env: await canaryAccount(root, runtime, accountId, canaryLogin[runtime]),
    }),
  };
}

for (const { runtime, model, shell } of runtimes)
  for (const question of questions)
    it.skipIf(!unsandboxed && !canaryLogin[runtime])(
      `${runtime} calls now for "${question}"`,
      { timeout: 180_000 },
      async () => {
        const { root, sandbox, workspaceRoot, launch } = await setup(runtime);
        const events: TurnEvent[] = [];
        served.length = 0;
        const started = Date.now();
        try {
          const agentId = randomUUID();
          await runTurn({
            agentId,
            request: {
              agentId,
              chatId: randomUUID(),
              turnId: randomUUID(),
              prompt: question,
            },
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
              history: {
                last: async () => null,
                turn: async () => null,
                search: async () => [],
              },
              save: async () => true,
              record: async () => true,
              launch,
            },
            sandbox,
            workspaceRoot,
            toolHelper: resolve("out/tools/agentos-mcp"),
            signal: AbortSignal.timeout(170_000),
            emit: (event) => events.push(event),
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
        const clock = served.find(({ name }) => name === "now");
        console.log(
          JSON.stringify({
            runtime,
            mode: deferred ? "deferred" : "hot",
            sandbox: unsandboxed ? "none" : "seatbelt",
            question,
            tools: kinds,
            // Milliseconds from the turn's start to the first `now` served.
            nowMs: clock ? clock.at - started : undefined,
            totalMs: Date.now() - started,
            final,
            errors: events.filter((event) => event.type === "error"),
          }),
        );
        expect(final).toBeDefined();
        // Served by the bridge, not just attempted.
        expect(clock).toBeDefined();
        expect(kinds).toContain("mcp__agentos__now");
        expect(kinds).not.toContain(shell);
      },
    );
