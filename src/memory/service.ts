import { Worker } from "node:worker_threads";
import { join } from "node:path";
import type { Operation } from "./worker";
import type { Recall } from "./store";
import { safeText, type Identity } from "./protocol";

export function memoryService(output: string, root: string) {
  let worker: Worker | undefined;
  let sequence = 0;
  let stopped = false;
  const pending = new Map<
    number,
    { resolve(value: unknown): void; reject(error: Error): void }
  >();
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
  function call<T = unknown>(op: Operation): Promise<T> {
    if (stopped) return Promise.reject(new Error("Memory is stopped"));
    const current = worker ?? start();
    return new Promise<T>((resolve, reject) => {
      const id = ++sequence;
      pending.set(id, { resolve: resolve as (value: unknown) => void, reject });
      current.postMessage({ id, op });
    });
  }
  return {
    call,
    async recall(who: Identity, query: string, prior: string) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const started = Date.now();
      const result = await Promise.race([
        call<Recall | undefined>({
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
    },
    async stop() {
      if (worker) {
        const current = worker;
        await call({ kind: "close" }).catch(() => {});
        await current.terminate();
      }
      stopped = true;
    },
  };
}
export type MemoryService = ReturnType<typeof memoryService>;
