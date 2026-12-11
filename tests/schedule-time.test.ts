import { describe, expect, it } from "vitest";
import {
  instantOf,
  latestRun,
  nextCron,
  nextRun,
  parseCron,
  upcomingRuns,
  wallOf,
} from "../src/shared/schedule-time";
import { normalize, scheduleTitle } from "../src/shared/schedule";

const at = (iso: string) => Date.parse(iso);
const iso = (ms: number | null) =>
  ms === null ? null : new Date(ms).toISOString();
const cron = (pattern: string) => {
  const parsed = parseCron(pattern);
  if (!parsed) throw new Error("invalid " + pattern);
  return parsed;
};

describe("cron patterns", () => {
  it("accepts five numeric fields with lists, ranges and steps", () => {
    for (const pattern of [
      "0 9 * * 1-5",
      "*/15 * * * *",
      "0,30 8-18/2 1,15 */3 0,7",
      "5 4 * * 7",
      "0 0 29 2 *",
      "10/20 * * * *",
    ])
      expect(parseCron(pattern), pattern).not.toBeNull();
  });
  it("rejects names, macros, extra fields and out-of-range values", () => {
    for (const pattern of [
      "@daily",
      "0 9 * * MON",
      "0 9 * JAN *",
      "0 0 9 * * *",
      "0 9 * *",
      "60 * * * *",
      "0 24 * * *",
      "0 0 0 * *",
      "0 0 * 13 *",
      "0 0 * * 8",
      "0 0 L * *",
      "0 0 ? * *",
      "*/0 * * * *",
      "5-1 * * * *",
      "H * * * *",
    ])
      expect(parseCron(pattern), pattern).toBeNull();
  });
  it("treats 7 as Sunday", () => {
    expect([...cron("0 0 * * 7").weekdays]).toEqual([0]);
  });
});

describe("next runs", () => {
  it("runs daily on the zone's wall clock", () => {
    const next = nextCron(
      cron("0 9 * * *"),
      "Europe/Bucharest",
      at("2026-12-11T19:43:00Z"),
    );
    expect(iso(next)).toBe("2026-12-12T07:00:00.000Z");
  });
  it("is strictly after the given time", () => {
    const after = at("2026-12-12T07:00:00Z");
    expect(iso(nextCron(cron("0 9 * * *"), "Europe/Bucharest", after))).toBe(
      "2026-12-13T07:00:00.000Z",
    );
  });
  it("uses either day field when both are restricted", () => {
    // 1st of the month OR a Friday (v1's OR semantics).
    const runs = upcomingRuns(
      { type: "cron", cron: "0 12 1 * 5", timeZone: "UTC" },
      at("2026-12-10T00:00:00Z"),
      3,
    );
    expect(runs.map(iso)).toEqual([
      "2026-12-11T12:00:00.000Z",
      "2026-12-18T12:00:00.000Z",
      "2026-12-25T12:00:00.000Z",
    ]);
    const later = upcomingRuns(
      { type: "cron", cron: "0 12 1 * 5", timeZone: "UTC" },
      at("2026-12-26T00:00:00Z"),
      2,
    );
    expect(later.map(iso)).toEqual([
      "2027-01-01T12:00:00.000Z",
      "2027-01-08T12:00:00.000Z",
    ]);
  });
  it("finds a leap day years ahead", () => {
    expect(
      iso(nextCron(cron("0 12 29 2 *"), "UTC", at("2026-03-01T00:00:00Z"))),
    ).toBe("2028-02-29T12:00:00.000Z");
  });
  it("follows London time in another zone", () => {
    // 12:25 London in December is 14:25 in Bucharest (12:25Z).
    expect(
      iso(
        nextCron(
          cron("25 12 * * 1-5"),
          "Europe/London",
          at("2026-12-11T13:00:00Z"),
        ),
      ),
    ).toBe("2026-12-14T12:25:00.000Z");
  });
  it("handles fractional offsets", () => {
    // Kathmandu is UTC+05:45.
    expect(
      iso(
        nextCron(
          cron("0 9 * * *"),
          "Asia/Kathmandu",
          at("2026-12-11T00:00:00Z"),
        ),
      ),
    ).toBe("2026-12-11T03:15:00.000Z");
    // Lord Howe moves by 30 minutes in October (02:00 -> 02:30).
    expect(
      iso(
        nextCron(
          cron("15 2 * * *"),
          "Australia/Lord_Howe",
          at("2026-10-03T12:00:00Z"),
        ),
      ),
    ).toBe("2026-10-03T15:45:00.000Z");
  });
});

