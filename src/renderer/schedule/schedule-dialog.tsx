import { useMemo, useState, type KeyboardEvent } from "react";
import { AlarmClock, Bell, ChevronDown, TriangleAlert } from "lucide-react";
import {
  normalize,
  type ScheduleInput,
  type ScheduleItem,
} from "../../shared/schedule";
import { upcomingRuns } from "../../shared/schedule-time";
import type { ChatAgent } from "../../shared/shell";
import type { ChatSummary, Project } from "../../shared/tasks";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "../components/ui/collapsible";
import { Label } from "../components/ui/label";
import { Button, Input, Switch, Textarea } from "../ui/controls";
import { Notice } from "../ui/feedback";
import { Modal } from "../ui/modal";
import { cn } from "../lib/utils";
import { Choice } from "../work/parts";
import { work } from "../work/api";
import { schedule } from "./api";
import {
  localZone,
  relText,
  ruleWords,
  simpleCron,
  weekdayShort,
  whenText,
} from "./format";

type RepeatType = "daily" | "weekly" | "monthly" | "every";
export interface Draft {
  action: "notify" | "wake";
  text: string;
  projectId: string;
  /** A chat ID, "new" (a new chat each run) or "create" (a new chat now). */
  chatId: string;
  chatTouched: boolean;
  when: "once" | "repeat";
  once: { how: "in" | "at"; minutes: string; date: string; time: string };
  repeat: {
    type: RepeatType;
    days: number[];
    time: string;
    day: string;
    minutes: string;
    start: string;
    until: string;
  };
  advanced: boolean;
  cron: string;
  timeZone: string;
  late: { mode: "always" | "skip"; minutes: string };
}

const pad = (value: number) => String(value).padStart(2, "0");
const dateValue = (at: Date) =>
  `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`;
const timeValue = (at: Date) => `${pad(at.getHours())}:${pad(at.getMinutes())}`;
const localAt = (date: string, time: string) => {
  const [y, m, d] = date.split("-").map(Number);
  const [h, mi] = time.split(":").map(Number);
  return new Date(y!, (m ?? 1) - 1, d ?? 1, h ?? 0, mi ?? 0);
};
/** Today at a time; the next day when it is not after `after`. */
const todayAt = (time: string, after?: Date) => {
  const at = localAt(dateValue(new Date()), time);
  if (after && at <= after) at.setDate(at.getDate() + 1);
  return at;
};

function defaultChat(
  draft: Pick<Draft, "action" | "when" | "projectId">,
  chats: ChatSummary[],
) {
  // A repeating wake-up gets a new chat each run, so a daily briefing
  // doesn't pile up in one thread; everything else uses the project's most
  // recent chat.
  if (draft.action === "wake" && draft.when === "repeat") return "new";
  const newest = chats.find((chat) => chat.projectId === draft.projectId);
  return newest?.id ?? (draft.action === "wake" ? "new" : "create");
}

export function blankDraft(
  projects: Project[],
  chats: ChatSummary[],
  projectId?: string,
): Draft {
  const now = new Date();
  const tomorrow = new Date(now);
  tomorrow.setDate(now.getDate() + 1);
  const project =
    projects.find((item) => item.id === projectId && !item.archivedAt) ??
    projects.find((item) => item.general)!;
  const base = {
    action: "notify" as const,
    when: "once" as const,
    projectId: project.id,
  };
  return {
    ...base,
    text: "",
    chatId: defaultChat(base, chats),
    chatTouched: false,
    once: {
      how: "in",
      minutes: "30",
      date: dateValue(tomorrow),
      time: "09:00",
    },
    repeat: {
      type: "weekly",
      days: [1, 2, 3, 4, 5],
      time: "09:00",
      day: "1",
      minutes: "30",
      start: timeValue(now),
      until: "23:30",
    },
    advanced: false,
    cron: "0 9 * * 1-5",
    timeZone: localZone(),
    late: { mode: "always", minutes: "10" },
  };
}

