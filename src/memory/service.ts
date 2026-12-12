import { Worker } from "node:worker_threads";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import type { MemoryActivity } from "../shared/memory";
import type { Operation } from "./worker";
import type { Recall, Store } from "./store";

type ViewEngine = ReturnType<Store["engine"]>;
import { safeText, type Identity } from "./protocol";

const writes: Record<string, MemoryActivity["operation"] | undefined> = {
  memory_save: "save",
  memory_update: "update",
  memory_forget: "forget",
  memory_move: "move",
};

/** Memory page reads, served by the read-only lane. */
const reads = new Set<Operation["kind"]>(["view", "revisions", "list", "logs"]);

/** One memory worker with its own serial queue, started on demand. */
export function memoryLane(
  output: string,
  root: string,
  kind: "write" | "read",
  options: {
    timeoutMs?: number;
    stableMs?: number;
    maxRestarts?: number;
    entry?: string;
    onHealthChanged?: () => void;
  } = {},
) {
  let worker: Worker | undefined;
  let terminating: Promise<unknown> | undefined;
  let stopped = false;
  let failures = 0;
  let degraded = false;
  let retrying: Promise<void> | undefined;
  const maxRestarts = options.maxRestarts ?? 2;
  function setDegraded(next: boolean) {
    if (degraded === next) return;
    degraded = next;
    options.onHealthChanged?.();
  }
  function recordFailure() {
    if (++failures > maxRestarts && !stopped) setDegraded(true);
  }
  let started = 0;
  let sequence = 0;
  const pending = new Map<
    number,
    {
      resolve(value: unknown): void;
      reject(error: Error): void;
      timer: NodeJS.Timeout;
    }
  >();
  function fail(current: Worker) {
    if (current !== worker || terminating) return;
    recordFailure();
    for (const request of pending.values()) {
      clearTimeout(request.timer);
      request.reject(new Error("Memory worker offline or timed out"));
    }
    pending.clear();
    // Never open a replacement writer until termination has completed.
    terminating = current.terminate().then(() => {
      if (worker === current) worker = undefined;
      terminating = undefined;
    });
  }
  function start() {
    if (failures > maxRestarts)
      throw new Error("Memory restart budget exhausted");
    let current: Worker;
    try {
      current = new Worker(options.entry ?? join(output, "memory/worker.js"), {
        workerData: { root, lane: kind },
        resourceLimits: {
          maxOldGenerationSizeMb: kind === "write" ? 512 : 256,
        },
      });
    } catch {
      recordFailure();
      throw new Error("Memory worker could not start");
    }
    started = performance.now();
    worker = current;
    current.on("message", (message: unknown) => {
      if (
        current !== worker ||
        terminating ||
        !message ||
        typeof message !== "object" ||
        !("id" in message) ||
        typeof message.id !== "number"
      )
        return;
      const request = pending.get(message.id);
      if (!request) return;
      clearTimeout(request.timer);
      pending.delete(message.id);
      if ("error" in message && message.error)
        request.reject(new Error("Memory operation failed"));
      else {
        if (performance.now() - started >= (options.stableMs ?? 30_000))
          failures = 0;
        request.resolve("value" in message ? message.value : undefined);
      }
    });
    current.on("error", () => fail(current));
    current.on("exit", () => fail(current));
    return current;
  }
  return {
    degraded: () => degraded,
    retry() {
      if (stopped || !degraded) return Promise.resolve();
      retrying ??= (async () => {
        await terminating;
        if (stopped) return;
        failures = 0;
        try {
          await this.send({ kind: "engine" }, options.timeoutMs ?? 5000);
          if (!stopped && !terminating) setDegraded(false);
        } catch (error) {
          failures = maxRestarts + 1;
          throw error;
        }
      })().finally(() => {
        retrying = undefined;
      });
      return retrying;
    },
    send<T = unknown>(
      op: Operation,
      timeoutMs = options.timeoutMs ?? (kind === "write" ? 60_000 : 30_000),
    ): Promise<T> {
      if (stopped || terminating || pending.size >= 64)
        return Promise.reject(new Error("Memory worker unavailable"));
      let current: Worker;
      try {
        current = worker ?? start();
      } catch {
        return Promise.reject(
          new Error(
            failures > maxRestarts
              ? "Memory restart budget exhausted"
              : "Memory worker unavailable",
          ),
        );
      }
      return new Promise<T>((resolve, reject) => {
        const id = ++sequence;
        const timer = setTimeout(() => fail(current), timeoutMs);
        pending.set(id, {
          resolve: resolve as (value: unknown) => void,
          reject,
          timer,
        });
        try {
          current.postMessage({ id, op });
        } catch {
          fail(current);
        }
      });
    },
    async released() {
      await terminating;
    },
    async stop() {
      if (stopped) {
        await terminating;
        return;
      }
      const current = worker;
      const closing =
        current && !terminating
          ? this.send({ kind: "close" }, 1000).catch(() => {})
          : Promise.resolve();
      stopped = true;
      await closing;
      if (current) fail(current);
      await terminating;
    },
  };
}

/**
 * The memory engine in two workers over the same stores. The writer is the
 * only one that creates, migrates or writes a store, and serves turns:
 * recall, tool calls and recall logs. The reader serves Memory page views
 * on its own connections, so a heavy view never delays a turn's recall.
 */
