import { z } from "zod";
import { allOrigins, defineTool } from "./catalogue";

export const clockOutput = z.strictObject({
  localIso: z.string(),
  timeZone: z.string(),
  weekday: z.string(),
  localText: z.string(),
  utcIso: z.iso.datetime(),
  epochMs: z.number().int(),
});

const pad = (value: number, length = 2) =>
  String(Math.abs(value)).padStart(length, "0");

/** The host clock as v1's `now` reported it, in the host's time zone. */
export function readClock(
  at = new Date(),
  timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone,
): z.infer<typeof clockOutput> {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone,
      hourCycle: "h23",
      weekday: "long",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    })
      .formatToParts(at)
      .map(({ type, value }) => [type, value]),
  );
  const date = `${parts.year}-${parts.month}-${parts.day}`;
  const time = `${parts.hour}:${parts.minute}:${parts.second}`;
  const local = Date.UTC(
    Number(parts.year),
    Number(parts.month) - 1,
    Number(parts.day),
    Number(parts.hour),
    Number(parts.minute),
    Number(parts.second),
    at.getUTCMilliseconds(),
  );
  const minutes = Math.round((local - at.getTime()) / 60_000);
  const offset =
    (minutes < 0 ? "-" : "+") +
    pad(Math.trunc(minutes / 60)) +
    ":" +
    pad(minutes % 60);
  return {
    localIso: `${date}T${time}.${pad(at.getUTCMilliseconds(), 3)}${offset}`,
    timeZone,
    weekday: String(parts.weekday),
    localText: `${parts.weekday}, ${date} ${time} ${timeZone} (UTC${offset})`,
    utcIso: at.toISOString(),
    epochMs: at.getTime(),
  };
}

export const clockTools = (clock: () => Date = () => new Date()) => [
  defineTool({
    name: "now",
    family: "clock",
    description:
      "Use this whenever you need the current date, time, weekday or time zone, even if your context already mentions a date; don't run `date` or guess. Reads the AgentOS host clock and returns local ISO date-time with offset, IANA time zone, weekday, a 24-hour local string, UTC ISO time and epoch milliseconds.",
    preferOver: [
      "running `date`",
      "trusting a date already in your system prompt",
    ],
    kind: "system",
    core: true,
    hot: true,
    origins: allOrigins,
    input: z.strictObject({}),
    output: clockOutput,
    run: () => readClock(clock()),
  }),
];
