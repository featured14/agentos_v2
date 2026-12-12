import type { Account, RuntimeState } from "../shared/runtimes";
import {
  geminiUsageId,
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
  let geminiAvailable = false;
  const attempts = new Map<string, UsageReadAttempt>();
  const pending = new Map<string, Promise<void>>();
  const codexTurns = new Map<
    string,
    { account: string; active: () => boolean }
  >();
  function observe(
    account: string,
    source: "Codex" | "Gemini CLI",
    read: () => Promise<Quota[] | "unlimited" | undefined>,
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
        if (readings === undefined) {
          attempts.set(account, {
            at: now,
            error: "Gemini CLI was not found.",
          });
          return;
        }
        if (account === geminiUsageId) geminiAvailable = true;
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
            error: `${source} returned no usable quota reading.`,
          });
        }
      })
      .catch(() => {
        if (account === geminiUsageId) geminiAvailable = true;
        attempts.set(account, {
          at: now,
          error: `${source} quota request failed.`,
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
      "Codex",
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
      await Promise.all([
        ...current.accounts.map((account) =>
          codex(account, current.detection.codex?.path, usageInterval),
        ),
        provider.readGeminiUsage &&
          observe(
            geminiUsageId,
            "Gemini CLI",
            () => provider.readGeminiUsage!(),
            usageInterval,
          ),
      ]);
      const history = await storage.usageHistory(Date.now());
      const connected = current.accounts
        .filter(({ status }) => status === "connected")
        .map(({ id }) => id);
      const ids = new Set([...connected, geminiUsageId]);
      const unlimitedAccounts = connected.filter((id) => unlimited.has(id));
      return {
        ...history,
        unlimitedAccounts,
        unlimitedReadAt: Object.fromEntries(
          unlimitedAccounts.map((id) => [id, unlimited.get(id)!]),
        ),
        attempts: Object.fromEntries(
          [...attempts].filter(([id]) => ids.has(id)),
        ),
        geminiAvailable:
          geminiAvailable ||
          history.readings.some(({ account }) => account === geminiUsageId),
      };
    },
    async settled(accountId: string) {
      const current = await state();
      const account = current.accounts.find(({ id }) => id === accountId);
      if (account) await codex(account, current.detection.codex?.path, 60_000);
    },
  };
}
