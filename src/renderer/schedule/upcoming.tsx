import { useEffect, useMemo, useRef, useState } from "react";
import {
  ChevronRight,
  Clock,
  Folder,
  LoaderCircle,
  Pause,
  Plus,
  Repeat,
  TriangleAlert,
  Link,
} from "lucide-react";
import type { Project } from "../../shared/tasks";
import type { ScheduleItem, ScheduleLimitsState } from "../../shared/schedule";
import { scheduleLimits } from "../../shared/schedule";
import { upcomingRuns } from "../../shared/schedule-time";
import type { ChatAgent } from "../../shared/shell";
import { Button } from "../ui/controls";
import { EmptyState } from "../ui/feedback";
import { cn } from "../lib/utils";
import { Choice } from "../work/parts";
import {
  dateLabel,
  hm,
  isTomorrow,
  kindLabel,
  localZone,
  minutesText,
  relText,
  ruleWords,
  sameDay,
  whenText,
} from "./format";
import { KindIcon, ToneBadge } from "./parts";

type Group =
  "running" | "waiting" | "today" | "tomorrow" | "later" | "paused" | "damaged";

/** When a schedule runs next: its next planned time, or its run waiting
 *  to start. */
export const nextOf = (item: ScheduleItem) =>
  item.waiting?.plannedAt ?? item.nextAt;

function groupOf(item: ScheduleItem, now: number): Group | undefined {
  if (item.damaged) return "damaged";
  if (item.running) return "running";
  if (item.paused) return "paused";
  if (item.waiting?.limit) return "waiting";
  const next = nextOf(item);
  if (next === null) return undefined;
  if (next <= now || sameDay(next, now)) return "today";
  if (isTomorrow(next, now)) return "tomorrow";
  return "later";
}

const groups: { key: Group; title: string; note?: string }[] = [
  { key: "running", title: "Running now" },
  {
    key: "waiting",
    title: "Waiting to start",
    note: "the hourly wake-up limit is used up",
  },
  { key: "today", title: "Today" },
  { key: "tomorrow", title: "Tomorrow" },
  { key: "later", title: "Later" },
  { key: "paused", title: "Paused", note: "won’t run until resumed" },
  { key: "damaged", title: "Can’t be read" },
];

