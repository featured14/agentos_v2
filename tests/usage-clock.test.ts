import { afterEach, expect, it, vi } from "vitest";
import { watchQuotaClock } from "../src/renderer/usage/clock";
import { groupReadings } from "../src/renderer/usage/readings";
import { quotaView, usageMaxAge } from "../src/shared/usage";

afterEach(() => vi.useRealTimers());

it("repaints at reset and age expiry without a new snapshot, then cleans up its only timer", () => {
  vi.useFakeTimers();
  const now = Date.parse("2026-12-12T12:00:00Z");
  vi.setSystemTime(now);
  const current = {
    account: "a",
    window: "fiveHour" as const,
    used: 0.9,
    at: now,
    resets: now + 1000,
    rejected: false,
  };
  const aging = {
    ...current,
    window: "sevenDay" as const,
    at: now - usageMaxAge + 2000,
    resets: null,
  };
  const readings = groupReadings({
    readings: [{ ...current, at: now - 1, resets: now + 500 }, current, aging],
    days: [],
    totals: [],
  });
  const changed = vi.fn(() =>
    [current, aging].map((reading) => quotaView(reading).severity),
  );
  const stop = watchQuotaClock(readings, changed);
  expect(vi.getTimerCount()).toBe(1);
  vi.advanceTimersByTime(999);
  expect(changed).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(changed).toHaveLastReturnedWith(["stale", "warning"]);
  expect(changed).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(1);
  vi.advanceTimersByTime(1000);
  expect(changed).toHaveLastReturnedWith(["stale", "stale"]);
  expect(changed).toHaveBeenCalledTimes(2);
  vi.advanceTimersByTime(60_000);
  expect(changed).toHaveBeenCalledTimes(3);
  stop();
  expect(vi.getTimerCount()).toBe(0);
  vi.advanceTimersByTime(120_000);
  expect(changed).toHaveBeenCalledTimes(3);
});

it("checks wall-clock jumps within a minute and replaces the previous snapshot's timer", () => {
  vi.useFakeTimers();
  const now = Date.parse("2026-12-12T12:00:00Z");
  vi.setSystemTime(now);
  const reading = {
    account: "a",
    window: "fiveHour" as const,
    used: 0.9,
    at: now,
    resets: now + 120_000,
    rejected: false,
  };
  const readings = groupReadings({ readings: [reading], days: [], totals: [] });
  const old = vi.fn();
  const stop = watchQuotaClock(readings, old);
  vi.advanceTimersByTime(60_000);
  expect(old).toHaveBeenCalledOnce();
  stop();
  const changed = vi.fn(() => quotaView(reading).severity);
  const stopNext = watchQuotaClock(readings, changed);
  expect(vi.getTimerCount()).toBe(1);
  vi.setSystemTime(now + 180_000);
  vi.advanceTimersByTime(60_000);
  expect(changed).toHaveLastReturnedWith("stale");
  expect(old).toHaveBeenCalledOnce();
  stopNext();
  expect(vi.getTimerCount()).toBe(0);
});
