import { useEffect, useState } from "react";
import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  History,
  Search,
} from "lucide-react";
import {
  historyPageSize,
  type RunOutcome,
  type ScheduleRun,
} from "../../shared/schedule";
import type { ChatAgent } from "../../shared/shell";
import type { Project } from "../../shared/tasks";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "../components/ui/dropdown-menu";
import { Skeleton } from "../components/ui/skeleton";
import { Button, Input } from "../ui/controls";
import { EmptyState } from "../ui/feedback";
import { Choice } from "../work/parts";
import { dayLabel, dateLabel, historyOutcomes, outcomes } from "./format";
import { RunRow } from "./detail";
import { schedule } from "./api";

export interface HistoryFilters {
  search: string;
  action: "all" | "notify" | "wake";
  outcomes: RunOutcome[];
  projectId: string;
  period: "7" | "30" | "all";
  page: number;
}
export const defaultHistory: HistoryFilters = {
  search: "",
  action: "all",
  outcomes: historyOutcomes,
  projectId: "all",
  period: "30",
  page: 0,
};

/** Past runs, newest first, filtered before paging at 20. */
export function ScheduleHistory({
  agent,
  projects,
  filters,
  setFilters,
  version,
  openSchedule,
  openChat,
  unavailable,
}: {
  agent: ChatAgent;
  projects: Project[] | undefined;
  filters: HistoryFilters;
  setFilters(next: HistoryFilters): void;
  version: number;
  openSchedule(id: string): void;
  openChat(chatId: string): void;
  unavailable(error: unknown): void;
}) {
  const [result, setResult] = useState<{
    runs: ScheduleRun[];
    total: number;
  }>();
  const [query, setQuery] = useState(filters.search);
  // Filters set from elsewhere ("See all in History", Clear filters).
  useEffect(() => setQuery(filters.search), [filters.search]);
  // Typing settles before it searches.
  useEffect(() => {
    if (query === filters.search) return;
    const timer = setTimeout(
      () => setFilters({ ...filters, search: query, page: 0 }),
      250,
    );
    return () => clearTimeout(timer);
  }, [query]);
  const key = JSON.stringify(filters);
  useEffect(() => {
    let live = true;
    const since =
      filters.period === "all"
        ? undefined
        : Date.now() - Number(filters.period) * 86_400_000;
    void schedule({
      kind: "history",
      agentId: agent.id,
      query: {
        search: filters.search,
        outcomes: filters.outcomes,
        page: filters.page,
        ...(filters.action !== "all" && { action: filters.action }),
        ...(filters.projectId !== "all" && { projectId: filters.projectId }),
        ...(since !== undefined && { since }),
      },
    }).then(
      (value) => {
        if (live) setResult(value);
      },
      (error) => {
        if (live) unavailable(error);
      },
    );
    return () => {
      live = false;
    };
  }, [agent.id, key, version]);
  const narrowed =
    !!filters.search.trim() ||
    filters.action !== "all" ||
    filters.projectId !== "all" ||
    filters.period !== "30" ||
    filters.outcomes.length !== historyOutcomes.length;
  const change = (patch: Partial<HistoryFilters>) =>
    setFilters({ ...filters, ...patch, page: 0 });
  const pages = result
    ? Math.max(1, Math.ceil(result.total / historyPageSize))
    : 1;
  const days: { day: string; at: number; runs: ScheduleRun[] }[] = [];
  for (const run of result?.runs ?? []) {
    const at = run.startedAt ?? run.plannedAt;
    const day = new Date(at).toDateString();
    const last = days.at(-1);
    if (last?.day === day) last.runs.push(run);
    else days.push({ day, at, runs: [run] });
  }
  return (
    <div className="flex flex-col gap-3">
      <div
        role="search"
        aria-label="Filter history"
        className="flex flex-wrap items-center gap-2"
      >
        <div className="relative w-full max-w-xs">
          <Search
            aria-hidden="true"
            className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground"
          />
          <Input
            type="search"
            aria-label="Search history"
            placeholder="Search text and notes"
            className="h-8 pl-8"
            value={query}
            onChange={(event) => setQuery(event.currentTarget.value)}
          />
        </div>
        <Choice
          label="Kind"
          value={filters.action}
          change={(action) => change({ action })}
          options={[
            { value: "all", label: "All kinds" },
            { value: "notify", label: "Reminders" },
            { value: "wake", label: "Wake-ups" },
          ]}
        />
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              variant="outline"
              size="sm"
              aria-label={`Filter by outcome, ${filters.outcomes.length} of ${historyOutcomes.length} shown`}
            >
              Outcome
              {filters.outcomes.length !== historyOutcomes.length &&
                ` · ${filters.outcomes.length}`}
              <ChevronDown aria-hidden="true" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" aria-label="Outcomes">
            {historyOutcomes.map((outcome) => (
              <DropdownMenuCheckboxItem
                key={outcome}
                checked={filters.outcomes.includes(outcome)}
                onSelect={(event) => event.preventDefault()}
                onCheckedChange={(checked) =>
                  change({
                    outcomes: historyOutcomes.filter((item) =>
                      item === outcome
                        ? checked
                        : filters.outcomes.includes(item),
                    ),
                  })
                }
              >
                {outcomes[outcome].label}
              </DropdownMenuCheckboxItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
        <Choice
          label="Project"
          value={filters.projectId}
          change={(projectId) => change({ projectId })}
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
        <Choice
          label="Period"
          value={filters.period}
          change={(period) => change({ period })}
          options={[
            { value: "7", label: "Last 7 days" },
            { value: "30", label: "Last 30 days" },
            { value: "all", label: "All time" },
          ]}
        />
        {narrowed && (
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              setQuery("");
              setFilters(defaultHistory);
            }}
          >
            Clear filters
          </Button>
        )}
      </div>
      <p className="text-xs text-muted-foreground" aria-live="polite">
        {result
          ? `${result.total} run${result.total === 1 ? "" : "s"}${narrowed ? " match" : " in the last 30 days"} · missed repeats while the Mac was off count once`
          : ""}
      </p>
      {!result ? (
        <div role="status" aria-label="Loading history">
          <Skeleton className="h-40" />
        </div>
      ) : !result.total ? (
        narrowed ? (
          <div className="rounded-xl border bg-card p-5">
            <p className="text-sm">No runs match these filters.</p>
          </div>
        ) : (
          <EmptyState
            icon={
              <History aria-hidden="true" className="size-8 text-primary" />
            }
            title="Nothing has run yet"
          >
            Each reminder and wake-up shows here after it runs, is skipped or
            fails.
          </EmptyState>
        )
      ) : (
        <>
          {days.map(({ day, at, runs }) => (
            <section key={day} aria-label={dayLabel(at)}>
              <h3 className="mb-2 text-sm font-semibold">
                {dayLabel(at)}
                {["Today", "Yesterday"].includes(dayLabel(at)) && (
                  <small className="ml-2 font-normal text-muted-foreground">
                    {dateLabel(at)}
                  </small>
                )}
              </h3>
              <ul className="flex flex-col divide-y rounded-xl border bg-card">
                {runs.map((run) => (
                  <li key={run.id}>
                    <RunRow
                      run={run}
                      agentName={agent.name}
                      openSchedule={openSchedule}
                      openChat={openChat}
                    />
                  </li>
                ))}
              </ul>
            </section>
          ))}
          {pages > 1 && (
            <nav
              aria-label="History pages"
              className="flex flex-wrap items-center gap-2"
            >
              <p className="mr-auto text-xs text-muted-foreground tabular-nums">
                Page {filters.page + 1} of {pages}
              </p>
              <Button
                variant="outline"
                size="sm"
                disabled={filters.page === 0}
                onClick={() =>
                  setFilters({ ...filters, page: filters.page - 1 })
                }
              >
                <ChevronLeft aria-hidden="true" />
                Newer
              </Button>
              <Button
                variant="outline"
                size="sm"
                disabled={filters.page >= pages - 1}
                onClick={() =>
                  setFilters({ ...filters, page: filters.page + 1 })
                }
              >
                Older
                <ChevronRight aria-hidden="true" />
              </Button>
            </nav>
          )}
        </>
      )}
    </div>
  );
}
