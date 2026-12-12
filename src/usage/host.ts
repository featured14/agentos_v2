import { randomUUID } from "node:crypto";
import { getPriority, setPriority } from "node:os";
import { mkdir, realpath } from "node:fs/promises";
import { join } from "node:path";
import { Bus } from "../core/bus";
import { childBus } from "../core/process-module";
import { sweepGroup } from "../core/process-group";
import { clearPollCredentials, pollerId, savePollRefresh } from "./credentials";
import { seatbeltLauncher } from "../core/seatbelt";
import { readCodexUsage } from "./codex";
import {
  pollRequest,
  pollReply,
  pollEvent,
  type PollRequest,
  type PollReply,
  type PollEvent,
} from "./protocol";

// Lower priority before accepting work, preserving an already-niced parent.
// The CLI and its descendants inherit the resulting niceness.
if (getPriority(0) < 10) setPriority(0, 10);
const bus = childBus(
  (send) =>
    new Bus<PollRequest, PollReply, PollEvent>(
      send,
      pollRequest,
      pollReply,
      pollEvent,
    ),
);
const pending = new Map<
  string,
  { abort: AbortController; work: Promise<PollReply> }
>();
let settings: Extract<PollRequest, { type: "start" }>["settings"];
let sweeping = Promise.resolve();
let visible = true;
let lastPrune = 0;
function tick() {
  const prune = Date.now() - lastPrune >= 60_000;
  if (prune) lastPrune = Date.now();
  if (visible || prune) bus.emit({ type: "tick", poll: visible, prune });
}
let timer: NodeJS.Timeout;
bus.onRequest = async (request) => {
  switch (request.type) {
    case "start":
      await clearPollCredentials(request.settings.data);
      settings = request.settings;
      clearInterval(timer);
      // A minute cadence also services retention; the broker rate limits
      // each account to five minutes (one minute after a completed turn).
      timer = setInterval(tick, 60_000);
      setImmediate(tick);
      return { type: "ready" };
    case "visible":
      visible = request.visible;
      if (visible) tick();
      return { type: "ok" };
    case "cancel": {
      const current = pending.get(request.accountId);
      current?.abort.abort();
      await current?.work.catch(() => undefined);
      return { type: "ok" };
    }
    case "poll": {
      const { target } = request;
      if (!settings || pending.has(target.accountId))
        throw new Error("Poll unavailable");
      const abort = new AbortController();
      const work = (async (): Promise<PollReply> => {
        let credential: Parameters<typeof savePollRefresh>[0] | undefined;
        let reply: PollReply = { type: "poll-failed" };
        try {
          const home = join(settings.data, "agent-workspaces", pollerId);
          await mkdir(home, { recursive: true, mode: 0o700 });
          const cwd = await realpath(home);
          const prepare = seatbeltLauncher(
            settings.data,
            settings.home,
            settings.app,
            settings,
          );
          const prepared = await prepare({
            agentId: pollerId,
            accountId: target.accountId,
            cwd,
            bin: target.bin,
            env: target.env,
            folders: [],
            fullAccess: false,
            readOnlyHome: true,
            stateNonce: randomUUID(),
          });
          credential = prepared.disposableCredential;
          abort.signal.throwIfAborted();
          const result = await readCodexUsage(
            target.bin,
            { cwd, env: prepared.env, signal: abort.signal, group: "inherit" },
            (args) =>
              prepared.launch(
                { bin: target.bin, args },
                { agentId: pollerId, revisionId: "", cwd },
              ),
          );
          reply = { type: "quota", result };
        } catch {
          // A failed or cancelled quota read can still have refreshed auth.
        }
        // Wait for the CLI and its orphaned helpers before reading the copy.
        // The account stays reserved until write-back and cleanup finish.
        try {
          await (sweeping = sweeping.then(() => sweepGroup(0))).catch(() =>
            process.exit(1),
          );
          if (credential) await savePollRefresh(credential);
        } catch {
          reply = { type: "poll-failed" };
        } finally {
          await clearPollCredentials(settings.data, target.accountId).catch(
            () =>
              // The supervisor reaps the group and sweeps credentials on restart.
              process.exit(1),
          );
        }
        return reply;
      })().finally(() => pending.delete(target.accountId));
      pending.set(target.accountId, { abort, work });
      return work;
    }
  }
};
