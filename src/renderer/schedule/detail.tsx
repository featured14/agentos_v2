import { useState } from "react";
import {
  ChevronLeft,
  Folder,
  Link,
  LoaderCircle,
  MessageSquare,
  Pause,
  Pencil,
  Play,
  Repeat,
  Square,
  X,
} from "lucide-react";
import {
  runNotes,
  type ScheduleItem,
  type ScheduleLimitsState,
  type ScheduleRun,
} from "../../shared/schedule";
import { upcomingRuns } from "../../shared/schedule-time";
import type { ChatAgent } from "../../shared/shell";
import { Button } from "../ui/controls";
import { Modal } from "../ui/modal";
import { cn } from "../lib/utils";
import {
  dayLabel,
  hm,
  kindLabel,
  lateWords,
  localZone,
  offsetText,
  relText,
  ruleWords,
  whenText,
  zoneName,
} from "./format";
import { KindIcon, OutcomeBadge, ToneBadge } from "./parts";
import { nextOf } from "./upcoming";

export function Confirm({
  title,
  body,
  ok,
  danger,
  close,
  confirm,
}: {
  title: string;
  body: string;
  ok: string;
  danger?: boolean;
  close(): void;
  confirm(): void;
}) {
  return (
    <Modal title={title} close={close}>
      <p className="text-sm text-muted-foreground">{body}</p>
      <div className="mt-5 flex justify-end gap-2">
        <Button variant="outline" onClick={close} data-autofocus>
          Keep it
        </Button>
        <Button
          variant={danger ? "destructive" : "default"}
          onClick={() => {
            close();
            confirm();
          }}
        >
          {ok}
        </Button>
      </div>
    </Modal>
  );
}

/** A past run, in a schedule's detail or in History. */
export function RunRow({
  run,
  compact,
  agentName,
  openSchedule,
  openChat,
}: {
  run: ScheduleRun;
  compact?: boolean;
  agentName: string;
  openSchedule?(scheduleId: string): void;
  openChat?(chatId: string): void;
}) {
  const at = run.startedAt ?? run.plannedAt;
  const lateMinutes =
    run.late && run.startedAt
      ? Math.max(1, Math.round((run.startedAt - run.plannedAt) / 60_000))
      : 0;
  const notes = [
    ...(compact ? [dayLabel(at)] : []),
    ...(!compact
      ? [
          run.chain
            ? "Wake-up chain"
            : run.action === "wake"
              ? "Wake-up"
              : "Reminder",
          run.projectName,
        ]
      : []),
    ...(run.chain ? [`check ${run.chain.hop}`] : []),
    ...(run.kind === "now" ? ["Run now"] : []),
    ...(run.reason
      ? [runNotes[run.reason].replace("the agent", agentName)]
      : []),
    ...(run.fallback ? ["Its chat was gone; ran in a new chat"] : []),
  ];
  const canOpen =
    run.chatId &&
    ["finished", "delivered", "quiet", "failed", "running"].includes(
      run.outcome,
    );
  return (
    <div className="grid grid-cols-[3.25rem_1.25rem_minmax(0,1fr)_auto] items-start gap-3 px-4 py-3">
      <b className="font-semibold tabular-nums">{hm(at)}</b>
      <KindIcon item={run} className="mt-0.5 text-muted-foreground" />
      <span className="flex min-w-0 flex-col gap-0.5">
        {compact || !openSchedule || run.damaged ? (
          <span className="font-medium [overflow-wrap:anywhere]">
            {compact ? (
              <OutcomeBadge outcome={run.outcome} reason={run.reason} />
            ) : (
              run.title
            )}
          </span>
        ) : (
          <Button
            variant="link"
            className="h-auto justify-start p-0 text-left font-medium whitespace-normal text-foreground"
            onClick={() => openSchedule(run.scheduleId)}
          >
            {run.title}
          </Button>
        )}
        <span className="flex flex-wrap gap-x-2 text-xs text-muted-foreground">
          {notes.map((note, index) => (
            <span key={index}>{note}</span>
          ))}
        </span>
      </span>
      <span className="flex flex-wrap items-center justify-end gap-1.5">
        {lateMinutes > 0 && (
          <ToneBadge tone="warn">Late {lateMinutes} min</ToneBadge>
        )}
        {!compact && <OutcomeBadge outcome={run.outcome} reason={run.reason} />}
        {canOpen && openChat && (
          <Button
            variant="ghost"
            size="xs"
            onClick={() => openChat(run.chatId!)}
          >
            <MessageSquare aria-hidden="true" />
            {run.action === "wake" && run.outcome === "finished"
              ? "Open reply"
              : "Open chat"}
          </Button>
        )}
      </span>
    </div>
  );
}

