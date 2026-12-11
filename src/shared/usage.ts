import { z } from "zod";

export const usageAccountLabel = (label: string) =>
  label.trim().toLowerCase().replace(/\s+/g, "-");
export const codexSuLabel = (label: string) =>
  usageAccountLabel(label) === "codex-su";

export const usageInterval = 5 * 60_000;
export const windows = ["fiveHour", "sevenDay"] as const;
export type UsageWindow = (typeof windows)[number];
export const quota = z.strictObject({
  window: z.enum(windows),
  used: z.number().min(0).max(1),
  at: z.number().int().nonnegative(),
  resets: z.number().int().positive().nullable(),
  rejected: z.boolean(),
});
export type Quota = z.infer<typeof quota>;
export const turnUsage = z.strictObject({
  input: z.number().int().nonnegative(),
  output: z.number().int().nonnegative(),
  cost: z.number().nonnegative().nullable(),
});
export type TurnUsage = z.infer<typeof turnUsage>;
export const turnTelemetry = z.strictObject({
  totals: turnUsage.optional(),
  readings: z.array(quota).max(2),
});
export type TurnTelemetry = z.infer<typeof turnTelemetry>;
export const dailyUsage = turnUsage.extend({
  day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
});
export const usageHistory = z.strictObject({
  readings: z.array(quota.extend({ account: z.string() })),
  totals: z.array(
    turnUsage.extend({ account: z.string(), window: z.enum(windows) }),
  ),
  days: z.array(dailyUsage.extend({ account: z.string() })),
});
export type UsageHistory = z.infer<typeof usageHistory>;
export type UsageAccount = {
  id: string;
  name: string;
  unlimited: boolean;
};

export function quotaView(
  reading?: Quota,
  unlimited = false,
  now = Date.now(),
) {
  if (unlimited) return { text: "∞", left: 100, severity: "normal" };
  if (!reading) return { text: "—", left: 0, severity: "unknown" };
  const left = reading.rejected ? 0 : (1 - reading.used) * 100;
  const text = `${Math.round(left)}%`;
  if (
    now - reading.at >= 60 * 60_000 ||
    (reading.resets !== null && reading.resets <= now)
  )
    return { text, left, severity: "stale" };
  return {
    text,
    left,
    severity:
      left <= 5.000001 ? "danger" : left <= 20.000001 ? "warning" : "normal",
  };
}

export function localDay(at: number) {
  const date = new Date(at);
  return [date.getFullYear(), date.getMonth() + 1, date.getDate()]
    .map((value) => String(value).padStart(2, "0"))
    .join("-");
}

export function quotaReset(readings: Quota[], now = Date.now()) {
  const resets = readings.flatMap((reading) =>
    quotaView(reading, false, now).left === 0 &&
    now - reading.at < 60 * 60_000 &&
    reading.resets !== null &&
    reading.resets > now
      ? [reading.resets]
      : [],
  );
  return resets.length ? Math.max(...resets) : undefined;
}