function Row({
  item,
  group,
  selected,
  now,
  open,
  cancelDamaged,
}: {
  item: ScheduleItem;
  group: Group;
  selected: boolean;
  now: number;
  open(): void;
  cancelDamaged(): void;
}) {
  if (group === "damaged")
    return (
      <div className="grid grid-cols-[4.5rem_1.25rem_minmax(0,1fr)_auto] items-center gap-3 px-4 py-3">
        <span className="font-semibold tabular-nums">—</span>
        <TriangleAlert aria-hidden="true" className="size-4 text-warning" />
        <span className="flex min-w-0 flex-col gap-0.5">
          <span className="font-medium">Schedule details can’t be read</span>
          <span className="text-xs text-muted-foreground">
            Its saved details are damaged. It won’t run. You can cancel it.
          </span>
        </span>
        <Button variant="outline" size="sm" onClick={cancelDamaged}>
          Cancel
        </Button>
      </div>
    );
  const next = nextOf(item);
  const timing = item.timing!;
  const when =
    group === "running" ? (
      <>
        <b>Now</b>
        <small>running</small>
      </>
    ) : group === "paused" || next === null ? (
      <>
        <b>—</b>
        <small>paused</small>
      </>
    ) : group === "waiting" ? (
      <>
        <b>{hm(next)}</b>
        <small>due</small>
      </>
    ) : group === "later" ? (
      <>
        <b>{hm(next)}</b>
        <small>{dateLabel(next)}</small>
      </>
    ) : (
      <>
        <b>{hm(next)}</b>
        <small>{next <= now ? "due now" : relText(next, now)}</small>
      </>
    );
  const meta = [
    kindLabel(item),
    item.chain
      ? `Picks each next time · ends ${hm(item.chain.deadline)}`
      : ruleWords(timing, item.until, now),
    item.projectName,
  ];
  if (item.importance === "droppable" && item.expiryMinutes !== null)
    meta.push(`skip if ${minutesText(item.expiryMinutes)} late`);
  if (
    timing.type === "cron" &&
    timing.timeZone !== localZone() &&
    next !== null
  )
    meta.push(`${hm(next)} here`);
  const label = `${kindLabel(item)}: ${item.title}. ${
    group === "paused"
      ? "Paused"
      : group === "waiting"
        ? "Waiting for the hourly limit"
        : group === "running"
          ? "Running now"
          : next !== null
            ? whenText(next, now)
            : ""
  }`;
  return (
    <Button
      variant="ghost"
      id={`schedule-row-${item.id}`}
      data-schedule={item.number}
      aria-label={label}
      aria-current={selected ? "true" : undefined}
      className={cn(
        "grid h-auto w-full grid-cols-[4.5rem_1.25rem_minmax(0,1fr)_auto] items-start gap-3 rounded-none px-4 py-3 text-left font-normal whitespace-normal",
        selected && "bg-accent",
        group === "paused" && "opacity-80",
      )}
      onClick={open}
    >
      <span className="flex flex-col tabular-nums [&_b]:font-semibold [&_small]:text-xs [&_small]:text-muted-foreground">
        {when}
      </span>
      <KindIcon
        item={item}
        className={cn(
          "mt-0.5",
          item.action === "wake" ? "text-primary" : "text-muted-foreground",
        )}
      />
      <span className="flex min-w-0 flex-col gap-0.5">
        <span className="font-medium [overflow-wrap:anywhere]">
          {item.title}
        </span>
        <span className="flex flex-wrap gap-x-2 text-xs text-muted-foreground">
          {meta.map((part, index) => (
            <span key={index} className="flex items-center gap-1">
              {index === 2 && <Folder aria-hidden="true" className="size-3" />}
              {part}
            </span>
          ))}
        </span>
      </span>
      <span className="flex items-center gap-1.5">
        {item.chain ? (
          <ToneBadge tone="accent">
            <Link aria-hidden="true" />
            Check {item.chain.hop} of {item.chain.maxHops}
          </ToneBadge>
        ) : timing.type !== "once" ? (
          <ToneBadge>
            <Repeat aria-hidden="true" />
            {item.until !== null ? `Until ${hm(item.until)}` : "Repeats"}
          </ToneBadge>
        ) : null}
        {group === "paused" && (
          <ToneBadge tone="warn">
            <Pause aria-hidden="true" />
            {item.paused?.reason === "project" ? "Project archived" : "Paused"}
          </ToneBadge>
        )}
        {group === "running" && (
          <ToneBadge tone="accent">
            <LoaderCircle
              aria-hidden="true"
              className="motion-safe:animate-spin"
            />
            Running
          </ToneBadge>
        )}
        {group === "waiting" && item.waiting?.retryAt && (
          <ToneBadge tone="warn">
            <Clock aria-hidden="true" />
            Starts after {hm(item.waiting.retryAt)}
          </ToneBadge>
        )}
        <ChevronRight
          aria-hidden="true"
          className="size-4 text-muted-foreground"
        />
      </span>
    </Button>
  );
}

/** The next 24 hours: reminders as circles on the top line, wake-ups as
 *  diamonds on the bottom line, so colour is never the only cue. */