export function ScheduleDetail({
  agent,
  item,
  runs,
  limits,
  back,
  act,
  edit,
  openChat,
  seeHistory,
}: {
  agent: ChatAgent;
  item: ScheduleItem;
  runs: ScheduleRun[];
  limits?: ScheduleLimitsState;
  back(): void;
  act(kind: "pause" | "resume" | "cancel" | "runNow" | "stop"): void;
  edit(): void;
  openChat(chatId: string): void;
  seeHistory(): void;
}) {
  const [confirm, setConfirm] = useState<"runNow" | "cancel">();
  const now = Date.now();
  const timing = item.timing;
  const chain = item.chain;
  const cancelled = item.state === "cancelled";
  const finished = item.state === "completed" && !item.waiting && !item.running;
  const next = nextOf(item);
  const later =
    timing && next !== null && !chain && timing.type !== "once"
      ? upcomingRuns(timing, next, 2, item.until)
      : [];
  const wakeLimit =
    item.action === "wake" &&
    limits &&
    (chain || (timing?.type !== "once" && item.until !== null)
      ? limits.budgetFreesAt
      : limits.wakeFreesAt);
  const runNowOff = item.paused
    ? item.paused.reason === "project"
      ? "Restore the project first to run it."
      : "Resume first to run it."
    : wakeLimit
      ? `Run now is off: this hour’s wake-up starts are used. It frees up at ${hm(wakeLimit)}.`
      : item.running
        ? "It is running now."
        : undefined;
  const where =
    item.chatId === null
      ? `Starts a new chat in ${item.projectName} each time (“${item.title} · date”)`
      : `${item.action === "wake" ? "Runs in" : "Shows in"} ${item.chatTitle || "a chat"}, in ${item.projectName}`;
  return (
    <div className="flex flex-col gap-4">
      <Button variant="ghost" size="sm" className="w-fit" onClick={back}>
        <ChevronLeft aria-hidden="true" />
        Schedule
      </Button>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-1.5">
          <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <KindIcon item={item} className="size-3.5" />
            {kindLabel(item)}
          </p>
          <h3 className="text-lg [overflow-wrap:anywhere]">{item.title}</h3>
          <div className="flex flex-wrap gap-1.5">
            {chain ? (
              <ToneBadge tone="accent">
                <Link aria-hidden="true" />
                Check {chain.hop} of {chain.maxHops}
              </ToneBadge>
            ) : timing && timing.type !== "once" ? (
              <ToneBadge>
                <Repeat aria-hidden="true" />
                Repeats
              </ToneBadge>
            ) : null}
            {item.paused && (
              <ToneBadge tone="warn">
                <Pause aria-hidden="true" />
                {item.paused.reason === "project"
                  ? "Paused · project archived"
                  : `Paused since ${dayLabel(item.paused.at)}`}
              </ToneBadge>
            )}
            {item.running && (
              <ToneBadge tone="accent">
                <LoaderCircle
                  aria-hidden="true"
                  className="motion-safe:animate-spin"
                />
                Running now
              </ToneBadge>
            )}
            <ToneBadge>
              <Folder aria-hidden="true" />
              {item.projectName}
            </ToneBadge>
            {cancelled && <ToneBadge>Cancelled</ToneBadge>}
            {finished && <ToneBadge>Finished</ToneBadge>}
          </div>
        </div>
        {!cancelled && (
          <div className="flex flex-wrap gap-2">
            {item.running && item.action === "wake" && (
              <Button
                variant="destructive"
                size="sm"
                onClick={() => act("stop")}
              >
                <Square aria-hidden="true" />
                Stop this run
              </Button>
            )}
            {!chain && !item.damaged && !finished && (
              <>
                <Button
                  variant="outline"
                  size="sm"
                  aria-disabled={runNowOff ? true : undefined}
                  aria-describedby={runNowOff ? "run-now-why" : undefined}
                  className={cn(runNowOff && "opacity-60")}
                  onClick={() => {
                    if (!runNowOff) setConfirm("runNow");
                  }}
                >
                  <Play aria-hidden="true" />
                  Run now
                </Button>
                {item.paused?.reason === "user" ? (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => act("resume")}
                  >
                    <Play aria-hidden="true" />
                    Resume
                  </Button>
                ) : !item.paused ? (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => act("pause")}
                  >
                    <Pause aria-hidden="true" />
                    Pause
                  </Button>
                ) : null}
                <Button variant="outline" size="sm" onClick={edit}>
                  <Pencil aria-hidden="true" />
                  Edit
                </Button>
              </>
            )}
            {!finished && (
              <Button
                variant="outline"
                size="sm"
                className="text-destructive"
                onClick={() => setConfirm("cancel")}
              >
                <X aria-hidden="true" />
                {chain ? "Cancel chain" : "Cancel schedule"}
              </Button>
            )}
          </div>
        )}
      </div>
      {!cancelled && runNowOff && !chain && !finished && (
        <p id="run-now-why" className="text-xs text-muted-foreground">
          {runNowOff}
        </p>
      )}
      {chain && !cancelled && (
        <p className="text-xs text-muted-foreground">
          A chain can’t be paused, edited or run early. {agent.name} schedules
          each check; cancel it to stop all of them.
        </p>
      )}
      <div className="flex flex-wrap items-baseline gap-x-6 gap-y-1 rounded-xl border bg-card px-4 py-3 text-sm">
        {cancelled || finished ? (
          <span>Won’t run again. Past runs stay below.</span>
        ) : item.paused ? (
          <>
            <span>
              <span className="text-muted-foreground">Next run</span>{" "}
              <b>None while paused</b>
            </span>
            <span className="text-muted-foreground">
              On resume, a missed run happens once, late, unless it is past its
              skip time.
            </span>
          </>
        ) : next !== null ? (
          <>
            <span>
              <span className="text-muted-foreground">
                {item.waiting?.limit ? "Due" : "Next run"}
              </span>{" "}
              <b className="tabular-nums">{whenText(next, now)}</b>{" "}
              <span className="text-muted-foreground">
                {item.waiting?.limit && item.waiting.retryAt
                  ? `· waiting for the hourly limit, starts after ${hm(item.waiting.retryAt)}`
                  : `· ${relText(next, now)}`}
              </span>
            </span>
            {later.length > 0 && (
              <span className="text-muted-foreground tabular-nums">
                Then {later.map((at) => whenText(at, now)).join(" and ")}
              </span>
            )}
          </>
        ) : (
          <span>No more runs.</span>
        )}
      </div>
      <dl className="grid grid-cols-[8rem_minmax(0,1fr)] gap-x-4 gap-y-3 text-sm max-[700px]:grid-cols-1">
        <dt className="text-muted-foreground">What it does</dt>
        <dd>
          {item.action === "wake"
            ? `${agent.name} starts a turn by itself and works on the prompt below. The reply lands in the chat, like a normal message.`
            : `You get this message as a card in the chat. ${agent.name} does not run and no model is called.`}
        </dd>
        <dt className="text-muted-foreground">
          {item.action === "wake" ? "Prompt" : "Message"}
        </dt>
        <dd>
          <div className="rounded-lg border bg-background/40 px-3 py-2 font-read whitespace-pre-wrap [overflow-wrap:anywhere]">
            {item.payload ?? "Its saved details can’t be read."}
          </div>
        </dd>
        {timing && (
          <>
            <dt className="text-muted-foreground">When</dt>
            <dd>
              {chain
                ? `${agent.name} picks each next time, at least 5 minutes apart`
                : ruleWords(timing, item.until, now)}
              {timing.type === "cron" && (
                <p className="mt-0.5 font-mono text-xs text-muted-foreground">
                  {timing.cron} · {timing.timeZone}
                  {timing.timeZone !== localZone() &&
                    ` (${zoneName(timing.timeZone)}, ${offsetText(timing.timeZone)}; times here are ${offsetText(localZone())})`}
                </p>
              )}
            </dd>
          </>
        )}
        {chain && (
          <>
            <dt className="text-muted-foreground">Chain limits</dt>
            <dd>
              Check {chain.hop} of up to {chain.maxHops} · ends by{" "}
              <b>{whenText(chain.deadline, now)}</b> at the latest
              <div aria-hidden="true" className="mt-2 flex gap-0.5">
                {Array.from({ length: chain.maxHops }, (_, index) => (
                  <i
                    key={index}
                    className={cn(
                      "block h-1.5 flex-1 rounded-sm bg-border",
                      index < chain.hop - 1 && "bg-primary/50",
                      index === chain.hop - 1 && "bg-primary",
                    )}
                  />
                ))}
              </div>
              <p className="mt-1 text-xs text-muted-foreground">
                Stops when {agent.name} doesn’t schedule another check, at the
                deadline or after {chain.maxHops} checks.
              </p>
            </dd>
          </>
        )}
        <dt className="text-muted-foreground">Where</dt>
        <dd>
          {item.chatId ? (
            <>
              {item.action === "wake" ? "Runs in " : "Shows in "}
              <Button
                variant="link"
                className="h-auto p-0"
                onClick={() => openChat(item.chatId!)}
              >
                {item.chatTitle || "its chat"}
              </Button>
              , in {item.projectName}
            </>
          ) : (
            where
          )}
        </dd>
        <dt className="text-muted-foreground">If late</dt>
        <dd>{lateWords(item, agent.name)}</dd>
        <dt className="text-muted-foreground">Set up</dt>
        <dd>
          {item.createdBy === "user" ? (
            `By you in Schedule · ${whenText(item.createdAt, now)}`
          ) : (
            <>
              By {agent.name} when you asked
              {item.originChatId ? (
                <>
                  {" in "}
                  <Button
                    variant="link"
                    className="h-auto p-0"
                    onClick={() => openChat(item.originChatId!)}
                  >
                    that chat
                  </Button>
                </>
              ) : null}{" "}
              · {whenText(item.createdAt, now)}
            </>
          )}
        </dd>
      </dl>
      <h3 className="mt-2 text-sm font-semibold">Past runs</h3>
      {runs.length ? (
        <>
          <ul className="flex flex-col divide-y rounded-xl border bg-card">
            {runs.map((run) => (
              <li key={run.id}>
                <RunRow
                  run={run}
                  compact
                  agentName={agent.name}
                  openChat={openChat}
                />
              </li>
            ))}
          </ul>
          <Button
            variant="ghost"
            size="sm"
            className="w-fit self-end"
            onClick={seeHistory}
          >
            See all in History
          </Button>
        </>
      ) : (
        <p className="text-sm text-muted-foreground">
          No runs yet.
          {next !== null &&
            !item.paused &&
            ` The first one is ${whenText(next, now)}.`}
        </p>
      )}
      {confirm === "runNow" && (
        <Confirm
          title="Run it now?"
          body={
            item.action === "wake"
              ? `${agent.name} starts a turn now with this prompt. It uses one of this hour’s wake-up starts and doesn’t move the next planned run.`
              : "The reminder shows in its chat now. The next planned run stays as it is."
          }
          ok="Run now"
          close={() => setConfirm(undefined)}
          confirm={() => act("runNow")}
        />
      )}
      {confirm === "cancel" && (
        <Confirm
          title={chain ? "Cancel this chain?" : "Cancel this schedule?"}
          body={
            chain
              ? "No more checks will run. A check that is running now can finish. Past runs stay in History."
              : "It won’t run again. A run that is running now can finish. Past runs stay in History."
          }
          ok={chain ? "Cancel chain" : "Cancel schedule"}
          danger
          close={() => setConfirm(undefined)}
          confirm={() => act("cancel")}
        />
      )}
    </div>
  );
}
