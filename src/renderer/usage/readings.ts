import {
  usageInterval,
  type Quota,
  type UsageHistory,
  type UsageWindow,
} from "../../shared/usage";

export type AccountReadings = {
  readings: Quota[];
  latest: Map<UsageWindow, Quota>;
};
export const emptyReadings: AccountReadings = {
  readings: [],
  latest: new Map(),
};

/** History is chronological. Group it once when a snapshot arrives, shared
 * by the sidebar and page instead of scanning it for every account/render. */
export function groupReadings(history?: UsageHistory) {
  const accounts = new Map<string, AccountReadings>();
  for (const reading of history?.readings ?? []) {
    let row = accounts.get(reading.account);
    if (!row)
      accounts.set(
        reading.account,
        (row = { readings: [], latest: new Map() }),
      );
    row.readings.push(reading);
    row.latest.set(reading.window, reading);
  }
  return accounts;
}

/** Two SVG paths retain every original line and isolated dot, including gaps
 * and rejected readings, with bounded DOM work even for a full week. */
export function allowancePaths(
  readings: Quota[],
  window: UsageWindow,
  now: number,
) {
  const range = (window === "fiveHour" ? 1 : 7) * 24 * 60 * 60_000;
  const start = now - range;
  const lines: string[] = [];
  const dots: string[] = [];
  let previous: { bucket: number; x: number; y: number } | undefined;
  for (const value of readings) {
    if (value.window !== window || value.at < start) continue;
    const point = {
      bucket: Math.floor(value.at / usageInterval),
      x: 25 + ((value.at - start) / range) * 263,
      y: 12 + (value.rejected ? 1 : value.used) * 70,
    };
    if (previous && point.bucket - previous.bucket <= 1)
      lines.push(`M${previous.x},${previous.y}L${point.x},${point.y}`);
    else dots.push(`M${point.x - 2},${point.y}a2,2 0 1,0 4,0a2,2 0 1,0 -4,0`);
    previous = point;
  }
  return { lines: lines.join(""), dots: dots.join("") };
}
