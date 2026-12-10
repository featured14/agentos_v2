import { fork, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir, setPriority } from "node:os";
import { join } from "node:path";
import type { Embed } from "./store";

// Process RSS, checked after each response. On an M1 Max with Metal, the
// helper sits at about 620-690 MB (about 330 MB of it is the clean, mapped
// model file) and settles at about 886 MB after max-length (254-token) inputs.
// The guard leaves over 200 MB above that worst case so a healthy embedder is
// never disabled, while still catching a runaway one.
const rssGuard = 1_100_000_000;

export function embedder(
  entry: string,
  idleMs = 120_000,
  cpu = process.env.AGENTOS_EMBED_CPU === "1",
): (Embed & { close(): void }) | undefined {
  const model =
    process.env.AGENTOS_EMBED_MODEL ??
    join(
      homedir(),
      ".cache/qmd/models/hf_ggml-org_embeddinggemma-300M-Q8_0.gguf",
    );
  if (!existsSync(model)) return;
  let child: ChildProcess | undefined;
  let idle: ReturnType<typeof setTimeout>;
  let unavailable = false;
  let pending = false;
  const close = () => {
    clearTimeout(idle);
    child?.kill();
    child = undefined;
  };
  return {
    id: "embeddinggemma-300m-q8_0:v2",
    close,
    async run(input) {
      if (unavailable || pending) return;
      clearTimeout(idle);
      const worker = (child ??= fork(entry, [model], {
        env: {
          HOME: homedir(),
          PATH: process.env.PATH,
          AGENTOS_LLAMA_MODULE: process.env.AGENTOS_LLAMA_MODULE,
          AGENTOS_EMBED_CPU: cpu ? "1" : "0",
          ELECTRON_RUN_AS_NODE: "1",
          OMP_NUM_THREADS: "4",
        },
        stdio: ["ignore", "ignore", "ignore", "ipc"],
      }));
      if (worker.pid !== undefined) {
        try {
          setPriority(worker.pid, 10);
        } catch {
          /* Child already exited. */
        }
      }
      pending = true;
      return new Promise<Awaited<ReturnType<Embed["run"]>>>((resolve) => {
        let settled = false;
        const finish = (result?: Awaited<ReturnType<Embed["run"]>>) => {
          if (settled) return;
          settled = true;
          clearTimeout(timeout);
          worker.off("message", message);
          worker.off("error", failure);
          worker.off("exit", failure);
          pending = false;
          if (!result) {
            unavailable = true;
            close();
          } else if (result.rss > rssGuard) {
            unavailable = true;
            close();
            result = undefined;
          } else idle = setTimeout(close, idleMs).unref();
          resolve(result);
        };
        const failure = () => finish();
        const message = (data: unknown) =>
          finish(
            data ? (data as Awaited<ReturnType<Embed["run"]>>) : undefined,
          );
        const timeout = setTimeout(failure, 30_000).unref();
        worker.once("error", failure);
        worker.once("exit", failure);
        worker.once("message", message);
        worker.send(input, (error) => {
          if (error && pending && child === worker) failure();
        });
      });
    },
  };
}
