import { isPersonalAccount, type Account } from "../../shared/runtimes";
import {
  geminiUsageId,
  localDay,
  type UsageAccount,
  type UsageHistory,
  type UsageSnapshot,
} from "../../shared/usage";

export function usageAccounts(configured: Account[], usage?: UsageSnapshot) {
  const connected = configured
    .filter(({ status }) => status === "connected")
    .sort((a, b) => Number(b.isDefault) - Number(a.isDefault));
  const account = ({ id, label }: Account): UsageAccount => ({
    id,
    name: label,
    unlimited: usage?.unlimitedAccounts.includes(id) ?? false,
  });
  return [
    ...connected.filter(isPersonalAccount).map(account),
    ...(usage?.geminiAvailable
      ? [{ id: geminiUsageId, name: "Gemini", unlimited: false }]
      : []),
    ...connected.filter((profile) => !isPersonalAccount(profile)).map(account),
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