describe("daylight saving (Bucharest)", () => {
  const zone = "Europe/Bucharest";
  it("shifts a wall time in the spring gap forward by the gap", () => {
    // 29 Mar 2026: 03:00 EET jumps to 04:00 EEST; 03:30 runs at 04:30.
    const next = nextCron(cron("30 3 * * *"), zone, at("2026-03-28T12:00:00Z"));
    expect(iso(next)).toBe("2026-03-29T01:30:00.000Z");
    expect(wallOf(next!, zone)).toBe(Date.UTC(2026, 2, 29, 4, 30));
    // And then the normal time the next day.
    expect(iso(nextCron(cron("30 3 * * *"), zone, next!))).toBe(
      "2026-03-30T00:30:00.000Z",
    );
  });
  it("still finds the shifted run when asked during the shifted hour", () => {
    // 04:15 local on the spring day: 03:30 runs at 04:30, still ahead.
    expect(
      iso(nextCron(cron("30 3 * * *"), zone, at("2026-03-29T01:15:00Z"))),
    ).toBe("2026-03-29T01:30:00.000Z");
    // And an hourly pattern across the gap runs once per instant, in order.
    const runs = upcomingRuns(
      { type: "cron", cron: "30 * * * *", timeZone: zone },
      at("2026-03-28T23:00:00Z"),
      4,
    );
    for (let i = 1; i < runs.length; i++)
      expect(runs[i]!).toBeGreaterThan(runs[i - 1]!);
  });
  it("runs once, at the first occurrence, in the fall overlap", () => {
    // 25 Oct 2026: 04:00 EEST goes back to 03:00 EET; 03:30 happens twice.
    const first = nextCron(
      cron("30 3 * * *"),
      zone,
      at("2026-10-24T12:00:00Z"),
    );
    expect(iso(first)).toBe("2026-10-25T00:30:00.000Z");
    expect(iso(nextCron(cron("30 3 * * *"), zone, first!))).toBe(
      "2026-10-26T01:30:00.000Z",
    );
  });
  it("runs an hourly pattern once per wall hour across the overlap", () => {
    const runs = upcomingRuns(
      { type: "cron", cron: "0 * * * *", timeZone: zone },
      at("2026-10-24T22:30:00Z"),
      5,
    );
    expect(runs.map(iso)).toEqual([
      "2026-10-24T23:00:00.000Z", // 02:00 EEST
      "2026-10-25T00:00:00.000Z", // 03:00 EEST (first)
      "2026-10-25T02:00:00.000Z", // 04:00 EET
      "2026-10-25T03:00:00.000Z",
      "2026-10-25T04:00:00.000Z",
    ]);
    for (let i = 1; i < runs.length; i++)
      expect(runs[i]! - runs[i - 1]!).toBeGreaterThanOrEqual(3_600_000);
  });
  it("maps wall times to instants in both transitions", () => {
    expect(iso(instantOf(Date.UTC(2026, 9, 25, 3, 30), zone))).toBe(
      "2026-10-25T00:30:00.000Z",
    );
    expect(iso(instantOf(Date.UTC(2026, 2, 29, 3, 30), zone))).toBe(
      "2026-03-29T01:30:00.000Z",
    );
  });
});

describe("catch-up", () => {
  const daily = {
    type: "cron" as const,
    cron: "0 9 * * *",
    timeZone: "Europe/Bucharest",
  };
  it("keeps only the latest missed run", () => {
    // Due three days ago; the Mac was off until now.
    const planned = at("2026-12-08T07:00:00Z");
    const now = at("2026-12-11T12:00:00Z");
    expect(iso(latestRun(daily, planned, now))).toBe(
      "2026-12-11T07:00:00.000Z",
    );
    expect(iso(nextRun(daily, now))).toBe("2026-12-12T07:00:00.000Z");
  });
  it("finds the planned run when nothing later is due", () => {
    const planned = at("2026-12-11T07:00:00Z");
    expect(iso(latestRun(daily, planned, at("2026-12-11T07:00:30Z")))).toBe(
      "2026-12-11T07:00:00.000Z",
    );
  });
  it("keeps an interval's phase", () => {
    const every = {
      type: "every" as const,
      minutes: 60,
      anchor: at("2026-12-11T16:00:00Z"),
    };
    const now = at("2026-12-11T19:42:00Z");
    expect(iso(latestRun(every, every.anchor, now))).toBe(
      "2026-12-11T19:00:00.000Z",
    );
    expect(iso(nextRun(every, now))).toBe("2026-12-11T20:00:00.000Z");
  });
  it("never catches up past the end of a bounded repeat", () => {
    const every = {
      type: "every" as const,
      minutes: 30,
      anchor: at("2026-12-11T16:00:00Z"),
    };
    const until = at("2026-12-11T18:00:00Z");
    expect(
      iso(latestRun(every, every.anchor, at("2026-12-11T23:00:00Z"), until)),
    ).toBe("2026-12-11T17:30:00.000Z");
    expect(nextRun(every, at("2026-12-11T17:30:00Z"), until)).toBeNull();
  });
});

