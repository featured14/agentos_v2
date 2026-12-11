/**
 * The scheduler's clock rules, shared by the scheduler process (due times,
 * catch-up) and the renderer (plain words and the next-runs preview). Pure:
 * only `Intl` and `Date`, no Node or DOM APIs.
 *
 * Cron: five numeric fields (minute, hour, day of month, month, day of
 * week 0-7 with 0 and 7 Sunday), with lists, ranges and steps. No seconds,
 * names, macros or random fields. When both day fields are restricted
 * (neither is `*`), either one can match, as in v1.
 *
 * Time zones: a cron runs on the wall clock of its IANA zone. A wall time in
 * a spring-forward gap runs shifted forward by the size of the gap (03:30 in
 * Bucharest's gap runs at 04:30). In a fall-back overlap each wall time runs
 * once, at its first occurrence, so a daily schedule never runs twice.
 */

const minute = 60_000;
const day = 86_400_000;
/** How far ahead a cron lookup searches (leap days included). */
const horizonDays = 366 * 8 + 2;

export interface Cron {
  minutes: readonly number[];
  hours: readonly number[];
  days: ReadonlySet<number>;
  months: ReadonlySet<number>;
  weekdays: ReadonlySet<number>;
  dayRestricted: boolean;
  weekdayRestricted: boolean;
}

const fields = [
  [0, 59],
  [0, 23],
  [1, 31],
  [1, 12],
  [0, 7],
] as const;

/** Parses a five-field numeric cron pattern, or returns null. */
export function parseCron(pattern: string): Cron | null {
  const parts = pattern.trim().split(/\s+/);
  if (parts.length !== 5 || pattern.length > 200) return null;
  const sets: number[][] = [];
  for (let index = 0; index < 5; index++) {
    const [min, max] = fields[index]!;
    const values = new Set<number>();
    for (const piece of parts[index]!.split(",")) {
      const match = /^(\*|(\d{1,2})(?:-(\d{1,2}))?)(?:\/(\d{1,2}))?$/.exec(
        piece,
      );
      if (!match) return null;
      const step = match[4] === undefined ? 1 : Number(match[4]);
      let low: number = min;
      let high: number = max;
      if (match[1] !== "*") {
        low = Number(match[2]);
        high =
          match[3] !== undefined
            ? Number(match[3])
            : match[4] !== undefined
              ? max
              : low;
      }
      if (step < 1 || low < min || high > max || low > high) return null;
      for (let value = low; value <= high; value += step)
        values.add(index === 4 && value === 7 ? 0 : value);
    }
    sets.push([...values].sort((a, b) => a - b));
  }
  return {
    minutes: sets[0]!,
    hours: sets[1]!,
    days: new Set(sets[2]),
    months: new Set(sets[3]),
    weekdays: new Set(sets[4]),
    dayRestricted: parts[2] !== "*",
    weekdayRestricted: parts[4] !== "*",
  };
}

const formatters = new Map<string, Intl.DateTimeFormat>();
function formatter(timeZone: string) {
  let found = formatters.get(timeZone);
  if (!found) {
    found = new Intl.DateTimeFormat("en-US", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
      second: "numeric",
    });
    formatters.set(timeZone, found);
  }
  return found;
}

/** Whether `timeZone` is an IANA zone this runtime knows. */
export function validZone(timeZone: string): boolean {
  if (!timeZone || timeZone.length > 64) return false;
  try {
    formatter(timeZone);
    return true;
  } catch {
    return false;
  }
}

/** The wall clock of `at` in `timeZone`, as a UTC timestamp with the same
 *  fields (seconds dropped). */
export function wallOf(at: number, timeZone: string): number {
  const parts: Record<string, number> = {};
  for (const { type, value } of formatter(timeZone).formatToParts(at))
    if (type !== "literal") parts[type] = Number(value);
  return Date.UTC(
    parts.year!,
    parts.month! - 1,
    parts.day!,
    parts.hour!,
    parts.minute!,
  );
}

/** The instant a wall time (UTC fields) first occurs in `timeZone`; inside a
 *  spring-forward gap, the wall time shifted forward by the gap. */
export function instantOf(wall: number, timeZone: string): number {
  const offset = (at: number) =>
    wallOf(at, timeZone) - (at - (((at % minute) + minute) % minute));
  const before = wall - offset(wall - day);
  const after = wall - offset(wall + day);
  const valid = [before, after]
    .filter((at) => wallOf(at, timeZone) === wall)
    .sort((a, b) => a - b);
  return valid[0] ?? before;
}

function dayMatches(cron: Cron, wall: number) {
  const date = new Date(wall);
  if (!cron.months.has(date.getUTCMonth() + 1)) return false;
  const byDay = cron.days.has(date.getUTCDate());
  const byWeekday = cron.weekdays.has(date.getUTCDay());
  if (cron.dayRestricted && cron.weekdayRestricted) return byDay || byWeekday;
  if (cron.dayRestricted) return byDay;
  if (cron.weekdayRestricted) return byWeekday;
  return true;
}

