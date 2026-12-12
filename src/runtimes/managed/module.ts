import { join } from "node:path";
import { Bus } from "../../core/bus";
import { ProcessModule } from "../../core/process-module";
import type { Fetch } from "./catalog";
import { runtimeNetwork } from "./network";
import {
  runtimeId,
  type Detection,
  type RuntimeId,
} from "../../shared/runtimes";
import {
  runtimeUpdateAction,
  type RuntimeInstalls,
  type RuntimeUpdateAction,
} from "../../shared/runtime-updates";
import {
  managedEvent,
  managedReply,
  managedRequest,
  type ManagedEvent,
  type ManagedReply,
  type ManagedRequest,
  type RetainedVersions,
  kernelRequest,
  type KernelRequest,
  type KernelReply,
} from "./protocol";

export interface ManagedRuntimes {
  status(): RuntimeInstalls;
  detect(id: RuntimeId): Promise<Detection>;
  resolve(
    id: RuntimeId,
  ): (NonNullable<Detection> & { release(): void }) | undefined;
  action(action: RuntimeUpdateAction): void;
  onChanged(listener: () => void): () => void;
  start(): void;
  stop(): void | Promise<void>;
}

/** Kernel mirror. A failed updater cannot revoke already published leases. */
export function loadManagedRuntimes(options: {
  entry: string;
  data: string;
  executable?: string;
  env?: NodeJS.ProcessEnv;
  fetch?: Fetch;
}) {
  let snapshot: RuntimeInstalls = {
    claude: {
      runtime: "claude",
      phase: "missing",
      channel: "stable",
      diskBytes: 0,
      activeTurns: 0,
    },
    codex: {
      runtime: "codex",
      phase: "missing",
      channel: "stable",
      diskBytes: 0,
      activeTurns: 0,
    },
  };
  const listeners = new Set<() => void>();
  const notify = () => {
    for (const listener of listeners) listener();
  };
  const initialized = { claude: false, codex: false };
  const leases = {
    claude: new Map<string, number>(),
    codex: new Map<string, number>(),
  };
  // The hello object is refreshed synchronously, including while a child restarts.
  const retained: RetainedVersions = { claude: [], codex: [] };
  const published: RetainedVersions = { claude: [], codex: [] };
  const hello: ManagedRequest = {
    type: "start",
    data: options.data,
    retained,
    published,
  };
  let stopped = false;
  let started = false;
  let pendingAction: RuntimeUpdateAction | undefined;
  const network = options.fetch && runtimeNetwork(options.fetch);
  const child = new ProcessModule<
    ManagedRequest,
    ManagedReply,
    ManagedEvent,
    KernelRequest,
    KernelReply
  >({
    entry: options.entry,
    executable: options.executable,
    env: options.env,
    bus: (send) =>
      new Bus(send, managedRequest, managedReply, managedEvent, kernelRequest),
    hello,
    ready: (reply) => reply.type === "ready",
    serve(request) {
      if (request.type !== "retire") {
        if (!network) throw new Error("Runtime transport unavailable.");
        return network.request(request);
      }
      const row = snapshot[request.runtime];
      // Withdraw before acknowledging: no new lease may race a rename.
      if (row.current?.version === request.version) {
        row.current = undefined;
        row.phase = "repairing";
        refreshRetained();
        notify();
      }
      return { retired: !leases[request.runtime].has(request.version) };
    },
    onEvent(event) {
      // Do not let a malformed child select a binary outside the owned store.
      for (const id of runtimeId.options) {
        const row = event.status[id];
        const current = row.current;
        if (
          row.runtime !== id ||
          (current &&
            current.path !==
              join(
                options.data,
                "runtimes",
                id,
                "versions",
                `${current.version}-${current.target}`,
                id === "claude" ? "claude" : "bin/codex",
              ))
        )
          return;
        if (!event.initialized[id] && !current && snapshot[id].current) {
          row.current = snapshot[id].current;
          row.phase = "ready";
        }
      }
      snapshot = event.status;
      refreshRetained();
      Object.assign(initialized, event.initialized);
      notify();
    },
    onStatus(status) {
      if (status.state !== "running" && status.state !== "starting")
        network?.stop();
      if (stopped) return;
      refreshRetained();
      if (status.state === "running") {
        syncLeases();
        if (pendingAction) {
          const action = pendingAction;
          pendingAction = undefined;
          sendAction(action);
        }
      } else {
        for (const row of Object.values(snapshot)) {
          row.checking = false;
          row.waiting = undefined;
          row.checkError = `Runtime updates unavailable. ${status.state === "offline" && !status.restarting ? "Retry the check" : "The updater is restarting"}; installed runtimes remain usable.`;
        }
      }
      notify();
    },
  });
  function refreshRetained() {
    for (const id of runtimeId.options) {
      const current = snapshot[id].current?.version;
      retained[id] = [...leases[id].keys()];
      published[id] = current ? [current] : [];
    }
  }
  function syncLeases() {
    refreshRetained();
    if (child.status.state === "running")
      void child.request({ type: "retained", retained }).catch(() => undefined);
  }
  function sendAction(action: RuntimeUpdateAction) {
    void child.request({ type: "action", action }).catch(() => {
      for (const row of Object.values(snapshot))
        row.checkError = "Runtime updates unavailable. Retry the check.";
      notify();
    });
  }
  function detection(id: RuntimeId): Detection {
    const current = snapshot[id].current;
    return current
      ? {
          path: current.path,
          version: current.version,
          source: "managed",
          target: current.target,
          verifiedAt: current.verifiedAt,
        }
      : null;
  }
  return {
    status(): RuntimeInstalls {
      const result = structuredClone(snapshot);
      for (const id of runtimeId.options)
        result[id].activeTurns = [...leases[id].values()].reduce(
          (sum, count) => sum + count,
          0,
        );
      return result;
    },
    async detect(id: RuntimeId): Promise<Detection> {
      if (!detection(id) && !initialized[id] && started && !stopped) {
        await new Promise<void>((done) => {
          const finish = () => {
            clearTimeout(timer);
            listeners.delete(changed);
            done();
          };
          const changed = () => {
            if (detection(id) || initialized[id] || stopped) finish();
          };
          const timer = setTimeout(finish, 1500);
          listeners.add(changed);
        });
      }
      return detection(id);
    },
    resolve(id: RuntimeId) {
      const found = detection(id);
      if (!found?.version || stopped) return;
      const version = found.version;
      leases[id].set(version, (leases[id].get(version) ?? 0) + 1);
      syncLeases();
      let released = false;
      return {
        ...found,
        release() {
          if (released) return;
          released = true;
          const count = leases[id].get(version)! - 1;
          if (count) leases[id].set(version, count);
          else leases[id].delete(version);
          syncLeases();
        },
      };
    },
    action(request: RuntimeUpdateAction) {
      const action = runtimeUpdateAction.parse(request);
      if (stopped) return;
      if (child.status.state !== "running") {
        pendingAction = action;
        child.restart();
      } else sendAction(action);
    },
    onChanged(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    start() {
      if (started || stopped) return;
      started = true;
      child.start();
    },
    async stop() {
      stopped = true;
      network?.stop();
      notify();
      await child.stop();
    },
    pid: () => child.status.pid,
  } satisfies ManagedRuntimes & { pid(): number | null };
}