describe("input rules (v1)", () => {
  const now = at("2026-12-11T19:43:00Z");
  const base = {
    action: "notify" as const,
    payload: "Stand up and stretch",
    importance: "important" as const,
  };
  const check = (input: Parameters<typeof normalize>[0], chain = false) =>
    normalize(input, now, { chain });
  it("resolves in N minutes once, to a fixed time", () => {
    const result = check({ ...base, when: { inMinutes: 10.5 } });
    expect(result).toMatchObject({
      timing: { type: "once", at: now + 630_000 },
      nextAt: now + 630_000,
    });
  });
  it("needs an expiry for droppable items", () => {
    expect(
      check({ ...base, importance: "droppable", when: { inMinutes: 5 } }),
    ).toHaveProperty("error");
    expect(
      check({
        ...base,
        importance: "droppable",
        expiryMinutes: 10,
        when: { inMinutes: 5 },
      }),
    ).toMatchObject({ expiryMinutes: 10 });
  });
  it("limits text to 20,000 bytes and refuses blank text", () => {
    expect(
      check({ ...base, payload: "  ", when: { inMinutes: 5 } }),
    ).toHaveProperty("error");
    expect(
      check({ ...base, payload: "é".repeat(10_001), when: { inMinutes: 5 } }),
    ).toHaveProperty("error");
    expect(
      check({ ...base, payload: "é".repeat(10_000), when: { inMinutes: 5 } }),
    ).not.toHaveProperty("error");
  });
  it("refuses past times and bad zones", () => {
    expect(
      check({ ...base, when: { at: "2026-12-11T19:00:00+00:00" } }),
    ).toHaveProperty("error");
    expect(
      check({ ...base, when: { cron: "0 9 * * *", timeZone: "Mars/Olympus" } }),
    ).toHaveProperty("error");
  });
  it("bounds short repeats to 24 hours with an end", () => {
    expect(check({ ...base, when: { everyMinutes: 5 } })).toHaveProperty(
      "error",
    );
    expect(
      check({
        ...base,
        when: { everyMinutes: 5 },
        until: "2026-12-13T00:00:00Z",
      }),
    ).toHaveProperty("error");
    expect(
      check({
        ...base,
        when: { everyMinutes: 5 },
        until: "2026-12-11T23:00:00Z",
      }),
    ).toMatchObject({ rate: "budget", nextAt: now + 300_000 });
  });
  it("keeps wake-ups 5 minutes apart when bounded and hourly when open", () => {
    const wake = { ...base, action: "wake" as const };
    expect(
      check({
        ...wake,
        when: { everyMinutes: 3 },
        until: "2026-12-11T22:00:00Z",
      }),
    ).toHaveProperty("error");
    expect(
      check({
        ...wake,
        when: { cron: "*/2 * * * *", timeZone: "UTC" },
        until: "2026-12-11T22:00:00Z",
      }),
    ).toHaveProperty("error");
    expect(
      check({ ...wake, when: { cron: "*/30 * * * *", timeZone: "UTC" } }),
    ).toHaveProperty("error");
    expect(
      check({ ...wake, when: { cron: "0,30 * * * *", timeZone: "UTC" } }),
    ).toHaveProperty("error");
    expect(
      check({ ...wake, when: { cron: "0 * * * *", timeZone: "UTC" } }),
    ).toMatchObject({ rate: "ordinary" });
    expect(
      check({
        ...wake,
        when: { cron: "*/30 9-17 * * *", timeZone: "UTC" },
        until: "2026-12-12T10:00:00Z",
      }),
    ).toMatchObject({ rate: "budget" });
  });
  it("starts chains only when allowed, on one-off wake-ups, within 24 hours", () => {
    const chain = {
      ...base,
      action: "wake" as const,
      when: { inMinutes: 5 },
      chain: {},
    };
    expect(check(chain)).toHaveProperty("error");
    expect(check(chain, true)).toMatchObject({
      chain: { deadline: now + 4 * 3_600_000, maxHops: 30 },
      rate: "budget",
    });
    expect(
      check({ ...chain, chain: { deadline: "2026-12-13T00:00:00Z" } }, true),
    ).toHaveProperty("error");
    expect(check({ ...chain, chain: { maxHops: 31 } }, true)).toHaveProperty(
      "error",
    );
    expect(check({ ...chain, action: "notify" as const }, true)).toHaveProperty(
      "error",
    );
    expect(
      check({ ...chain, chain: { deadline: "2026-12-11T19:45:00Z" } }, true),
    ).toHaveProperty("error");
  });
});

describe("titles", () => {
  it("takes the words before a colon or the first sentence", () => {
    expect(scheduleTitle("Morning briefing: check my calendar.")).toBe(
      "Morning briefing",
    );
    expect(scheduleTitle("Stand up and stretch. Then drink water.")).toBe(
      "Stand up and stretch",
    );
    const long = scheduleTitle(
      "Check whether the nightly end to end run passed and if it failed add a task with the failing specs",
    );
    expect(long.length).toBeLessThanOrEqual(70);
    expect(long.endsWith("…")).toBe(true);
  });
});