function DayStrip({
  items,
  now,
  selected,
  pick,
}: {
  items: ScheduleItem[];
  now: number;
  selected?: string;
  pick(id: string): void;
}) {
  const end = now + 24 * 3_600_000;
  const marks = items.flatMap((item) => {
    if (item.paused || item.damaged || !item.timing) return [];
    const runs = item.chain
      ? nextOf(item) !== null
        ? [nextOf(item)!]
        : []
      : upcomingRuns(item.timing, now, 48, item.until, end);
    const waiting = item.waiting && !item.chain ? [item.waiting.plannedAt] : [];
    return [...waiting, ...runs]
      .filter((at) => at < end)
      .map((at) => ({ item, at: Math.max(at, now) }));
  });
  const ticks: number[] = [];
  for (let hour = 0; hour < 24; hour += 3) {
    const tick = new Date(now);
    tick.setHours(hour, 0, 0, 0);
    if (tick.getTime() <= now) tick.setDate(tick.getDate() + 1);
    ticks.push(tick.getTime());
  }
  const left = (at: number) => `${((at - now) / (end - now)) * 100}%`;
  return (
    <section
      aria-labelledby="strip-title"
      className="rounded-xl border bg-card px-4 pt-3 pb-2"
    >
      <div className="flex justify-between text-xs text-muted-foreground">
        <span id="strip-title">
          <b className="font-semibold text-foreground">Next 24 hours</b> ·{" "}
          {marks.length} run{marks.length === 1 ? "" : "s"}
        </span>
        <span className="tabular-nums">until {whenText(end, now)}</span>
      </div>
      <div className="relative mt-2 mb-5 h-[52px]">
        <div className="absolute inset-x-0 top-[14px] h-px bg-border" />
        <div className="absolute inset-x-0 top-[38px] h-px bg-border" />
        <div
          className="absolute top-0 bottom-0 left-0 w-0.5 rounded bg-primary"
          title={`Now, ${hm(now)}`}
        />
        {ticks.map((tick) => (
          <span
            key={tick}
            aria-hidden="true"
            className="absolute top-[52px] -translate-x-1/2 text-[11px] text-muted-foreground tabular-nums"
            style={{ left: left(tick) }}
          >
            {hm(tick)}
          </span>
        ))}
        {marks.map(({ item, at }, index) => {
          const wake = item.action === "wake";
          return (
            <Button
              key={`${item.id}:${at}:${index}`}
              variant="ghost"
              size="icon-xs"
              aria-pressed={selected === item.id}
              aria-label={`${kindLabel(item)} at ${hm(at)}${sameDay(at, now) ? "" : " tomorrow"}: ${item.title}`}
              title={`${hm(at)} · ${item.title}`}
              className="absolute size-5 -translate-x-1/2 -translate-y-1/2 rounded-full p-0"
              style={{
                left: `max(10px, ${left(at)})`,
                top: wake ? 38 : 14,
              }}
              onClick={() => pick(item.id)}
            >
              <i
                aria-hidden="true"
                className={cn(
                  "block size-2.5 border-2 border-primary",
                  wake ? "rotate-45 bg-primary" : "rounded-full bg-card",
                  selected === item.id && "ring-2 ring-ring ring-offset-1",
                )}
              />
            </Button>
          );
        })}
      </div>
      <div
        aria-hidden="true"
        className="flex gap-4 text-[11px] text-muted-foreground"
      >
        <span className="flex items-center gap-1.5">
          <i className="block size-2 rounded-full border-2 border-primary" />
          Reminder (top line)
        </span>
        <span className="flex items-center gap-1.5">
          <i className="block size-2 rotate-45 border-2 border-primary bg-primary" />
          Wake-up (bottom line)
        </span>
      </div>
    </section>
  );
}

export function LimitsLine({ limits }: { limits?: ScheduleLimitsState }) {
  if (!limits) return null;
  const full = (used: number, max: number) => used >= max;
  return (
    <p
      aria-label="Wake-up limits"
      className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground"
    >
      {(
        [
          ["Active wake-ups", limits.activeWakes, scheduleLimits.activeWakes],
          [
            "Wake-up starts this hour",
            limits.wakeStarts,
            scheduleLimits.wakeStartsPerHour,
          ],
          [
            "Chain and short-repeat starts this hour",
            limits.budgetStarts,
            scheduleLimits.budgetStartsPerHour,
          ],
        ] as const
      ).map(([label, used, max]) => (
        <span key={label} className={cn(full(used, max) && "text-warning")}>
          {label}{" "}
          <b className="font-semibold tabular-nums">
            {used} of {max}
          </b>
          {full(used, max) && <span className="sr-only"> (limit reached)</span>}
        </span>
      ))}
    </p>
  );
}

