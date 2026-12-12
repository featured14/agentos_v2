import { expect, it } from "vitest";
import { allowancePaths, groupReadings } from "../src/renderer/usage/readings";
import { usageInterval, type UsageHistory } from "../src/shared/usage";

it("groups chronological interleaved accounts once and retains latest per window", () => {
  const readings = [
    {
      account: "a",
      window: "fiveHour",
      used: 0.1,
      at: 1,
      resets: null,
      rejected: false,
    },
    {
      account: "b",
      window: "sevenDay",
      used: 0.2,
      at: 2,
      resets: null,
      rejected: false,
    },
    {
      account: "a",
      window: "sevenDay",
      used: 0.3,
      at: 3,
      resets: null,
      rejected: true,
    },
    {
      account: "a",
      window: "fiveHour",
      used: 0.4,
      at: 4,
      resets: null,
      rejected: false,
    },
  ] satisfies UsageHistory["readings"];
  const grouped = groupReadings({ readings, totals: [], days: [] });
  expect(grouped.get("a")?.readings).toEqual([
    readings[0],
    readings[2],
    readings[3],
  ]);
  expect(grouped.get("a")?.latest.get("fiveHour")).toBe(readings[3]);
  expect(grouped.get("a")?.latest.get("sevenDay")).toBe(readings[2]);
  expect(grouped.get("b")?.readings).toEqual([readings[1]]);
  expect(groupReadings().size).toBe(0);
});

it("retains exact chart endpoints, rejected values, range boundaries, windows and gaps", () => {
  const now = 24 * 60 * 60_000;
  const reading = (at: number, used = 0.5) => ({
    at,
    used,
    window: "fiveHour" as const,
    resets: null,
    rejected: false,
  });
  const paths = allowancePaths(
    [
      reading(-1),
      reading(0, 0),
      reading(usageInterval),
      { ...reading(usageInterval * 2), window: "sevenDay" },
      { ...reading(now, 0), rejected: true },
    ],
    "fiveHour",
    now,
  );
  const x = 25 + (usageInterval / now) * 263;
  expect(paths.lines).toBe(`M25,12L${x},47`);
  expect(paths.dots).toBe(
    "M23,12a2,2 0 1,0 4,0a2,2 0 1,0 -4,0M286,82a2,2 0 1,0 4,0a2,2 0 1,0 -4,0",
  );
  expect(allowancePaths([], "sevenDay", now)).toEqual({ lines: "", dots: "" });
});

it("preserves every segment for a dense week in two path strings", () => {
  const readings = Array.from({ length: 2016 }, (_, index) => ({
    at: index * usageInterval,
    used: index % 2,
    window: "sevenDay" as const,
    resets: null,
    rejected: false,
  }));
  const paths = allowancePaths(readings, "sevenDay", 2015 * usageInterval);
  expect(paths.lines.match(/L/g)).toHaveLength(2015);
  expect(paths.dots.match(/M/g)).toHaveLength(1);
});
