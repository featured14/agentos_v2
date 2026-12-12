import { z } from "zod";
import { quota, usageInterval, windows, type Quota } from "../shared/usage";

const claudeWindow = z.object({
  utilization: z.number().min(0).max(1).optional(),
  resetsAt: z.number().int().positive().nullish(),
  status: z.string().optional(),
});
const claudeLimits = claudeWindow.extend({
  rateLimitType: z.string().optional(),
  unifiedWindows: z.record(z.string(), z.unknown()).optional(),
});

export function claudeReadings(value: unknown, at: number): Quota[] {
  const info = claudeLimits.safeParse(value).data;
  if (!info) return [];
  return windows.flatMap((window, index) => {
    const name = index === 0 ? "five_hour" : "seven_day";
    const raw = claudeWindow.safeParse(
      info.unifiedWindows?.[name] ??
        (info.rateLimitType === name ? info : null),
    ).data;
    if (!raw || (raw.utilization === undefined && raw.status !== "rejected"))
      return [];
    const resets = (raw.resetsAt ?? 0) * 1000;
    const duration = (index === 0 ? 5 : 168) * 60 * 60_000;
    return [
      {
        window,
        at,
        used: raw.utilization ?? 1,
        resets:
          resets > 0 && resets <= at + duration + usageInterval ? resets : null,
        rejected: raw.status === "rejected",
      },
    ];
  });
}

const codexWindow = z.object({
  usedPercent: z.number().min(0).max(100),
  windowDurationMins: z.number().int(),
  resetsAt: z.number().int().positive(),
});
const codexLimits = z.object({
  limitId: z.string().nullish(),
  primary: z.unknown().optional(),
  secondary: z.unknown().optional(),
});
const codexResult = z.object({
  rateLimitsByLimitId: z.record(z.string(), z.unknown()).nullish(),
  rateLimits: z.unknown().optional(),
});

export function codexReadings(
  value: unknown,
  at: number,
): Quota[] | "unlimited" {
  const result = codexResult.safeParse(value).data;
  const limits = codexLimits.safeParse(
    result?.rateLimitsByLimitId?.codex ?? result?.rateLimits,
  ).data;
  if (!limits || (limits.limitId != null && limits.limitId !== "codex"))
    return [];
  if (limits.primary === null && limits.secondary === null) return "unlimited";
  const slots = [limits.primary, limits.secondary].flatMap((slot) => {
    const parsed = codexWindow.safeParse(slot).data;
    return parsed ? [parsed] : [];
  });
  return windows.flatMap((window, index) => {
    const minutes = index === 0 ? 300 : 10080;
    const slot = slots.find((value) => value.windowDurationMins === minutes);
    if (!slot || slot.resetsAt * 1000 > at + (minutes + 5) * 60_000) return [];
    return [
      {
        window,
        at,
        used: slot.usedPercent / 100,
        resets: slot.resetsAt * 1000,
        rejected: false,
      },
    ];
  });
}

const geminiResult = z.object({
  status: z.literal("SUCCESS"),
  command: z.object({
    name: z.literal("usage"),
    data: z.object({
      groups: z.array(
        z.object({ name: z.string(), buckets: z.array(z.unknown()) }),
      ),
    }),
  }),
});
const geminiBucket = z.object({
  window: z.string(),
  remaining_fraction: z.number().min(0).max(1),
  reset_time: z.string().optional(),
});

export function geminiReadings(
  value: unknown,
  at: number,
): Quota[] | undefined {
  const groups = geminiResult.safeParse(value).data?.command.data.groups;
  const buckets = groups?.find(({ name }) => name === "Gemini Models")?.buckets;
  if (!buckets) return;
  return windows.flatMap((window, index) => {
    for (const raw of buckets) {
      const bucket = geminiBucket.safeParse(raw).data;
      const name = bucket?.window.toLowerCase().replace(/[-_ ]/g, "");
      if (
        !bucket ||
        !(index === 0
          ? name === "fivehour" || name === "5hour"
          : name === "weekly")
      )
        continue;
      const reset = Date.parse(bucket.reset_time ?? "");
      return [
        quota.parse({
          window,
          at,
          used: 1 - bucket.remaining_fraction,
          resets: reset > 0 ? reset : null,
          rejected: false,
        }),
      ];
    }
    return [];
  });
}
