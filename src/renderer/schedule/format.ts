import type { RunOutcome, ScheduleItem } from "../../shared/schedule";
import { parseCron, type Timing } from "../../shared/schedule-time";

/** The Mac's time zone: every time shows in it. */
export const localZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

const clock = new Intl.DateTimeFormat(undefined, {
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});
const shortDay = new Intl.DateTimeFormat(undefined, {
  weekday: "short",
  day: "numeric",
  month: "short",
});
const shortDayYear = new Intl.DateTimeFormat(undefined, {
  weekday: "short",
  day: "numeric",
  month: "short",
  year: "numeric",
});
const weekdays = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
];
export const weekdayShort = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

export const hm = (at: number) => clock.format(at);
const dayKey = (at: number) => new Date(at).toDateString();
const addDays = (at: number, days: number) => {
  const date = new Date(at);
  date.setDate(date.getDate() + days);
  return date.getTime();
};

/** Today, Tomorrow, Yesterday or "Fri 11 Dec". */
export function dayLabel(at: number, now = Date.now()) {
  if (dayKey(at) === dayKey(now)) return "Today";
  if (dayKey(at) === dayKey(addDays(now, 1))) return "Tomorrow";
  if (dayKey(at) === dayKey(addDays(now, -1))) return "Yesterday";
  return new Date(at).getFullYear() === new Date(now).getFullYear()
    ? shortDay.format(at)
    : shortDayYear.format(at);
}
export const sameDay = (a: number, b: number) => dayKey(a) === dayKey(b);
export const isTomorrow = (at: number, now = Date.now()) =>
  dayKey(at) === dayKey(addDays(now, 1));
export const whenText = (at: number, now = Date.now()) =>
  `${dayLabel(at, now)}, ${hm(at)}`;
export const dateLabel = (at: number) => shortDay.format(at);

/** "in 5 min", "in 2 h 10 min", "in 3 days". */
export function relText(at: number, now = Date.now()) {
  const minutes = Math.round((at - now) / 60_000);
  if (minutes < 1) return "now";
  if (minutes < 60) return `in ${minutes} min`;
  if (minutes < 60 * 24) {
    const hours = Math.floor(minutes / 60);
    const rest = minutes % 60;
    return `in ${hours} h${rest ? ` ${rest} min` : ""}`;
  }
  const days = Math.round(minutes / 1440);
  return `in ${days} day${days > 1 ? "s" : ""}`;
}

export function minutesText(minutes: number) {
  if (minutes >= 60 && minutes % 60 === 0) {
    const hours = minutes / 60;
    return `${hours} hour${hours > 1 ? "s" : ""}`;
  }
  return `${minutes} min`;
}

/** "London" for Europe/London. */
export const zoneName = (zone: string) =>
  zone.split("/").at(-1)!.replace(/_/g, " ");

/** "UTC+2" for the zone at that time. */
export function offsetText(zone: string, at = Date.now()) {
  const part = new Intl.DateTimeFormat("en-US", {
    timeZone: zone,
    timeZoneName: "shortOffset",
  })
    .formatToParts(at)
    .find((item) => item.type === "timeZoneName")?.value;
  return (part ?? "UTC").replace("GMT", "UTC");
}

function listDays(days: number[]) {
  const sorted = [...days].sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7));
  if (sorted.length === 7) return "day";
  if (sorted.join() === "1,2,3,4,5") return "weekday";
  if (sorted.join() === "6,0") return "weekend day";
  const names = sorted.map((day) => weekdays[day]!);
  return names.length === 1
    ? names[0]!
    : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}

/** A simple cron as the picker writes it: one time a day on some days, or
 *  one day of the month. Null for anything else. */
export function simpleCron(pattern: string) {
  const parts = pattern.trim().split(/\s+/);
  const cron = parseCron(pattern);
  if (!cron || parts.length !== 5) return null;
  const [minute, hour, day, month, weekday] = parts as [
    string,
    string,
    string,
    string,
    string,
  ];
  if (!/^\d+$/.test(minute) || !/^\d+$/.test(hour) || month !== "*")
    return null;
  const time = `${hour.padStart(2, "0")}:${minute.padStart(2, "0")}`;
  if (day === "*")
    return {
      kind: "weekly" as const,
      time,
      days: weekday === "*" ? [0, 1, 2, 3, 4, 5, 6] : [...cron.weekdays],
    };
  if (/^\d+$/.test(day) && weekday === "*")
    return { kind: "monthly" as const, time, day: Number(day) };
  return null;
}

function cronWords(pattern: string) {
  const simple = simpleCron(pattern);
  if (!simple) return null;
  if (simple.kind === "monthly")
    return `On day ${simple.day} of every month at ${simple.time}`;
  return `Every ${listDays(simple.days)} at ${simple.time}`;
}

/** A schedule's timing in plain words. */
export function ruleWords(
  timing: Timing,
  until: number | null,
  now = Date.now(),
) {
  if (timing.type === "once") {
    const label = dayLabel(timing.at, now);
    return `Once, ${["Today", "Tomorrow"].includes(label) ? label.toLowerCase() : label} at ${hm(timing.at)}`;
  }
  const end =
    until === null
      ? ""
      : ` until ${hm(until)}${sameDay(until, now) ? " today" : isTomorrow(until, now) ? " tomorrow" : ` ${dateLabel(until)}`}`;
  if (timing.type === "every")
    return `Every ${minutesText(timing.minutes)}${end}`;
  const words = cronWords(timing.cron) ?? `Custom pattern ${timing.cron}`;
  const zone =
    timing.timeZone === localZone()
      ? ""
      : `, ${zoneName(timing.timeZone)} time`;
  return words + zone + end;
}

export const kindLabel = (item: Pick<ScheduleItem, "action" | "chain">) =>
  item.chain
    ? "Wake-up chain"
    : item.action === "wake"
      ? "Wake-up"
      : "Reminder";

/** What happens when it is late, as the row and the detail say it. */
export function lateWords(
  item: Pick<ScheduleItem, "action" | "importance" | "expiryMinutes">,
  agentName: string,
) {
  const who =
    item.action === "wake"
      ? `If ${agentName} is busy, AgentOS is closed or the Mac is asleep`
      : "If AgentOS is closed or the Mac is asleep";
  return item.importance === "important" || item.expiryMinutes === null
    ? `${who}: ${item.action === "wake" ? "runs" : "delivered"} late, never skipped`
    : `${who}: skipped when more than ${minutesText(item.expiryMinutes)} late`;
}

export const outcomes: Record<
  RunOutcome,
  { label: string; tone: "ok" | "warn" | "bad" | "accent" | "" }
> = {
  pending: { label: "Waiting", tone: "" },
  running: { label: "Running", tone: "accent" },
  delivered: { label: "Delivered", tone: "ok" },
  finished: { label: "Finished", tone: "ok" },
  quiet: { label: "Nothing to report", tone: "" },
  skipped: { label: "Skipped", tone: "warn" },
  failed: { label: "Failed", tone: "bad" },
  cancelled: { label: "Cancelled", tone: "" },
  stopped: { label: "Chain stopped", tone: "warn" },
};
export const historyOutcomes: RunOutcome[] = [
  "delivered",
  "finished",
  "quiet",
  "skipped",
  "failed",
  "cancelled",
  "stopped",
];
