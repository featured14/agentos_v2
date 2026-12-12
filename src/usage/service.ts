import type { Account, RuntimeState } from "../shared/runtimes";
import {
  usageInterval,
  type ClaudeUsageAttempt,
  type Quota,
  type UsageReadAttempt,
  type UsageSnapshot,
} from "../shared/usage";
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
  const unlimited = new Map<string, number>();
  const attempts = new Map<string, UsageReadAttempt>();
  const pending = new Map<string, Promise<void>>();
  const codexTurns = new Map<
    string,
    { account: string; active: () => boolean }
  >();
  function observe(
    account: string,
    read: () => Promise<Quota[] | "unlimited">,
    interval: number,
  ) {
    const current = pending.get(account);
    if (current) return current;
    const now = Date.now();
    if (now - (attempts.get(account)?.at ?? -Infinity) < interval) return;
    attempts.set(account, { at: now });
    const work = Promise.resolve()
      .then(read)
      .then(async (readings) => {
        if (readings === "unlimited") {
          unlimited.set(account, Date.now());
        } else if (readings.length) {
          try {
            await storage.observeUsage({ account, readings });
            unlimited.delete(account);
          } catch {
            attempts.set(account, {
              at: now,
              error: "Could not save the reading.",
            });
          }
        } else {
          attempts.set(account, {
            at: now,
            error: "Codex returned no usable quota reading.",
          });
        }
      })
      .catch(() => {
        attempts.set(account, {
          at: now,
          error: "Codex quota request failed.",
        });
      })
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
    recordClaudeAttempt(
      account: string,
      { at, hasReading }: ClaudeUsageAttempt,
    ) {
      if (at < (attempts.get(account)?.at ?? 0)) return;
      attempts.set(
        account,
        hasReading
          ? { at }
          : { at, error: "Claude reported no usable quota reading." },
      );
    },
    async beforeCodexTurn(
      agentId: string,
      account: string,
      active: () => boolean,
    ) {
      // Reserve before waiting so another poll cannot start during launch.
      codexTurns.set(agentId, { account, active });
      await pending.get(account);
    },
    async read(): Promise<UsageSnapshot> {
      const current = await state();
      await Promise.all(
        current.accounts.map((account) =>
          codex(account, current.detection.codex?.path, usageInterval),
        ),
      );
      const history = await storage.usageHistory(Date.now());
      const connected = current.accounts
        .filter(({ status }) => status === "connected")
        .map(({ id }) => id);
      const ids = new Set(connected);
      const unlimitedAccounts = connected.filter((id) => unlimited.has(id));
      return {
        readings: history.readings.filter(({ account }) => ids.has(account)),
        totals: history.totals.filter(({ account }) => ids.has(account)),
        days: history.days.filter(({ account }) => ids.has(account)),
        unlimitedAccounts,
        unlimitedReadAt: Object.fromEntries(
          unlimitedAccounts.map((id) => [id, unlimited.get(id)!]),
        ),
        attempts: Object.fromEntries(
          [...attempts].filter(([id]) => ids.has(id)),
        ),
      };
    },
    async settled(accountId: string) {
      const current = await state();
      const account = current.accounts.find(({ id }) => id === accountId);
      if (account) await codex(account, current.detection.codex?.path, 60_000);
    },
  };
}
