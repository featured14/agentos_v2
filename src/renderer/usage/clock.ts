import { useEffect, useState } from "react";
import { usageMaxAge } from "../../shared/usage";
import type { AccountReadings } from "./readings";

/** Local display clock: at most one pending timer, waking at the next reset,
 * age expiry or minute. It never refreshes Usage or subscribes to chat events. */
export function watchQuotaClock(
  readings: ReadonlyMap<string, AccountReadings>,
  changed: () => void,
) {
  let timer: ReturnType<typeof setTimeout>;
  function schedule() {
    const now = Date.now();
    let next = now + 60_000;
    for (const { latest } of readings.values()) {
      for (const reading of latest.values()) {
        for (const at of [reading.resets, reading.at + usageMaxAge]) {
          if (at !== null && at > now) next = Math.min(next, at);
        }
      }
    }
    timer = setTimeout(() => {
      changed();
      schedule();
    }, next - now);
  }
  schedule();
  return () => clearTimeout(timer);
}

export function useQuotaClock(readings: ReadonlyMap<string, AccountReadings>) {
  const [, setNow] = useState(0);
  useEffect(
    () => watchQuotaClock(readings, () => setNow(Date.now())),
    [readings],
  );
  return Date.now();
}