export function Upcoming({
  agent,
  items,
  projects,
  limits,
  open,
  create,
  cancelDamaged,
}: {
  agent: ChatAgent;
  items: ScheduleItem[];
  projects: Project[] | undefined;
  limits?: ScheduleLimitsState;
  open(id: string): void;
  create(): void;
  cancelDamaged(id: string): void;
}) {
  const [now, setNow] = useState(() => Date.now());
  // Relative times ("in 5 min") follow the clock.
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);
  const [kind, setKind] = useState<"all" | "notify" | "wake">("all");
  const [projectId, setProjectId] = useState("all");
  const [selected, setSelected] = useState<string>();
  const list = useRef<HTMLDivElement>(null);
  const shown = items.filter(
    (item) =>
      (kind === "all" || item.action === kind) &&
      (projectId === "all" || item.projectId === projectId),
  );
  const grouped = useMemo(() => {
    const map = new Map<Group, ScheduleItem[]>();
    for (const item of shown) {
      const group = groupOf(item, now);
      if (group) map.set(group, [...(map.get(group) ?? []), item]);
    }
    for (const key of ["today", "tomorrow", "later"] as const)
      map.get(key)?.sort((a, b) => (nextOf(a) ?? 0) - (nextOf(b) ?? 0));
    return map;
  }, [shown, now]);
  if (!items.length)
    return (
      <EmptyState
        icon={<Clock aria-hidden="true" className="size-8 text-primary" />}
        title="Nothing scheduled"
        action={
          <Button onClick={create}>
            <Plus aria-hidden="true" />
            New schedule
          </Button>
        }
      >
        Ask {agent.name} in any chat, or add one here. Reminders send you a
        message at a set time. Wake-ups have {agent.name} work on something by
        itself, in a chat of the project.
        <span className="mt-3 flex flex-col gap-1 text-sm italic">
          <span>“Remind me at 17:00 to call Ana.”</span>
          <span>“Every weekday at 9, check my PRs and summarise them.”</span>
          <span>
            “Watch PR #52 every half hour until it’s merged, stop by 2am.”
          </span>
        </span>
      </EmptyState>
    );
  const narrowed = kind !== "all" || projectId !== "all";
  return (
    <div className="flex flex-col gap-4">
      <LimitsLine limits={limits} />
      <DayStrip
        items={shown}
        now={now}
        selected={selected}
        pick={(id) => {
          setSelected(id);
          const row = list.current?.querySelector<HTMLElement>(
            `#schedule-row-${id}`,
          );
          row?.scrollIntoView({ block: "nearest" });
          row?.focus({ preventScroll: true });
        }}
      />
      <div
        role="group"
        aria-label="Filter upcoming"
        className="flex flex-wrap items-center gap-2"
      >
        <div role="group" aria-label="Kind" className="flex gap-1">
          {(
            [
              ["all", "All"],
              ["notify", "Reminders"],
              ["wake", "Wake-ups"],
            ] as const
          ).map(([value, label]) => (
            <Button
              key={value}
              size="sm"
              variant={kind === value ? "secondary" : "ghost"}
              aria-pressed={kind === value}
              onClick={() => setKind(value)}
            >
              {label}
            </Button>
          ))}
        </div>
        <Choice
          label="Filter by project"
          value={projectId}
          change={setProjectId}
          options={[
            { value: "all", label: "All projects" },
            ...(projects ?? []).map((project) => ({
              value: project.id,
              label: project.archivedAt
                ? `${project.name} (archived)`
                : project.name,
            })),
          ]}
        />
        {narrowed && (
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              setKind("all");
              setProjectId("all");
            }}
          >
            Clear filters
          </Button>
        )}
        <span className="sr-only" aria-live="polite">
          {shown.length} schedule{shown.length === 1 ? "" : "s"} shown
        </span>
      </div>
      <div ref={list} className="flex flex-col gap-5">
        {!shown.length && (
          <p className="text-sm text-muted-foreground">
            Nothing upcoming matches these filters.
          </p>
        )}
        {groups.map(({ key, title, note }) => {
          const entries = grouped.get(key);
          if (!entries?.length) return null;
          return (
            <section key={key} aria-labelledby={`schedule-group-${key}`}>
              <h3
                id={`schedule-group-${key}`}
                className="mb-2 text-sm font-semibold"
              >
                {title}
                {key === "today" || key === "tomorrow" ? (
                  <small className="ml-2 font-normal text-muted-foreground">
                    {dateLabel(key === "today" ? now : now + 86_400_000)}
                  </small>
                ) : note ? (
                  <small className="ml-2 font-normal text-muted-foreground">
                    {note}
                  </small>
                ) : null}
              </h3>
              <ul className="flex flex-col divide-y rounded-xl border bg-card">
                {entries.map((item) => (
                  <li key={item.id}>
                    <Row
                      item={item}
                      group={key}
                      now={now}
                      selected={selected === item.id}
                      open={() => open(item.id)}
                      cancelDamaged={() => cancelDamaged(item.id)}
                    />
                  </li>
                ))}
              </ul>
            </section>
          );
        })}
      </div>
    </div>
  );
}