export function draftFrom(item: ScheduleItem, projects: Project[]): Draft {
  const draft = blankDraft(projects, [], item.projectId);
  draft.projectId = item.projectId;
  draft.action = item.action;
  draft.text = item.payload ?? "";
  draft.chatId = item.chatId ?? "new";
  draft.chatTouched = true;
  draft.late =
    item.importance === "droppable" && item.expiryMinutes !== null
      ? { mode: "skip", minutes: String(item.expiryMinutes) }
      : { mode: "always", minutes: "10" };
  const timing = item.timing!;
  if (timing.type === "once") {
    draft.when = "once";
    draft.once = {
      ...draft.once,
      how: "at",
      date: dateValue(new Date(timing.at)),
      time: timeValue(new Date(timing.at)),
    };
    return draft;
  }
  draft.when = "repeat";
  if (timing.type === "every") {
    draft.repeat = {
      ...draft.repeat,
      type: "every",
      minutes: String(timing.minutes),
      start: timeValue(new Date(timing.anchor)),
      until: item.until ? timeValue(new Date(item.until)) : "23:30",
    };
    return draft;
  }
  const simple =
    timing.timeZone === localZone() && item.until === null
      ? simpleCron(timing.cron)
      : null;
  if (!simple) {
    draft.advanced = true;
    draft.cron = timing.cron;
    draft.timeZone = timing.timeZone;
  } else if (simple.kind === "monthly")
    draft.repeat = {
      ...draft.repeat,
      type: "monthly",
      time: simple.time,
      day: String(simple.day),
    };
  else
    draft.repeat = {
      ...draft.repeat,
      type: simple.days.length === 7 ? "daily" : "weekly",
      days: simple.days,
      time: simple.time,
    };
  return draft;
}

/** The draft as the scheduler's input, or why it can't be one yet. */
export function toInput(draft: Draft): ScheduleInput | { error: string } {
  const late =
    draft.late.mode === "always"
      ? { importance: "important" as const }
      : {
          importance: "droppable" as const,
          expiryMinutes: Math.round(Number(draft.late.minutes)),
        };
  const base = { action: draft.action, payload: draft.text, ...late };
  if (draft.when === "once") {
    if (draft.once.how === "in") {
      const minutes = Number(draft.once.minutes);
      if (!(minutes > 0))
        return { error: "Enter a number of minutes above 0." };
      return { ...base, when: { inMinutes: minutes } };
    }
    if (!draft.once.date || !draft.once.time)
      return { error: "Pick a date and a time." };
    return {
      ...base,
      when: { at: localAt(draft.once.date, draft.once.time).toISOString() },
    };
  }
  if (draft.advanced)
    return { ...base, when: { cron: draft.cron, timeZone: draft.timeZone } };
  const { repeat } = draft;
  const [hour, minute] = repeat.time.split(":").map(Number);
  const zone = localZone();
  switch (repeat.type) {
    case "daily":
      return {
        ...base,
        when: { cron: `${minute} ${hour} * * *`, timeZone: zone },
      };
    case "weekly":
      if (!repeat.days.length) return { error: "Pick at least one day." };
      return {
        ...base,
        when: {
          cron: `${minute} ${hour} * * ${[...repeat.days].sort().join(",")}`,
          timeZone: zone,
        },
      };
    case "monthly": {
      const day = Number(repeat.day);
      if (!Number.isInteger(day) || day < 1 || day > 31)
        return { error: "Pick a day of the month from 1 to 31." };
      return {
        ...base,
        when: { cron: `${minute} ${hour} ${day} * *`, timeZone: zone },
      };
    }
    case "every": {
      const minutes = Number(repeat.minutes);
      if (!Number.isInteger(minutes) || minutes < 1)
        return { error: "Enter whole minutes above 0." };
      const start = todayAt(repeat.start);
      const until = todayAt(repeat.until, start);
      if (minutes * 60_000 > until.getTime() - start.getTime())
        return {
          error:
            "The end comes before the second run. Pick a later end or a shorter gap.",
        };
      return {
        ...base,
        when: { everyMinutes: minutes, start: start.toISOString() },
        until: until.toISOString(),
      };
    }
  }
}

const zones = (() => {
  const local = localZone();
  const all = Intl.supportedValuesOf?.("timeZone") ?? [];
  return [
    local,
    "UTC",
    ...all.filter((zone) => zone !== local && zone !== "UTC"),
  ];
})();

