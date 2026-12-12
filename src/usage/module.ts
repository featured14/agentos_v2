import { z } from "zod";
import { Bus } from "../core/bus";
import { ProcessModule } from "../core/process-module";
import { clearPollCredentials } from "./credentials";
import type { Manifest } from "../core/modules";
import {
  pollEvent,
  pollReply,
  pollRequest,
  type PollEvent,
  type PollReply,
  type PollRequest,
  type PollTarget,
} from "./protocol";

export const usageManifest: Manifest = {
  id: "usage",
  version: "0.1.0",
  dependencies: ["storage"],
  provides: ["usage.polling"],
  requires: ["runtime.storage"],
};

export function loadUsage(options: {
  entry: string;
  settings: Extract<PollRequest, { type: "start" }>["settings"];
  tick(event: PollEvent): void;
  changed?(): void;
}) {
  let visible = true;
  let enabled = false;
  let healthy = false;
  let stopping: Promise<void> | undefined;
  let recovery: NodeJS.Timeout | undefined;
  const active = new Map<string, AbortSignal>();
  const cancellations = new Map<string, Promise<void>>();
  const child = new ProcessModule<
    PollRequest,
    PollReply,
    PollEvent,
    never,
    never
  >({
    entry: options.entry,
    env: { PATH: "/usr/bin:/bin" },
    bus: (send) => new Bus(send, pollRequest, pollReply, pollEvent, z.never()),
    hello: { type: "start", settings: options.settings },
    ready: (reply) => reply.type === "ready",
    onEvent: (event) => options.tick(event),
    onStatus: (status) => {
      const running = status.state === "running";
      if (running)
        void child.request({ type: "visible", visible }).catch(() => undefined);
      if (healthy !== running) {
        healthy = running;
        options.changed?.();
      }
      if (status.state === "offline") {
        if (status.pid === null) active.clear();
        else scheduleRecovery();
      }
    },
    termGraceMs: 0,
  });

  function scheduleRecovery() {
    if (!enabled || recovery) return;
    recovery = setTimeout(() => {
      recovery = undefined;
      if (
        enabled &&
        child.status.state === "offline" &&
        child.status.pid !== null
      )
        void restartAfterCleanup().catch(scheduleRecovery);
    }, 1000);
    recovery.unref();
  }

  function restartAfterCleanup() {
    stopping ??= child
      .stop()
      .then(async () => {
        await clearPollCredentials(options.settings.data);
      })
      .finally(() => {
        stopping = undefined;
        if (enabled && child.status.pid === null) child.start();
        else scheduleRecovery();
      });
    return stopping;
  }

  function cancel(accountId: string): Promise<void> {
    const current = active.get(accountId);
    if (!current) return Promise.resolve();
    const existing = cancellations.get(accountId);
    if (existing) return existing;
    const work = (async () => {
      if (child.status.state === "offline" && child.status.pid !== null)
        throw new Error("Quota process cleanup failed for this account");
      try {
        const reply = await child.request({ type: "cancel", accountId }, 400);
        if (reply.type !== "ok") throw new Error("Invalid cancellation reply");
        if (active.get(accountId) === current) active.delete(accountId);
      } catch {
        // Only a missed cancellation needs a whole-group stop.
        if (active.get(accountId) === current) await restartAfterCleanup();
      }
    })().finally(() => cancellations.delete(accountId));
    cancellations.set(accountId, work);
    return work;
  }
  return {
    module: {
      start() {
        enabled = true;
        child.start();
      },
      async stop() {
        enabled = false;
        clearTimeout(recovery);
        recovery = undefined;
        await restartAfterCleanup();
      },
      health: () => child.health(),
    },
    pid: () => child.status.pid,
    quiesce: cancel,
    async revoke(accountId: string) {
      try {
        await cancel(accountId);
      } finally {
        await clearPollCredentials(options.settings.data, accountId);
      }
    },
    async read(target: PollTarget, signal: AbortSignal) {
      signal.throwIfAborted();
      const { accountId } = target;
      if (
        child.status.state !== "running" ||
        active.has(accountId) ||
        cancellations.has(accountId)
      )
        throw new Error("Quota polling unavailable");
      active.set(accountId, signal);
      let cancellation: Promise<void> | undefined;
      const abort = () => {
        if (active.get(accountId) !== signal) return;
        cancellation = cancel(accountId);
        void cancellation.catch(() => undefined);
      };
      signal.addEventListener("abort", abort, { once: true });
      try {
        let reply;
        try {
          reply = await child.request({ type: "poll", target }, 12_000);
          if (reply.type !== "quota" && reply.type !== "poll-failed")
            throw new Error("Invalid quota reply");
        } catch (error) {
          abort();
          throw error;
        }
        if (active.get(accountId) === signal) active.delete(accountId);
        if (reply.type === "poll-failed") throw new Error("Quota poll failed");
        signal.throwIfAborted();
        return reply.result;
      } finally {
        signal.removeEventListener("abort", abort);
        await cancellation;
      }
    },
    visible(value: boolean) {
      visible = value;
      void child.request({ type: "visible", visible }).catch(() => undefined);
    },
  };
}
