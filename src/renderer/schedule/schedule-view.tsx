import { useCallback, useEffect, useState } from "react";
import { Lock, Plus, TriangleAlert } from "lucide-react";
import type {
  ScheduleItem,
  ScheduleLimitsState,
  ScheduleRun,
} from "../../shared/schedule";
import { scheduleLimits } from "../../shared/schedule";
import type { ChatAgent } from "../../shared/shell";
import type { ChatSummary, Project } from "../../shared/tasks";
import { Skeleton } from "../components/ui/skeleton";
import { Button } from "../ui/controls";
import { Notice } from "../ui/feedback";
import { cn } from "../lib/utils";
import {
  schedule,
  SchedulerUnavailable,
  useScheduleChanged,
  useSchedulerState,
} from "./api";
import { Confirm, ScheduleDetail } from "./detail";
import { localZone, offsetText, whenText, zoneName } from "./format";
import {
  defaultHistory,
  ScheduleHistory,
  type HistoryFilters,
} from "./history";
import { blankDraft, draftFrom, ScheduleDialog } from "./schedule-dialog";
import { Upcoming } from "./upcoming";

/** Where the Schedule tab is: a list, or one schedule. */
export type ScheduleRoute =
  | { view: "upcoming" | "history" }
  | { view: "detail"; scheduleId: string; from: "upcoming" | "history" };

/**
 * An agent's private schedule: what it will remind the user of or work on
 * by itself, and when. Sealed like the task board: the tab shows only this
 * agent's schedules and never names an owner.
 */