function KindChoice({
  value,
  change,
  agentName,
  disabled,
}: {
  value: Draft["action"];
  change(value: Draft["action"]): void;
  agentName: string;
  disabled?: boolean;
}) {
  const options = [
    {
      value: "notify" as const,
      icon: <Bell aria-hidden="true" />,
      label: "Reminder",
      help: `You get a message. ${agentName} doesn’t run.`,
    },
    {
      value: "wake" as const,
      icon: <AlarmClock aria-hidden="true" />,
      label: "Wake-up",
      help: `${agentName} works on a prompt by itself and replies.`,
    },
  ];
  const keys = (event: KeyboardEvent) => {
    if (
      !["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(event.key)
    )
      return;
    event.preventDefault();
    const next = value === "wake" ? "notify" : "wake";
    change(next);
    (
      event.currentTarget.parentElement?.querySelector(
        `[data-kind="${next}"]`,
      ) as HTMLElement | null
    )?.focus();
  };
  return (
    <div
      role="radiogroup"
      aria-label="What happens"
      className="grid grid-cols-2 gap-2"
    >
      {options.map((option) => (
        <Button
          key={option.value}
          role="radio"
          data-kind={option.value}
          aria-checked={value === option.value}
          tabIndex={value === option.value ? 0 : -1}
          disabled={disabled}
          variant="outline"
          className={cn(
            "h-auto flex-col items-start gap-1 px-3 py-2.5 text-left whitespace-normal",
            value === option.value && "border-primary bg-accent",
          )}
          onClick={() => change(option.value)}
          onKeyDown={keys}
        >
          <span className="flex items-center gap-2 font-semibold">
            {option.icon}
            {option.label}
          </span>
          <span className="text-xs font-normal text-muted-foreground">
            {option.help}
          </span>
        </Button>
      ))}
    </div>
  );
}

export function ScheduleDialog({
  agent,
  projects,
  chats,
  editing,
  initial,
  close,
  saved,
  limitReached,
}: {
  agent: ChatAgent;
  projects: Project[];
  chats: ChatSummary[];
  /** The schedule being edited. */
  editing?: ScheduleItem;
  initial: Draft;
  close(): void;
  saved(item: ScheduleItem): void;
  /** The agent has 10 active wake-ups. */
  limitReached: boolean;
}) {
  const [draft, setDraft] = useState(initial);
  const [touched, setTouched] = useState(false);
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState<string>();
  const update = (patch: Partial<Draft>) =>
    setDraft((current) => {
      const next = { ...current, ...patch };
      if (!next.chatTouched && !editing) next.chatId = defaultChat(next, chats);
      return next;
    });
  const now = Date.now();
  const input = toInput(draft);
  const checked = useMemo(
    () => ("error" in input ? input : normalize(input, now, { chain: false })),
    // Recomputed on every change of the draft.
    [JSON.stringify(input), Math.floor(now / 30_000)],
  );
  const textError =
    "error" in checked && /^Write|bytes/.test(checked.error)
      ? checked.error
      : undefined;
  const whenError =
    "error" in checked && !textError ? checked.error : undefined;
  const runs =
    "error" in checked
      ? []
      : upcomingRuns(checked.timing, now, 3, checked.until);
  const wakeLimit =
    !editing && draft.action === "wake" && limitReached
      ? `${agent.name} already has 10 active wake-ups, the most allowed. Cancel one first.`
      : undefined;
  const projectChats = chats.filter(
    (chat) => chat.projectId === draft.projectId,
  );
  const active = projects.filter((project) => !project.archivedAt);
  async function submit() {
    setTouched(true);
    if ("error" in checked || "error" in input || wakeLimit) return;
    setSaving(true);
    setFailure(undefined);
    try {
      let chatId = draft.chatId === "new" ? null : draft.chatId;
      if (draft.chatId === "create") {
        const created = await work({
          kind: "chatCreate",
          agentId: agent.id,
          projectId: draft.projectId,
          title: draft.action === "wake" ? "Scheduled" : "Reminders",
        });
        chatId = created.id;
      }
      const item = editing
        ? await schedule({
            kind: "edit",
            agentId: agent.id,
            scheduleId: editing.id,
            chatId,
            input,
          })
        : await schedule({
            kind: "create",
            agentId: agent.id,
            projectId: draft.projectId,
            chatId,
            input,
          });
      saved(item);
    } catch (error) {
      setFailure(
        error instanceof Error ? error.message : "This could not be saved.",
      );
    } finally {
      setSaving(false);
    }
  }
  const timeInput = (
    value: string,
    label: string,
    change: (value: string) => void,
  ) => (
    <Input
      type="time"
      aria-label={label}
      className="h-8 w-[7.5rem] tabular-nums"
      value={value}
      onChange={(event) => change(event.currentTarget.value)}
    />
  );
  const repeat = draft.repeat;
  const setRepeat = (patch: Partial<Draft["repeat"]>) =>
    update({ repeat: { ...repeat, ...patch } });
  return (
    <Modal
      wide
      title={editing ? "Edit schedule" : "New schedule"}
      description={
        editing
          ? "Saving replaces the timing and text. Past runs stay in History."
          : `For ${agent.name} only. ${agent.name} can also set these from any chat.`
      }
      close={close}
    >
      <form
        noValidate
        className="flex flex-col gap-5"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        {(wakeLimit || failure) && (
          <Notice icon={<TriangleAlert />} tone="warning" alert>
            {wakeLimit ?? failure}
          </Notice>
        )}
        <div className="flex flex-col gap-2">
          <span className="text-sm font-medium">What happens</span>
          <KindChoice
            value={draft.action}
            change={(action) => update({ action })}
            agentName={agent.name}
            disabled={!!editing}
          />
          {!editing && (
            <p className="text-xs text-muted-foreground">
              Chains, where {agent.name} picks each next time, are set up by
              asking in chat.
            </p>
          )}
        </div>
        <div className="flex flex-col gap-2">
          <Label htmlFor="schedule-text">
            {draft.action === "wake"
              ? `What should ${agent.name} do?`
              : "Message"}
          </Label>
          <Textarea
            id="schedule-text"
            data-autofocus
            rows={draft.action === "wake" ? 4 : 2}
            value={draft.text}
            aria-invalid={touched && !!textError}
            aria-describedby={
              touched && textError ? "schedule-text-error" : undefined
            }
            placeholder={
              draft.action === "wake"
                ? "Check the nightly e2e run and add a task if it failed"
                : "Call the accountant"
            }
            onChange={(event) => update({ text: event.currentTarget.value })}
          />
          {touched && textError && (
            <p id="schedule-text-error" className="text-xs text-destructive">
              {textError}
            </p>
          )}
        </div>
        <fieldset className="flex flex-col gap-3">
          <legend className="mb-2 text-sm font-medium">When</legend>
          <div role="group" aria-label="Repeat" className="flex gap-1">
            {(
              [
                ["once", "Once"],
                ["repeat", "Repeats"],
              ] as const
            ).map(([value, label]) => (
              <Button
                key={value}
                size="sm"
                variant={draft.when === value ? "secondary" : "ghost"}
                aria-pressed={draft.when === value}
                onClick={() => update({ when: value })}
              >
                {label}
              </Button>
            ))}
          </div>
          {draft.when === "once" ? (
            <div
              role="radiogroup"
              aria-label="Once"
              className="flex flex-col gap-2"
            >
              <label className="flex flex-wrap items-center gap-2 text-sm">
                <Switch
                  aria-label="In a number of minutes"
                  checked={draft.once.how === "in"}
                  onCheckedChange={(on) =>
                    update({ once: { ...draft.once, how: on ? "in" : "at" } })
                  }
                />
                In
                <Input
                  type="number"
                  min={1}
                  aria-label="Minutes from now"
                  className="h-8 w-20 tabular-nums"
                  disabled={draft.once.how !== "in"}
                  value={draft.once.minutes}
                  onChange={(event) =>
                    update({
                      once: {
                        ...draft.once,
                        minutes: event.currentTarget.value,
                      },
                    })
                  }
                />
                minutes
              </label>
              <label className="flex flex-wrap items-center gap-2 text-sm">
                <Switch
                  aria-label="On a date at a time"
                  checked={draft.once.how === "at"}
                  onCheckedChange={(on) =>
                    update({ once: { ...draft.once, how: on ? "at" : "in" } })
                  }
                />
                On
                <Input
                  type="date"
                  aria-label="Date"
                  className="h-8 w-[10rem] tabular-nums"
                  disabled={draft.once.how !== "at"}
                  value={draft.once.date}
                  onChange={(event) =>
                    update({
                      once: { ...draft.once, date: event.currentTarget.value },
                    })
                  }
                />
                at
                <Input
                  type="time"
                  aria-label="Time"
                  className="h-8 w-[7.5rem] tabular-nums"
                  disabled={draft.once.how !== "at"}
                  value={draft.once.time}
                  onChange={(event) =>
                    update({
                      once: { ...draft.once, time: event.currentTarget.value },
                    })
                  }
                />
              </label>
            </div>
          ) : (
            <>
              {!draft.advanced && (
                <div className="flex flex-col gap-2">
                  <div className="flex flex-wrap items-center gap-2 text-sm">
                    <Choice
                      label="Repeat"
                      value={repeat.type}
                      change={(type) => setRepeat({ type })}
                      options={[
                        { value: "daily", label: "Every day" },
                        { value: "weekly", label: "On days of the week" },
                        { value: "monthly", label: "Every month" },
                        {
                          value: "every",
                          label: "Every few minutes, for today",
                        },
                      ]}
                    />
                    {repeat.type === "every" ? (
                      <>
                        every
                        <Input
                          type="number"
                          min={draft.action === "wake" ? 5 : 1}
                          aria-label="Minutes between runs"
                          className="h-8 w-20 tabular-nums"
                          value={repeat.minutes}
                          onChange={(event) =>
                            setRepeat({ minutes: event.currentTarget.value })
                          }
                        />
                        min from{" "}
                        {timeInput(repeat.start, "Start time", (start) =>
                          setRepeat({ start }),
                        )}
                        until{" "}
                        {timeInput(repeat.until, "End time", (until) =>
                          setRepeat({ until }),
                        )}
                      </>
                    ) : repeat.type === "monthly" ? (
                      <>
                        on day
                        <Input
                          type="number"
                          min={1}
                          max={31}
                          aria-label="Day of month"
                          className="h-8 w-20 tabular-nums"
                          value={repeat.day}
                          onChange={(event) =>
                            setRepeat({ day: event.currentTarget.value })
                          }
                        />
                        at{" "}
                        {timeInput(repeat.time, "Time", (time) =>
                          setRepeat({ time }),
                        )}
                      </>
                    ) : (
                      <>
                        at{" "}
                        {timeInput(repeat.time, "Time", (time) =>
                          setRepeat({ time }),
                        )}
                      </>
                    )}
                  </div>
                  {repeat.type === "weekly" && (
                    <div
                      role="group"
                      aria-label="Days"
                      className="flex flex-wrap gap-1"
                    >
                      {[1, 2, 3, 4, 5, 6, 0].map((day) => (
                        <Button
                          key={day}
                          size="sm"
                          variant={
                            repeat.days.includes(day) ? "secondary" : "outline"
                          }
                          aria-pressed={repeat.days.includes(day)}
                          onClick={() =>
                            setRepeat({
                              days: repeat.days.includes(day)
                                ? repeat.days.length > 1
                                  ? repeat.days.filter((item) => item !== day)
                                  : repeat.days
                                : [...repeat.days, day],
                            })
                          }
                        >
                          {weekdayShort[day]}
                        </Button>
                      ))}
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => setRepeat({ days: [1, 2, 3, 4, 5] })}
                      >
                        Weekdays
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() =>
                          setRepeat({ days: [0, 1, 2, 3, 4, 5, 6] })
                        }
                      >
                        Every day
                      </Button>
                    </div>
                  )}
                  <p className="text-xs text-muted-foreground">
                    {repeat.type === "every"
                      ? `Short repeats end within 24 hours.${draft.action === "wake" ? " Wake-ups need 5 minutes or more between runs." : ""}`
                      : `Repeats until you cancel it.${draft.action === "wake" ? " Wake-ups that never end run at most once an hour." : ""}`}
                  </p>
                </div>
              )}
              <Collapsible defaultOpen={draft.advanced}>
                <CollapsibleTrigger asChild>
                  <Button variant="ghost" size="sm" className="w-fit">
                    Advanced: cron pattern and time zone
                    <ChevronDown aria-hidden="true" />
                  </Button>
                </CollapsibleTrigger>
                <CollapsibleContent className="mt-2 flex flex-col gap-2">
                  <label className="flex items-center gap-2 text-sm">
                    <Switch
                      checked={draft.advanced}
                      onCheckedChange={(advanced) => update({ advanced })}
                    />
                    Use a cron pattern instead
                  </label>
                  <div className="flex flex-wrap items-center gap-2">
                    <Input
                      aria-label="Cron pattern, five fields"
                      className="h-8 w-44 font-mono"
                      disabled={!draft.advanced}
                      value={draft.cron}
                      onChange={(event) =>
                        update({ cron: event.currentTarget.value })
                      }
                    />
                    <Choice
                      label="Time zone"
                      value={draft.timeZone}
                      disabled={!draft.advanced}
                      change={(timeZone) => update({ timeZone })}
                      options={zones.map((zone) => ({
                        value: zone,
                        label:
                          zone === localZone() ? `${zone} (this Mac)` : zone,
                      }))}
                    />
                  </div>
                  <p className="text-xs text-muted-foreground">
                    Minute, hour, day of month, month, day of week. Numbers,
                    lists, ranges and steps only.
                  </p>
                </CollapsibleContent>
              </Collapsible>
            </>
          )}
          {(touched || draft.when === "repeat" || draft.once.how === "at") &&
            whenError && (
              <p role="alert" className="text-xs text-destructive">
                {whenError}
              </p>
            )}
        </fieldset>
        <div className="flex flex-col gap-2">
          <span className="text-sm font-medium">Project and chat</span>
          <div className="flex flex-wrap gap-2">
            <Choice
              label="Project"
              value={draft.projectId}
              disabled={!!editing}
              change={(projectId) => update({ projectId, chatTouched: false })}
              options={(editing ? projects : active).map((project) => ({
                value: project.id,
                label: project.name,
              }))}
            />
            <Choice
              label="Chat"
              value={draft.chatId}
              change={(chatId) => update({ chatId, chatTouched: true })}
              options={[
                ...(draft.action === "wake"
                  ? [{ value: "new", label: "A new chat each run" }]
                  : []),
                ...projectChats.map((chat) => ({
                  value: chat.id,
                  label: chat.title || "Untitled chat",
                })),
                ...(!projectChats.some((chat) => chat.id === draft.chatId) &&
                draft.chatId !== "new" &&
                draft.chatId !== "create"
                  ? [
                      {
                        value: draft.chatId,
                        label: editing?.chatTitle || "Its chat",
                      },
                    ]
                  : []),
                ...(!projectChats.length && draft.action === "notify"
                  ? [{ value: "create", label: "New chat “Reminders”" }]
                  : []),
              ]}
            />
          </div>
          <p className="text-xs text-muted-foreground">
            {editing ? "The project is fixed once created. " : ""}
            {draft.action === "wake"
              ? "The wake-up runs in this chat and sees its project’s context."
              : "The reminder card shows in this chat."}
          </p>
        </div>
        <fieldset className="flex flex-col gap-2">
          <legend className="mb-2 text-sm font-medium">
            {draft.action === "wake"
              ? `If ${agent.name} is busy, AgentOS is closed or the Mac is asleep`
              : "If AgentOS is closed or the Mac is asleep"}
          </legend>
          <label className="flex items-center gap-2 text-sm">
            <Switch
              aria-label={
                draft.action === "wake"
                  ? "Run late, never skip"
                  : "Deliver late, never skip"
              }
              checked={draft.late.mode === "always"}
              onCheckedChange={(on) =>
                update({
                  late: { ...draft.late, mode: on ? "always" : "skip" },
                })
              }
            />
            {draft.action === "wake" ? "Run late" : "Deliver late"}, never skip
          </label>
          <label className="flex flex-wrap items-center gap-2 text-sm">
            <Switch
              aria-label="Skip when late"
              checked={draft.late.mode === "skip"}
              onCheckedChange={(on) =>
                update({
                  late: { ...draft.late, mode: on ? "skip" : "always" },
                })
              }
            />
            Skip if more than
            <Input
              type="number"
              min={1}
              aria-label="Minutes late before skipping"
              className="h-8 w-20 tabular-nums"
              disabled={draft.late.mode !== "skip"}
              value={draft.late.minutes}
              onChange={(event) =>
                update({
                  late: { ...draft.late, minutes: event.currentTarget.value },
                })
              }
            />
            minutes late
          </label>
        </fieldset>
        <div
          aria-live="polite"
          className="rounded-lg border bg-background/40 px-3 py-2 text-sm"
        >
          {runs.length && !("error" in checked) ? (
            <>
              <b>
                {draft.when === "once"
                  ? `Runs ${whenText(runs[0]!, now)}`
                  : ruleWords(checked.timing, checked.until, now)}
              </b>
              <ul className="mt-1 text-xs text-muted-foreground tabular-nums">
                {draft.when === "once" ? (
                  <li>{relText(runs[0]!, now)}</li>
                ) : (
                  runs.map((at) => <li key={at}>{whenText(at, now)}</li>)
                )}
              </ul>
            </>
          ) : (
            <span className="text-muted-foreground">Not scheduled yet</span>
          )}
        </div>
        <div className="flex flex-wrap items-center justify-end gap-2 border-t pt-4">
          {draft.action === "wake" && !editing && (
            <span className="mr-auto text-xs text-muted-foreground">
              Counts toward the 10 active wake-ups
            </span>
          )}
          <Button variant="outline" onClick={close}>
            Cancel
          </Button>
          <Button type="submit" disabled={saving}>
            {editing ? "Save changes" : "Create schedule"}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
