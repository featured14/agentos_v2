import { motion } from "motion/react";
import {
  AlarmClock,
  Ban,
  Bell,
  Check,
  CircleSlash,
  Clock,
  Link,
  TriangleAlert,
} from "lucide-react";
import { runNotes, type ScheduleMark } from "../../shared/schedule";
import { upcomingRuns } from "../../shared/schedule-time";
import { Button } from "../ui/controls";
import { Notice } from "../ui/feedback";
import { cn } from "../lib/utils";
import { hm, ruleWords, whenText } from "./format";
import { ToneBadge } from "./parts";

type Mark<K extends ScheduleMark["kind"]> = Extract<ScheduleMark, { kind: K }>;

const lateMinutes = (at: number, plannedAt: number) =>
  Math.max(1, Math.round((at - plannedAt) / 60_000));

/** A wake-up's divider above its reply, numbered for chain checks. */
export function WakeDivider({ mark }: { mark: Mark<"wake"> }) {
  const late = mark.late ? lateMinutes(mark.at, mark.plannedAt) : 0;
  const label = mark.chain
    ? `Wake-up chain · check ${mark.chain.hop} of ${mark.chain.maxHops}`
    : "Scheduled wake-up";
  return (
    <motion.div
      role="separator"
      aria-label={`${label}, ${mark.title}, ${hm(mark.plannedAt)}${late ? `, started ${late} min late` : ""}`}
      className="flex items-center gap-3 text-xs text-muted-foreground before:h-px before:flex-1 before:bg-border after:h-px after:flex-1 after:bg-border"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
    >
      <span className="flex max-w-[85%] flex-wrap items-center justify-center gap-1.5 text-center">
        {mark.chain ? (
          <Link aria-hidden="true" className="size-3.5" />
        ) : (
          <AlarmClock aria-hidden="true" className="size-3.5" />
        )}
        <span className="font-medium text-foreground">{label}</span>
        <span>
          · {mark.title} ·{" "}
          <time
            className="tabular-nums"
            dateTime={new Date(mark.plannedAt).toISOString()}
          >
            {hm(mark.plannedAt)}
          </time>
        </span>
        {late > 0 && <ToneBadge tone="warn">Late {late} min</ToneBadge>}
        {mark.newChat && <span>· new chat for this run</span>}
        {mark.fallback && (
          <span>· its chat was gone, so this is a new one</span>
        )}
      </span>
    </motion.div>
  );
}

/** A reminder: a card in the chat, not an agent turn. */
export function ReminderCard({
  mark,
  agentName,
  openSchedule,
}: {
  mark: Mark<"reminder">;
  agentName: string;
  openSchedule?(scheduleId: string): void;
}) {
  return (
    <motion.article
      aria-label={`Reminder at ${hm(mark.at)}: ${mark.text ?? mark.title}`}
      className={cn(
        "flex gap-3 rounded-xl border bg-card px-3.5 py-3",
        !mark.seen && "border-primary/60",
      )}
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
    >
      <Bell
        aria-hidden="true"
        className="mt-0.5 size-4 shrink-0 text-primary"
      />
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <b className="text-sm font-semibold">Reminder</b>
          <time
            className="text-muted-foreground tabular-nums"
            dateTime={new Date(mark.at).toISOString()}
          >
            {hm(mark.at)}
          </time>
          {mark.late && (
            <ToneBadge tone="warn">
              <Clock aria-hidden="true" />
              Late · due {hm(mark.plannedAt)}
            </ToneBadge>
          )}
          {mark.seen ? (
            <ToneBadge>
              <Check aria-hidden="true" />
              Seen
            </ToneBadge>
          ) : (
            <ToneBadge tone="accent">New</ToneBadge>
          )}
        </div>
        <p className="font-read text-sm whitespace-pre-wrap [overflow-wrap:anywhere]">
          {mark.text ?? "Its text can’t be read."}
        </p>
        <div className="flex flex-wrap items-center gap-2">
          {openSchedule && (
            <Button
              variant="ghost"
              size="xs"
              onClick={() => openSchedule(mark.scheduleId)}
            >
              Open schedule
            </Button>
          )}
          <span className="text-[11px] text-muted-foreground">
            Shown to you only. {agentName} sees a one-line note of it on the
            next turn.
          </span>
        </div>
      </div>
    </motion.article>
  );
}

