import { Worker } from "node:worker_threads";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import type { MemoryActivity } from "../shared/memory";
import type { Operation } from "./worker";
import type { Recall } from "./store";
import { safeText, type Identity } from "./protocol";

const writes: Record<string, MemoryActivity["operation"] | undefined> = {
  memory_save: "save",
  memory_update: "update",
  memory_forget: "forget",
};

export function memoryService(output: string, root: string) {
  let worker: Worker | undefined;
  let sequence = 0;
  let stopped = false;
  const pending = new Map<
    number,
    { resolve(value: unknown): void; reject(error: Error): void }
  >();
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
  function start() {
    const current = new Worker(join(output, "memory/worker.js"), {
      workerData: root,
    });
    worker = current;
    current.on(
      "message",
      ({
        id,
        value,
        error,
      }: {
        id: number;
        value: unknown;
        error?: boolean;
      }) => {
        const request = pending.get(id);
        pending.delete(id);
        if (error) request?.reject(new Error("Memory operation failed"));
        else request?.resolve(value);
      },
    );
    const fail = () => {
      if (current !== worker) return;
      worker = undefined;
      for (const request of pending.values())
        request.reject(new Error("Memory worker offline"));
      pending.clear();
    };
    current.on("error", fail);
    current.on("exit", fail);
    return current;
  }
  function send<T = unknown>(op: Operation): Promise<T> {
    if (stopped) return Promise.reject(new Error("Memory is stopped"));
    const current = worker ?? start();
    return new Promise<T>((resolve, reject) => {
      const id = ++sequence;
      pending.set(id, { resolve: resolve as (value: unknown) => void, reject });
      current.postMessage({ id, op });
    });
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
    call<T = unknown>(op: Operation): Promise<T> {
      const operation = op.kind === "tool" ? writes[op.name] : undefined;
      if (!operation || op.kind !== "tool") return send<T>(op);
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
      if (worker) {
        const current = worker;
        await send({ kind: "close" }).catch(() => {});
        await current.terminate();
      }
      stopped = true;
    },
  };
}
export type MemoryService = ReturnType<typeof memoryService>;