/** The first run of `cron` strictly after `after`, or null within eight
 *  years. Each wall time runs once (see the module notes). */
export function nextCron(
  cron: Cron,
  timeZone: string,
  after: number,
): number | null {
  // Start a few hours of wall time back: a wall time in a spring gap runs
  // shifted forward, so it can still be ahead of `after`.
  const back = 3 * 3_600_000;
  const start = wallOf(after, timeZone) - back;
  const first = start - (start % day);
  let best: { at: number; wall: number } | undefined;
  for (let index = 0; index < horizonDays; index++) {
    const date = first + index * day;
    if (best && date > best.wall + back) break;
    if (!dayMatches(cron, date)) continue;
    for (const hour of cron.hours)
      for (const minuteOfHour of cron.minutes) {
        const wall = date + hour * 3_600_000 + minuteOfHour * minute;
        if (wall < start) continue;
        if (best && wall > best.wall + back) return best.at;
        // A wall time whose first occurrence has passed is not run again
        // in a repeated hour.
        const at = instantOf(wall, timeZone);
        if (at > after && (!best || at < best.at)) best = { at, wall };
      }
  }
  return best?.at ?? null;
}

/** The latest run of `cron` at or before `atOrBefore` and not before
 *  `notBefore`, or null. */
export function previousCron(
  cron: Cron,
  timeZone: string,
  atOrBefore: number,
  notBefore: number,
): number | null {
  const end = wallOf(atOrBefore, timeZone);
  const last = end - (end % day);
  const stop = wallOf(notBefore, timeZone) - day;
  for (let date = last; date >= stop; date -= day) {
    if (!dayMatches(cron, date)) continue;
    for (let h = cron.hours.length - 1; h >= 0; h--)
      for (let m = cron.minutes.length - 1; m >= 0; m--) {
        const wall =
          date + cron.hours[h]! * 3_600_000 + cron.minutes[m]! * minute;
        if (wall > end) continue;
        const at = instantOf(wall, timeZone);
        if (at <= atOrBefore) return at >= notBefore ? at : null;
      }
  }
  return null;
}

/** A schedule's timing as stored (absolute times are epoch milliseconds). */
export type Timing =
  | { type: "once"; at: number }
  | { type: "every"; minutes: number; anchor: number }
  | { type: "cron"; cron: string; timeZone: string };

/** The first run strictly after `after` and before `until` (exclusive), or
 *  null when there is none. */
export function nextRun(
  timing: Timing,
  after: number,
  until?: number | null,
): number | null {
  let next: number | null;
  if (timing.type === "once") next = timing.at > after ? timing.at : null;
  else if (timing.type === "every") {
    const step = timing.minutes * minute;
    next =
      after < timing.anchor
        ? timing.anchor
        : timing.anchor +
          (Math.floor((after - timing.anchor) / step) + 1) * step;
  } else {
    const cron = parseCron(timing.cron);
    next = cron ? nextCron(cron, timing.timeZone, after) : null;
  }
  return next !== null && (until == null || next < until) ? next : null;
}

/** The latest run at or before `now` and at or after `from` (the missed
 *  run catch-up keeps), or null. */
export function latestRun(
  timing: Timing,
  from: number,
  now: number,
  until?: number | null,
): number | null {
  const end = until == null ? now : Math.min(now, until - 1);
  if (end < from) return null;
  if (timing.type === "once")
    return timing.at >= from && timing.at <= end ? timing.at : null;
  if (timing.type === "every") {
    if (end < timing.anchor) return null;
    const step = timing.minutes * minute;
    const at = timing.anchor + Math.floor((end - timing.anchor) / step) * step;
    return at >= from ? at : null;
  }
  const cron = parseCron(timing.cron);
  if (!cron) return null;
  const found = previousCron(cron, timing.timeZone, end, from);
  // Gap shifts can order runs differently from wall times: the planned run
  // that is due is the representative if no later one was found.
  return found ?? (from <= end ? from : null);
}

/** Up to `count` runs after `after`, for previews and the 24-hour strip. */
export function upcomingRuns(
  timing: Timing,
  after: number,
  count: number,
  until?: number | null,
  before?: number,
): number[] {
  const runs: number[] = [];
  let cursor = after;
  while (runs.length < count) {
    const next = nextRun(timing, cursor, until);
    if (next === null || (before !== undefined && next >= before)) break;
    runs.push(next);
    cursor = next;
  }
  return runs;
}

/** The smallest gap between consecutive runs in [from, to), or null when
 *  there are fewer than two. Bounded to `limit` runs. */
export function smallestGap(
  timing: Timing,
  from: number,
  to: number,
  limit = 1500,
): number | null {
  const runs = upcomingRuns(timing, from - 1, limit, to);
  let gap: number | null = null;
  for (let index = 1; index < runs.length; index++) {
    const value = runs[index]! - runs[index - 1]!;
    if (gap === null || value < gap) gap = value;
  }
  return gap;
}
