import { useCallback, useEffect, useRef, useState } from "react";
import {
  usageInterval,
  windows,
  type Quota,
  type UsageAccount,
  type UsageHistory,
  type UsageSnapshot,
  type UsageWindow,
} from "../../shared/usage";

export const windowLabel = { fiveHour: "5h", sevenDay: "Week" };

export function useUsage(enabled: boolean) {
  const [history, setHistory] = useState<UsageSnapshot>();
  const [updated, setUpdated] = useState<number>();
  const [error, setError] = useState(false);
  const [loading, setLoading] = useState(false);
  const generation = useRef(0);
  const refresh = useCallback(async () => {
    const request = ++generation.current;
    setLoading(true);
    try {
      const next = await window.shell.usage();
      if (request !== generation.current) return;
      setHistory(next);
      setUpdated(Date.now());
      setError(false);
    } catch {
      if (request === generation.current) setError(true);
    } finally {
      if (request === generation.current) setLoading(false);
    }
  }, []);
  useEffect(() => {
    if (!enabled) return;
    const visible = () => {
      if (document.visibilityState === "visible") void refresh();
    };
    void refresh();
    const interval = window.setInterval(visible, usageInterval);
    const unsubscribe = window.shell.onUsageChanged(visible);
    document.addEventListener("visibilitychange", visible);
    return () => {
      generation.current++;
      unsubscribe();
      window.clearInterval(interval);
      document.removeEventListener("visibilitychange", visible);
    };
  }, [enabled, refresh]);
  return { history, updated, error, loading, refresh };
}

export type UsageState = ReturnType<typeof useUsage>;

export function accountReadings(
  history: UsageHistory | undefined,
  account: UsageAccount,
) {
  const readings =
    history?.readings.filter(({ account: id }) => account.id === id) ?? [];
  const latest = new Map<UsageWindow, Quota>();
  for (const reading of readings) latest.set(reading.window, reading);
  return { readings, latest };
}

const compact = new Intl.NumberFormat(undefined, {
  notation: "compact",
  maximumFractionDigits: 1,
});
const dollars = new Intl.NumberFormat(undefined, {
  style: "currency",
  currency: "USD",
  maximumFractionDigits: 4,
});
export const tokens = (number?: number | null) =>
  number == null ? "—" : compact.format(number);
export const cost = (number?: number | null) =>
  number == null ? "—" : dollars.format(number);

export function remainingTime(at: number, now = Date.now()) {
  const min = Math.max(1, Math.ceil((at - now) / 60_000));
  const hours = Math.floor(min / 60);
  const days = Math.floor(hours / 24);
  return days
    ? `${days}d ${hours % 24}h`
    : hours
      ? `${hours}h ${min % 60}m`
      : `${min}m`;
}

export { windows };