export function memoryService(output: string, root: string) {
  const healthListeners = new Set<(degraded: boolean) => void>();
  const onHealthChanged = () => {
    const current = degraded();
    if (current === previous) return;
    previous = current;
    for (const listener of healthListeners) listener(current);
  };
  const writer = memoryLane(output, root, "write", { onHealthChanged });
  const reader = memoryLane(output, root, "read", { onHealthChanged });
  const degraded = () => writer.degraded() || reader.degraded();
  let previous = false;
  let stopped = false;
  const listeners = new Set<(activity: MemoryActivity) => void>();
  /** Reports an engine operation while it runs, for the Memory activity strip. */
  function track<T>(
    operation: MemoryActivity["operation"],
    agentId: string,
    work: Promise<T>,
    outcome: (value: T) => Pick<MemoryActivity, "injected" | "refused">,
  ) {
    if (!listeners.size) return work;
    const id = randomUUID();
    const started = Date.now();
    const emit = (
      value: Omit<MemoryActivity, "id" | "operation" | "agentId">,
    ) => {
      for (const listener of listeners)
        listener({ id, operation, agentId, ...value });
    };
    emit({ phase: "started", at: started });
    work.then(
      (value) =>
        emit({
          phase: "completed",
          at: Date.now(),
          latency: Date.now() - started,
          ...outcome(value),
        }),
      () => emit({ phase: "failed", at: Date.now() }),
    );
    return work;
  }
  // Reads in flight, and the removal reads wait for. A removal runs with
  // no read in flight, so no read can reopen a store between the reader
  // letting go of it and the writer deleting it.
  const reading = new Set<Promise<unknown>>();
  let removing: Promise<unknown> = Promise.resolve();
  async function readLane<T>(op: Operation) {
    for (let gate = removing; ; gate = removing) {
      await gate.catch(() => {});
      if (gate === removing) break;
    }
    // Never start a worker once the service has stopped.
    const unlessStopped = () => {
      if (stopped) throw new Error("Memory is stopped");
    };
    unlessStopped();
    // A store the writer has not created or migrated yet is read there.
    const work = reader.send<T>(op).catch(() => {
      unlessStopped();
      return writer.send<T>(op);
    });
    reading.add(work);
    void work.finally(() => reading.delete(work)).catch(() => {});
    return work;
  }
  async function send<T = unknown>(op: Operation): Promise<T> {
    if (stopped) throw new Error("Memory is stopped");
    if (op.kind === "remove") {
      const removal = removing
        .catch(() => {})
        .then(async () => {
          await Promise.allSettled([...reading]);
          if (stopped) throw new Error("Memory is stopped");
          // The reader lets go of the files before the writer deletes them.
          await reader.send(op).catch(() => {});
          await reader.released();
          return writer.send<T>(op);
        });
      removing = removal;
      return removal;
    }
    if (!reads.has(op.kind)) return writer.send<T>(op);
    const read =
      op.kind === "view" && op.request.kind === "health"
        ? { ...op, engine: await writer.send<ViewEngine>({ kind: "engine" }) }
        : op;
    return readLane<T>(read);
  }
  async function recall(who: Identity, query: string, prior: string) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const started = Date.now();
    const result = await Promise.race([
      send<Recall | undefined>({
        kind: "recall",
        who,
        query,
        prior,
        deadline: started + 380,
      }),
      new Promise<undefined>((resolve) => {
        timer = setTimeout(() => resolve(undefined), 400);
      }),
    ]).finally(() => clearTimeout(timer));
    return (
      result ?? {
        query: safeText(query),
        candidates: [],
        injected: [],
        tokens: 0,
        latency: Date.now() - started,
        prompt: "",
        timedOut: true,
        skipped: "deadline" as const,
      }
    );
  }
  return {
    degraded,
    async retry() {
      await Promise.all([writer.retry(), reader.retry()]);
    },
    onHealth(listener: (degraded: boolean) => void) {
      healthListeners.add(listener);
      return () => {
        healthListeners.delete(listener);
      };
    },
    call<T = unknown>(op: Operation): Promise<T> {
      const operation =
        op.kind === "tool"
          ? writes[op.name]
          : op.kind === "review"
            ? "review"
            : undefined;
      if (!operation || (op.kind !== "tool" && op.kind !== "review"))
        return send<T>(op);
      return track(operation, op.who.agentId, send<T>(op), (value) => {
        const refused =
          value && typeof value === "object" && "refused" in value
            ? value.refused
            : undefined;
        return typeof refused === "string" ? { refused } : {};
      });
    },
    recall(who: Identity, query: string, prior: string) {
      return track(
        "recall",
        who.agentId,
        recall(who, query, prior),
        (value) => ({
          injected: value.injected.length,
          ...(value.skipped && { refused: value.skipped }),
        }),
      );
    },
    /** Subscribes to engine activity. Returns the unsubscribe function. */
    onActivity(listener: (activity: MemoryActivity) => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    async stop() {
      listeners.clear();
      healthListeners.clear();
      stopped = true;
      // A removal already past its check finishes before the workers stop.
      await removing.catch(() => {});
      await Promise.all([writer.stop(), reader.stop()]);
    },
  };
}
export type MemoryService = ReturnType<typeof memoryService>;
