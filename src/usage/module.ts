import { z } from "zod";
import { Bus } from "../core/bus";
import { ProcessModule } from "../core/process-module";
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
}) {
  let visible = true;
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
      if (status.state === "running")
        void child.request({ type: "visible", visible }).catch(() => undefined);
    },
    termGraceMs: 0,
  });
  let stopping: Promise<void> | undefined;
  let enabled = false;
  const cancellations = new Map<string, Promise<void>>();
  const touched = new Set<string>();
  function restartAfterCleanup() {
    if (child.status.state === "offline" && child.status.pid !== null)
      return Promise.reject(new Error("Quota process cleanup failed"));
    stopping ??= child
      .stop()
      .then(() => {
        touched.clear();
        if (enabled) child.start();
      })
      .finally(() => {
        stopping = undefined;
      });
    return stopping;
  }
  function cancel(accountId: string) {
    const existing = cancellations.get(accountId);
    if (existing) return existing;
    const work = cancelPoll(accountId).finally(() =>
      cancellations.delete(accountId),
    );
    cancellations.set(accountId, work);
    return work;
  }
  async function cancelPoll(accountId: string) {
    if (child.status.state === "offline") {
      if (child.status.pid !== null)
        throw new Error("Quota process cleanup failed");
      return;
    }
    try {
      await child.request({ type: "cancel", accountId }, 400);
    } catch {
      // A stalled poller cannot hold a credential reservation indefinitely.
      // Reap its entire group before permitting any token refresh by a turn.
      await restartAfterCleanup();
    }
  }
  return {
    module: {
      start() {
        enabled = true;
        child.start();
      },
      async stop() {
        enabled = false;
        await child.stop();
      },
      health: () => child.health(),
    },
    pid: () => child.status.pid,
    quiesce(accountId: string) {
      // session's inherited-group subtree cleanup is asynchronous. Reap the
      // group before a turn even if the quota reply already arrived, covering
      // any helper that closed its pipes before the app-server exited.
      return touched.has(accountId) ? restartAfterCleanup() : cancel(accountId);
    },
    async read(target: PollTarget, signal: AbortSignal) {
      signal.throwIfAborted();
      touched.add(target.accountId);
      let cancellation: Promise<void> | undefined;
      const abort = () => {
        cancellation = cancel(target.accountId);
        void cancellation.catch(() => undefined);
      };
      signal.addEventListener("abort", abort, { once: true });
      try {
        const reply = await child.request({ type: "poll", target }, 12_000);
        if (reply.type !== "quota") throw new Error("Invalid quota reply");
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