/** A skipped run, a failed wake-up or a stopped chain: fixed reasons only. */
export function ScheduleNotice({
  mark,
  openSchedule,
}: {
  mark: Mark<"notice">;
  openSchedule?(scheduleId: string): void;
}) {
  const reason = mark.reason ? runNotes[mark.reason] : "";
  // Stopped by the user: not a failure, a plain line.
  if (mark.notice === "failed" && mark.reason === "stopped")
    return (
      <div
        role="note"
        className="flex items-center gap-3 text-xs text-muted-foreground before:h-px before:flex-1 before:bg-border after:h-px after:flex-1 after:bg-border"
      >
        <span className="flex items-center gap-1.5 text-center">
          <CircleSlash aria-hidden="true" className="size-3.5" />
          {hm(mark.at)} wake-up stopped by you: {mark.title}
        </span>
      </div>
    );
  if (mark.notice === "skipped")
    return (
      <div
        role="note"
        className="flex items-center gap-3 text-xs text-muted-foreground before:h-px before:flex-1 before:bg-border after:h-px after:flex-1 after:bg-border"
      >
        <span className="flex items-center gap-1.5 text-center">
          <CircleSlash aria-hidden="true" className="size-3.5" />
          {hm(mark.at)} {mark.action === "wake" ? "wake-up" : "reminder"}{" "}
          skipped: {mark.title}
          {reason && ` · ${reason.replace(/^Skipped: /, "")}`}
        </span>
      </div>
    );
  const open = openSchedule && (
    <Button
      variant="link"
      className="h-auto p-0"
      onClick={() => openSchedule(mark.scheduleId)}
    >
      Open schedule
    </Button>
  );
  if (mark.notice === "chain-stopped")
    return (
      <div role="note">
        <Notice icon={<Ban />} tone="warning">
          <p className="font-semibold">Wake-up chain stopped</p>
          <p>
            {mark.title}: {reason || "It ended."} No more checks will run. Ask
            again if you want to keep watching.
          </p>
          {open}
        </Notice>
      </div>
    );
  return (
    <div role="note">
      <Notice icon={<TriangleAlert />} tone="fail">
        <p className="font-semibold">Wake-up failed</p>
        <p>
          {mark.title}: {reason || "The run did not finish."}
        </p>
        {open}
      </Notice>
    </div>
  );
}

/** After the reply that set a schedule: what was set, with a View link. */
export function SetChip({
  mark,
  openSchedule,
}: {
  mark: Mark<"set">;
  openSchedule?(scheduleId: string): void;
}) {
  const kind = mark.chain
    ? "Wake-up chain set"
    : mark.action === "wake"
      ? "Wake-up set"
      : "Reminder set";
  const next =
    mark.timing &&
    (mark.timing.type === "once"
      ? mark.timing.at
      : (mark.nextAt ??
        upcomingRuns(mark.timing, Date.now(), 1, mark.until)[0] ??
        null));
  const when =
    mark.timing && mark.timing.type !== "once"
      ? ruleWords(mark.timing, mark.until)
      : next
        ? whenText(next)
        : "";
  return (
    <div className="mt-2 flex w-fit max-w-full flex-wrap items-center gap-2 rounded-lg border bg-background/40 px-2.5 py-1.5 text-xs">
      {mark.chain ? (
        <Link aria-hidden="true" className="size-3.5 text-primary" />
      ) : mark.action === "wake" ? (
        <AlarmClock aria-hidden="true" className="size-3.5 text-primary" />
      ) : (
        <Bell aria-hidden="true" className="size-3.5 text-primary" />
      )}
      <span>
        {kind}
        {when && ` · ${when}`}
        {mark.state === "cancelled" && " · cancelled"}
      </span>
      {openSchedule && (
        <Button
          variant="link"
          className="h-auto p-0 text-xs"
          onClick={() => openSchedule(mark.scheduleId)}
        >
          View
        </Button>
      )}
    </div>
  );
}

/** The marks shown after a turn (or before the first one), in time order. */
export function MarksAfter({
  marks,
  agentName,
  openSchedule,
}: {
  marks: ScheduleMark[];
  agentName: string;
  openSchedule?(scheduleId: string): void;
}) {
  return marks.map((mark) =>
    mark.kind === "reminder" ? (
      <ReminderCard
        key={mark.id}
        mark={mark}
        agentName={agentName}
        openSchedule={openSchedule}
      />
    ) : mark.kind === "notice" ? (
      <ScheduleNotice key={mark.id} mark={mark} openSchedule={openSchedule} />
    ) : null,
  );
}
