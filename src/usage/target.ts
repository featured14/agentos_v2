import type { Account } from "../shared/runtimes";
import type { RuntimeProvider } from "../runtimes/provider";
import type { loadUsage } from "./module";
import { pollTarget } from "./protocol";

/** Only the requested account's launch environment crosses to the poller. */
export function usageReader(options: {
  provider: RuntimeProvider;
  poller: Pick<ReturnType<typeof loadUsage>, "read">;
  allowed(): boolean;
  pin?(): { path: string; release(): void } | undefined;
}) {
  return async (account: Account, bin: string, signal: AbortSignal) => {
    if (!options.allowed() || !options.provider.chatEnvironment)
      throw new Error("Quota polling unavailable");
    signal.throwIfAborted();
    // Preparing a launch target never reserves the account after cancellation.
    // A slow credential lookup may finish later but cannot spawn a CLI.
    const env = await new Promise<NodeJS.ProcessEnv | undefined>(
      (resolve, reject) => {
        const abort = () => reject(new Error("Quota poll cancelled"));
        signal.addEventListener("abort", abort, { once: true });
        void options.provider.chatEnvironment!({
          id: account.id,
          runtime: "codex",
        })
          .then(resolve, reject)
          .finally(() => signal.removeEventListener("abort", abort));
      },
    );
    signal.throwIfAborted();
    if (!env || !options.allowed())
      throw new Error("Quota polling unavailable");
    const lease = options.pin?.();
    if (options.pin && !lease) throw new Error("Quota runtime unavailable");
    try {
      const scoped: Record<string, string> = {};
      for (const key of [
        "HOME",
        "TMPDIR",
        "CODEX_HOME",
        "PATH",
        "LANG",
      ] as const)
        if (env[key] !== undefined) scoped[key] = env[key];
      return await options.poller.read(
        pollTarget.parse({
          accountId: account.id,
          bin: lease?.path ?? bin,
          env: scoped,
        }),
        signal,
      );
    } finally {
      lease?.release();
    }
  };
}
