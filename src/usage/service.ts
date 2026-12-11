import type { Account, RuntimeState } from "../shared/runtimes";
import { usageInterval, type Quota } from "../shared/usage";
import type { RuntimeProvider } from "../runtimes/provider";
import type { loadStorage } from "../storage/module";

export function usageService(
  provider: RuntimeProvider,
  storage: Pick<
    ReturnType<typeof loadStorage>,
    "observeUsage" | "usageHistory"
  >,
  state: () => Promise<RuntimeState>,
) {
  const started = new Map<string, number>();
  const pending = new Map<string, Promise<void>>();
  const codexTurns = new Map<
    string,
    { account: string; active: () => boolean }
  >();
  function observe(
    account: string,
    read: () => Promise<Quota[]>,
    interval: number,
  ) {
    const current = pending.get(account);
    if (current) return current;
    const now = Date.now();
    if (now - (started.get(account) ?? 0) < interval) return;
    started.set(account, now);
    const work = Promise.resolve()
      .then(read)
      .then(async (readings) => {
        if (readings.length) await storage.observeUsage({ account, readings });
      })
      .catch(() => undefined)
      .finally(() => pending.delete(account));
    pending.set(account, work);
    return work;
  }
  function codex(account: Account, bin: string | undefined, interval: number) {
    if (
      account.runtime !== "codex" ||
      account.status !== "connected" ||
      !bin ||
      !provider.readCodexUsage
    )
      return;
    for (const [agentId, turn] of codexTurns) {
      if (!turn.active()) codexTurns.delete(agentId);
      else if (turn.account === account.id) return;
    }
    return observe(
      account.id,
      () => provider.readCodexUsage!(account, bin),
      interval,
    );
  }
  return {
    async beforeCodexTurn(
      agentId: string,
      account: string,
      active: () => boolean,
    ) {
      // Reserve before waiting so another poll cannot start during launch.
      codexTurns.set(agentId, { account, active });
      await pending.get(account);
    },
    async read() {
      const current = await state();
      await Promise.all([
        ...current.accounts.map((account) =>
          codex(account, current.detection.codex?.path, usageInterval),
        ),
        provider.readGeminiUsage &&
          observe("gemini", provider.readGeminiUsage, usageInterval),
      ]);
      return storage.usageHistory(Date.now());
    },
    async settled(accountId: string) {
      const current = await state();
      const account = current.accounts.find(({ id }) => id === accountId);
      if (account) await codex(account, current.detection.codex?.path, 60_000);
    },
  };
}
