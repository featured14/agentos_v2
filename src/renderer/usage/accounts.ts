import { isPersonalAccount, type Account } from "../../shared/runtimes";
import {
  geminiUsageId,
  localDay,
  type UsageAccount,
  type UsageHistory,
  type UsageSnapshot,
} from "../../shared/usage";

const runtimeNames = { claude: "Claude", codex: "Codex" } as const;

export function usageAccounts(configured: Account[], usage?: UsageSnapshot) {
  const connected = configured
    .filter(({ status }) => status === "connected")
    .sort((a, b) => Number(b.isDefault) - Number(a.isDefault));
  // Setup-token Claude profiles can be connected without reporting a plan.
  const isPersonalForUsage = (profile: Account) =>
    isPersonalAccount(profile) ||
    (profile.runtime === "claude" &&
      profile.plan === null &&
      profile.isDefault);
  const personal = connected.filter(isPersonalForUsage);
  const account = ({ id, label, runtime }: Account): UsageAccount => ({
    id,
    name: `${runtimeNames[runtime]} · ${label}`,
    source: runtime,
    unlimited: usage?.unlimitedAccounts.includes(id) ?? false,
  });
  return [
    ...personal.filter(({ runtime }) => runtime === "claude").map(account),
    ...personal.filter(({ runtime }) => runtime === "codex").map(account),
    ...(usage?.geminiAvailable
      ? [
          {
            id: geminiUsageId,
            name: "Gemini",
            source: geminiUsageId,
            unlimited: false,
          } satisfies UsageAccount,
        ]
      : []),
    ...connected.filter((profile) => !isPersonalForUsage(profile)).map(account),
  ];
}

export function tokenTotals(accounts: UsageAccount[], history?: UsageHistory) {
  const today = localDay(Date.now());
  return history?.days.reduce(
    (totals, value) => {
      if (!accounts.some(({ id }) => id === value.account)) return totals;
      const sum = value.input + value.output;
      return {
        today: totals.today + (value.day === today ? sum : 0),
        week: totals.week + sum,
      };
    },
    { today: 0, week: 0 },
  );
}
