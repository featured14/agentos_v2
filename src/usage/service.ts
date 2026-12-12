import type { Account, RuntimeState } from "../shared/runtimes";
import {
  usageInterval,
  type ClaudeUsageAttempt,
  type Quota,
  type UsageReadAttempt,
  type UsageSnapshot,
  type UsageHistory,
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
  options: {
    read?(
      account: Account,
      bin: string,
      signal: AbortSignal,
    ): Promise<Quota[] | "unlimited">;
    changed?(): void;
    quiesce?(account: string): Promise<void>;
    revoke?(account: string): Promise<void>;
    pollerDegraded?(): boolean;
  } = {},
) {
  const unlimited = new Map<string, number>();
  const attempts = new Map<string, UsageReadAttempt>();
  const pending = new Map<
    string,
    { work: Promise<void>; abort: AbortController }
  >();
  const codexTurns = new Map<
    string,
    { account: string; active: () => boolean }
  >();
  function observe(
    account: string,
    read: (signal: AbortSignal) => Promise<Quota[] | "unlimited">,
    interval: number,
  ) {
    const current = pending.get(account);
    if (current) return current.work;
    const now = Date.now();
    if (now - (attempts.get(account)?.at ?? -Infinity) < interval) return;
    attempts.set(account, { at: now });
    const abort = new AbortController();
    const work = Promise.resolve()
      .then(() => read(abort.signal))
      .then(async (readings) => {
        if (abort.signal.aborted) return;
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
        if (abort.signal.aborted) return;
        attempts.set(account, {
          at: now,
          error: "Codex quota request failed.",
        });
      })
      .finally(() => {
        pending.delete(account);
        options.changed?.();
      });
    pending.set(account, { work, abort });
    return work;
  }
  function codex(account: Account, bin: string | undefined, interval: number) {
    if (
      account.runtime !== "codex" ||
      account.status !== "connected" ||
      !bin ||
      options.pollerDegraded?.() ||
      !(options.read ?? provider.readCodexUsage)
    )
      return;
    for (const [agentId, turn] of codexTurns) {
      if (!turn.active()) codexTurns.delete(agentId);
      else if (turn.account === account.id) return;
    }
    return observe(
      account.id,
      (signal) =>
        options.read
          ? options.read(account, bin, signal)
          : provider.readCodexUsage!(account, bin),
      interval,
    );
  }
  async function quiesceAccount(account: string) {
    const poll = pending.get(account);
    poll?.abort.abort();
    await options.quiesce?.(account);
    if (!options.quiesce) await poll?.work;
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
      await quiesceAccount(account);
    },
    quiesceAccount,
    async revokeAccount(accountId: string) {
      pending.get(accountId)?.abort.abort();
      attempts.delete(accountId);
      unlimited.delete(accountId);
      await options.revoke?.(accountId);
    },
    async read(): Promise<UsageSnapshot> {
      const current = await state();
      // Network work never delays a cached read. The child owns the cadence;
      // this poke preserves the existing refresh button and old call sites.
      void Promise.all(
        current.accounts
          .filter((account) => !current.checking.includes(account.id))
          .map((account) =>
            codex(account, current.detection.codex?.path, usageInterval),
          ),
      ).catch(() => undefined);
      const connected = current.accounts
        .filter(({ status }) => status === "connected")
        .map(({ id }) => id);
      const history: UsageHistory = { readings: [], totals: [], days: [] };
      for (let offset = 0; offset < connected.length; offset += 64) {
        const page = await storage.usageHistory(
          Date.now(),
          connected.slice(offset, offset + 64),
        );
        history.readings.push(...page.readings);
        history.totals.push(...page.totals);
        history.days.push(...page.days);
      }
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
        ...(options.pollerDegraded?.() && { pollerDegraded: true }),
        attempts: Object.fromEntries(
          [...attempts].filter(([id]) => ids.has(id)),
        ),
      };
    },
    async tick() {
      const current = await state();
      await Promise.all(
        current.accounts
          .filter((account) => !current.checking.includes(account.id))
          .map((account) =>
            codex(account, current.detection.codex?.path, usageInterval),
          ),
      );
    },
    async settled(accountId: string) {
      const current = await state();
      const account = current.accounts.find(({ id }) => id === accountId);
      if (account && !current.checking.includes(account.id))
        await codex(account, current.detection.codex?.path, 60_000);
    },
  };
}