export function ScheduleView({
  agent,
  projects,
  chats,
  route,
  setRoute,
  openChat,
}: {
  agent: ChatAgent;
  projects: Project[] | undefined;
  chats: ChatSummary[] | undefined;
  route: ScheduleRoute;
  setRoute(route: ScheduleRoute): void;
  openChat(chatId: string): void;
}) {
  const [items, setItems] = useState<ScheduleItem[]>();
  const [limits, setLimits] = useState<ScheduleLimitsState>();
  const [detail, setDetail] = useState<{
    item: ScheduleItem;
    runs: ScheduleRun[];
  } | null>();
  const [failed, setFailed] = useState<string>();
  const [notice, setNotice] = useState<string>();
  const [version, setVersion] = useState(0);
  const [dialog, setDialog] = useState<{ editing?: ScheduleItem }>();
  const [history, setHistory] = useState<HistoryFilters>(defaultHistory);
  const [cancelDamaged, setCancelDamaged] = useState<string>();
  const process = useSchedulerState();
  // A short confirmation, then it goes.
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(undefined), 4000);
    return () => clearTimeout(timer);
  }, [notice]);
  const refresh = useCallback(() => setVersion((value) => value + 1), []);
  useScheduleChanged(agent.id, refresh);
  const unavailable = useCallback((error: unknown) => {
    setFailed(
      error instanceof SchedulerUnavailable
        ? error.message
        : error instanceof Error
          ? error.message
          : "The schedule can’t be loaded.",
    );
  }, []);
  useEffect(() => {
    let live = true;
    Promise.all([
      schedule({ kind: "list", agentId: agent.id }),
      schedule({ kind: "limits", agentId: agent.id }),
    ]).then(
      ([list, used]) => {
        if (!live) return;
        setItems(list);
        setLimits(used);
        setFailed(undefined);
      },
      (error) => {
        if (live) unavailable(error);
      },
    );
    return () => {
      live = false;
    };
  }, [agent.id, version, process]);
  const scheduleId = route.view === "detail" ? route.scheduleId : undefined;
  useEffect(() => {
    if (!scheduleId) return;
    let live = true;
    setDetail((current) =>
      current?.item.id === scheduleId ? current : undefined,
    );
    void schedule({ kind: "get", agentId: agent.id, scheduleId }).then(
      (value) => {
        if (live) setDetail(value);
      },
      (error) => {
        if (live) unavailable(error);
      },
    );
    return () => {
      live = false;
    };
  }, [agent.id, scheduleId, version]);
  async function act(
    kind: "pause" | "resume" | "cancel" | "runNow" | "stop",
    id: string,
  ) {
    try {
      await schedule({ kind, agentId: agent.id, scheduleId: id });
      setNotice(
        {
          pause: "Paused.",
          resume: "Resumed.",
          cancel: "Cancelled.",
          runNow: "Running now.",
          stop: "Stopping the run.",
        }[kind],
      );
      refresh();
    } catch (error) {
      setNotice(
        error instanceof Error ? error.message : "That didn’t work. Try again.",
      );
    }
  }
  const down = failed !== undefined || process === "stopped";
  const zone = localZone();
  const atLimit = (limits?.activeWakes ?? 0) >= scheduleLimits.activeWakes;
  return (
    <div className="flex flex-col gap-4 px-6 py-5 max-[900px]:px-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex flex-col gap-1">
          <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <Lock aria-hidden="true" className="size-3.5" />
            Private schedule
          </p>
          <h2 className="text-lg">{agent.name}’s schedule</h2>
          <p className="text-sm text-muted-foreground">
            Reminders and wake-ups for {agent.name} · times in {zoneName(zone)}{" "}
            ({offsetText(zone)})
          </p>
        </div>
        <Button
          variant="outline"
          size="sm"
          disabled={down || !projects || !chats}
          onClick={() => setDialog({})}
        >
          <Plus aria-hidden="true" />
          New schedule
        </Button>
      </div>
      {route.view !== "detail" && (
        <nav aria-label="Schedule views" className="flex gap-1 border-b">
          {(["upcoming", "history"] as const).map((view) => (
            <Button
              key={view}
              variant="ghost"
              size="sm"
              aria-current={route.view === view ? "page" : undefined}
              className={cn(
                "-mb-px rounded-none border-b-2 border-transparent",
                route.view === view && "border-primary",
              )}
              onClick={() => setRoute({ view })}
            >
              {view === "upcoming" ? "Upcoming" : "History"}
            </Button>
          ))}
        </nav>
      )}
      <p role="status" className="sr-only">
        {notice}
      </p>
      {notice && (
        <p className="text-sm text-muted-foreground" aria-hidden="true">
          {notice}
        </p>
      )}
      {down ? (
        <Notice icon={<TriangleAlert />} tone="fail" alert>
          <p className="font-semibold">The schedule can’t be loaded</p>
          <p>
            {process === "restarting" || process === "starting"
              ? "The scheduler is restarting. Saved schedules are safe and run when it is back."
              : "The scheduler isn’t answering. It runs on its own and restarts by itself; saved schedules are safe and run when it is back."}
          </p>
          <Button
            className="mt-2"
            size="sm"
            variant="outline"
            onClick={() => {
              void schedule({ kind: "retry" }).finally(() => {
                setFailed(undefined);
                refresh();
              });
            }}
          >
            Try again
          </Button>
        </Notice>
      ) : route.view === "history" ? (
        <ScheduleHistory
          agent={agent}
          projects={projects}
          filters={history}
          setFilters={setHistory}
          version={version}
          openSchedule={(id) =>
            setRoute({ view: "detail", scheduleId: id, from: "history" })
          }
          openChat={openChat}
          unavailable={unavailable}
        />
      ) : route.view === "detail" ? (
        detail === null ? (
          <div className="rounded-xl border bg-card p-5">
            <h3 className="font-medium">This schedule is gone</h3>
            <p className="text-sm text-muted-foreground">
              Its past runs are in History.
            </p>
            <Button
              className="mt-3"
              size="sm"
              variant="outline"
              onClick={() => setRoute({ view: "history" })}
            >
              Open History
            </Button>
          </div>
        ) : !detail || detail.item.id !== scheduleId ? (
          <div role="status" aria-label="Loading schedule">
            <Skeleton className="h-60" />
          </div>
        ) : (
          <ScheduleDetail
            agent={agent}
            item={detail.item}
            runs={detail.runs}
            limits={limits}
            back={() => setRoute({ view: route.from })}
            act={(kind) => void act(kind, detail.item.id)}
            edit={() => setDialog({ editing: detail.item })}
            openChat={openChat}
            seeHistory={() => {
              setHistory({
                ...defaultHistory,
                search: detail.item.payload?.slice(0, 60) ?? "",
                period: "all",
              });
              setRoute({ view: "history" });
            }}
          />
        )
      ) : !items ? (
        <div role="status" aria-label="Loading schedule">
          <Skeleton className="mb-4 h-24" />
          <Skeleton className="h-40" />
        </div>
      ) : (
        <Upcoming
          agent={agent}
          items={items}
          projects={projects}
          limits={limits}
          open={(id) =>
            setRoute({ view: "detail", scheduleId: id, from: "upcoming" })
          }
          create={() => setDialog({})}
          cancelDamaged={setCancelDamaged}
        />
      )}
      {dialog && projects && chats && (
        <ScheduleDialog
          agent={agent}
          projects={projects}
          chats={chats}
          editing={dialog.editing}
          initial={
            dialog.editing
              ? draftFrom(dialog.editing, projects)
              : blankDraft(projects, chats)
          }
          limitReached={atLimit}
          close={() => setDialog(undefined)}
          saved={(item) => {
            setDialog(undefined);
            const next = item.nextAt ?? item.waiting?.plannedAt ?? null;
            setNotice(
              `Saved.${next !== null ? ` Next run ${whenText(next)}.` : ""}`,
            );
            setRoute({ view: "detail", scheduleId: item.id, from: "upcoming" });
            refresh();
          }}
        />
      )}
      {cancelDamaged && (
        <Confirm
          title="Cancel this schedule?"
          body="Its saved details can’t be read. It won’t run again."
          ok="Cancel schedule"
          danger
          close={() => setCancelDamaged(undefined)}
          confirm={() => void act("cancel", cancelDamaged)}
        />
      )}
    </div>
  );
}
