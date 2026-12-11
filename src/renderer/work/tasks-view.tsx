import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Archive,
  ChevronDown,
  Clock,
  Lock,
  MessageSquare,
  Plus,
  Search,
  TriangleAlert,
} from "lucide-react";
import type { ChatAgent } from "../../shared/shell";
import {
  archivePageSize,
  defaultArchiveStatuses,
  isTerminal,
  priorityLabels,
  statusLabels,
  taskPriorities,
  taskStatuses,
  type ArchivePage,
  type Project,
  type Task,
  type TaskFilters,
  type TaskPriority,
  type TaskStatus,
} from "../../shared/tasks";
import { Button, Input, Switch } from "../ui/controls";
import { Notice } from "../ui/feedback";
import { Label } from "../components/ui/label";
import { Skeleton } from "../components/ui/skeleton";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "../components/ui/dropdown-menu";
import { cn } from "../lib/utils";
import { authorName, dateText, errorText, useTasksChanged, work } from "./api";
import { Choice, PriorityBadge, StatusBadge, statusIcons } from "./parts";
import { NewIdeaDialog, TaskDialog } from "./task-dialog";

export type TasksPreset = {
  view: "board" | "archive";
  projectId?: string;
  nonce: number;
};

const all = "all";
type Filter<T extends string> = T | typeof all;

function useFilters() {
  const [query, setQuery] = useState("");
  const [projectId, setProjectId] = useState<Filter<string>>(all);
  const [reporter, setReporter] = useState<Filter<string>>(all);
  const [priority, setPriority] = useState<Filter<TaskPriority>>(all);
  const filters: TaskFilters = {
    ...(query.trim() && { query: query.trim() }),
    ...(projectId !== all && { projectId }),
    ...(reporter !== all && { reporter: reporter as TaskFilters["reporter"] }),
    ...(priority !== all && { priority }),
  };
  return {
    query,
    setQuery,
    projectId,
    setProjectId,
    reporter,
    setReporter,
    priority,
    setPriority,
    filters,
    narrowed: Object.keys(filters).length > 0,
    clear() {
      setQuery("");
      setProjectId(all);
      setReporter(all);
      setPriority(all);
    },
  };
}

function FilterBar({
  state,
  projects,
  agent,
  label,
  children,
  clearAll,
  narrowed,
}: {
  state: ReturnType<typeof useFilters>;
  projects: Project[];
  agent: ChatAgent;
  label: string;
  children?: React.ReactNode;
  clearAll(): void;
  narrowed: boolean;
}) {
  return (
    <div className="flex flex-col gap-2" role="search" aria-label={label}>
      <div className="relative max-w-xl">
        <Search
          aria-hidden="true"
          className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground"
        />
        <Input
          type="search"
          aria-label="Search tasks and comments"
          placeholder="Search tasks and comments…"
          className="h-8 pl-8"
          value={state.query}
          onChange={(event) => state.setQuery(event.currentTarget.value)}
        />
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {children}
        <Choice
          label="Filter by project"
          value={state.projectId}
          change={state.setProjectId}
          options={[
            { value: all, label: "All projects" },
            ...projects.map((project) => ({
              value: project.id,
              label: project.archivedAt
                ? `${project.name} (archived)`
                : project.name,
            })),
          ]}
        />
        <Choice
          label="Filter by reporter"
          value={state.reporter}
          change={state.setReporter}
          options={[
            { value: all, label: "All reporters" },
            { value: "user", label: "You" },
            { value: "agent", label: agent.name },
          ]}
        />
        <Choice
          label="Filter by priority"
          value={state.priority}
          change={state.setPriority}
          options={[
            { value: all, label: "All priorities" },
            ...taskPriorities.map((value) => ({
              value,
              label: `${priorityLabels[value]} priority`,
            })),
          ]}
        />
        <Button
          variant="ghost"
          size="sm"
          disabled={!narrowed}
          onClick={clearAll}
        >
          Clear filters
        </Button>
      </div>
    </div>
  );
}

function hoursLeft(task: Task, now: number) {
  if (!isTerminal(task.status) || task.dueAt === null) return undefined;
  return Math.max(1, Math.ceil((task.dueAt - now) / 3_600_000));
}

function TaskCard({
  task,
  project,
  agent,
  open,
}: {
  task: Task;
  project?: Project;
  agent: ChatAgent;
  open(task: Task): void;
}) {
  const left = hoursLeft(task, Date.now());
  return (
    <Button
      variant="outline"
      data-task={task.number}
      className="h-auto w-full flex-col items-start gap-1.5 bg-card px-3 py-2.5 text-left font-normal whitespace-normal"
      onClick={() => open(task)}
    >
      <span className="flex w-full items-center gap-2">
        <PriorityBadge priority={task.priority} />
        <span className="ml-auto text-xs text-muted-foreground">
          #{task.number}
        </span>
      </span>
      <strong className="w-full text-sm font-medium [overflow-wrap:anywhere]">
        {task.title}
      </strong>
      <span className="flex w-full flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
        <span className="truncate">{project?.name ?? "Project"}</span>
        <span>{authorName(task.reporter, agent.name)}</span>
        {task.comments > 0 && (
          <span className="flex items-center gap-1">
            <MessageSquare aria-hidden="true" className="size-3" />
            {task.comments}
            <span className="sr-only"> comments</span>
          </span>
        )}
      </span>
      {left !== undefined && (
        <span className="flex items-center gap-1 text-xs text-muted-foreground">
          <Clock aria-hidden="true" className="size-3" />
          Archives in {left}h
        </span>
      )}
    </Button>
  );
}

function Board({
  agent,
  projects,
  filters,
  narrowed,
  open,
  addIdea,
  version,
}: {
  agent: ChatAgent;
  projects: Project[];
  filters: TaskFilters;
  narrowed: boolean;
  open(task: Task): void;
  addIdea(): void;
  version: number;
}) {
  const [tasks, setTasks] = useState<Task[]>();
  const [error, setError] = useState<string>();
  const key = JSON.stringify(filters);
  useEffect(() => {
    let live = true;
    work({ kind: "board", agentId: agent.id, filters: JSON.parse(key) }).then(
      (next) => {
        if (!live) return;
        setTasks(next);
        setError(undefined);
      },
      (failure: unknown) => {
        if (live) setError(errorText(failure));
      },
    );
    return () => {
      live = false;
    };
  }, [agent.id, key, version]);
  const byId = useMemo(
    () => new Map(projects.map((project) => [project.id, project])),
    [projects],
  );
  if (error)
    return (
      <Notice icon={<TriangleAlert />} tone="fail" alert>
        Couldn’t load tasks. {error}
      </Notice>
    );
  if (!tasks)
    return (
      <div role="status" aria-label="Loading tasks" className="grid gap-3">
        <Skeleton className="h-24" />
        <Skeleton className="h-24" />
      </div>
    );
  return (
    <>
      <p className="text-xs text-muted-foreground" aria-live="polite">
        {tasks.length} {tasks.length === 1 ? "task" : "tasks"}
      </p>
      <section
        aria-label="Task board"
        className="grid grid-cols-5 items-start gap-3 max-[1180px]:grid-cols-3 max-[760px]:grid-cols-2"
      >
        {taskStatuses.map((status) => {
          const lane = tasks.filter((task) => task.status === status);
          return (
            <section
              key={status}
              aria-labelledby={`lane-${status}`}
              data-lane={status}
              className="flex min-w-0 flex-col gap-2 rounded-xl border bg-sidebar/40 p-2"
            >
              <div className="flex h-8 items-center gap-2 px-1 text-sm [&>svg]:size-4 [&>svg]:text-muted-foreground">
                {statusIcons[status]}
                <h3 id={`lane-${status}`} className="font-medium">
                  {statusLabels[status]}
                </h3>
                <span className="text-xs text-muted-foreground">
                  {lane.length}
                </span>
                {status === "idea" && (
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    className="ml-auto"
                    aria-label="Add idea"
                    onClick={addIdea}
                  >
                    <Plus />
                  </Button>
                )}
              </div>
              {lane.length ? (
                lane.map((task) => (
                  <TaskCard
                    key={task.id}
                    task={task}
                    project={byId.get(task.projectId)}
                    agent={agent}
                    open={open}
                  />
                ))
              ) : (
                <p className="px-1 py-3 text-xs text-muted-foreground">
                  {narrowed ? "No matches" : "No tasks yet"}
                </p>
              )}
            </section>
          );
        })}
      </section>
    </>
  );
}

function StatusFilter({
  statuses,
  change,
}: {
  statuses: TaskStatus[];
  change(next: TaskStatus[]): void;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="outline" size="sm" aria-label="Filter by status">
          Status ({statuses.length})
          <ChevronDown aria-hidden="true" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" aria-label="Archive statuses">
        {taskStatuses.map((status) => (
          <DropdownMenuCheckboxItem
            key={status}
            checked={statuses.includes(status)}
            // Keep the menu open while several statuses are picked.
            onSelect={(event) => event.preventDefault()}
            onCheckedChange={(checked) =>
              change(
                taskStatuses.filter((item) =>
                  item === status ? checked : statuses.includes(item),
                ),
              )
            }
          >
            {statusLabels[status]}
          </DropdownMenuCheckboxItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function ArchiveList({
  agent,
  projects,
  filters,
  statuses,
  archivedProjects,
  narrowed,
  open,
  version,
}: {
  agent: ChatAgent;
  projects: Project[];
  filters: TaskFilters;
  statuses: TaskStatus[];
  archivedProjects: boolean;
  narrowed: boolean;
  open(task: Task): void;
  version: number;
}) {
  const [page, setPage] = useState(1);
  const [result, setResult] = useState<ArchivePage>();
  const [error, setError] = useState<string>();
  const key = JSON.stringify({ filters, statuses, archivedProjects });
  // Any change of scope or filters starts again at the first page.
  useEffect(() => setPage(1), [key]);
  useEffect(() => {
    let live = true;
    const scope = JSON.parse(key) as {
      filters: TaskFilters;
      statuses: TaskStatus[];
      archivedProjects: boolean;
    };
    work({
      kind: "archive",
      agentId: agent.id,
      query: {
        ...scope.filters,
        statuses: scope.statuses,
        archivedProjects: scope.archivedProjects,
        page,
      },
    }).then(
      (next) => {
        if (!live) return;
        setResult(next);
        setError(undefined);
      },
      (failure: unknown) => {
        if (live) setError(errorText(failure));
      },
    );
    return () => {
      live = false;
    };
  }, [agent.id, key, page, version]);
  const byId = useMemo(
    () => new Map(projects.map((project) => [project.id, project])),
    [projects],
  );
  if (error)
    return (
      <Notice icon={<TriangleAlert />} tone="fail" alert>
        Couldn’t load archived tasks. {error}
      </Notice>
    );
  if (!result)
    return (
      <div role="status" aria-label="Loading archived tasks">
        <Skeleton className="h-40" />
      </div>
    );
  const pages = Math.max(1, Math.ceil(result.total / archivePageSize));
  if (!result.total)
    return (
      <div className="rounded-xl border bg-card p-5">
        <h3 className="font-medium">
          {narrowed ? "No matching archived tasks" : "No archived tasks"}
        </h3>
        <p className="text-sm text-muted-foreground">
          {narrowed
            ? "Try another search or change the filters."
            : "Try selecting more statuses to see other archived tasks."}
        </p>
      </div>
    );
  const first = (page - 1) * archivePageSize + 1;
  return (
    <div className="flex flex-col gap-3">
      <ul className="flex flex-col divide-y rounded-xl border bg-card">
        {result.tasks.map((task) => {
          const project = byId.get(task.projectId);
          const archivedOn = task.archivedAt ?? task.projectArchivedAt;
          return (
            <li key={task.id}>
              <Button
                variant="ghost"
                data-task={task.number}
                className="h-auto w-full justify-between gap-4 rounded-none px-4 py-3 text-left font-normal whitespace-normal"
                onClick={() => open(task)}
              >
                <span className="flex min-w-0 flex-col gap-0.5">
                  <strong className="font-medium [overflow-wrap:anywhere]">
                    {task.title}
                  </strong>
                  <span className="text-xs text-muted-foreground">
                    {project?.name}
                    {project?.archivedAt ? " · archived project" : ""} ·{" "}
                    {authorName(task.reporter, agent.name)}
                  </span>
                </span>
                <span className="flex shrink-0 flex-col items-end gap-1">
                  <StatusBadge status={task.status} />
                  {archivedOn !== null && (
                    <span className="text-xs text-muted-foreground">
                      {dateText.format(archivedOn)}
                    </span>
                  )}
                </span>
              </Button>
            </li>
          );
        })}
      </ul>
      <nav
        aria-label="Archive pages"
        className="flex flex-wrap items-center gap-2"
      >
        <p className="mr-auto text-xs text-muted-foreground" role="status">
          {first}–{Math.min(page * archivePageSize, result.total)} of{" "}
          {result.total} tasks
        </p>
        <Button
          variant="outline"
          size="sm"
          disabled={page <= 1}
          onClick={() => setPage(page - 1)}
        >
          Previous
        </Button>
        <Button
          variant="outline"
          size="sm"
          disabled={page >= pages}
          onClick={() => setPage(page + 1)}
        >
          Next
        </Button>
      </nav>
    </div>
  );
}

/** The agent's private task board: Board and Archive, full width. */
export function TasksView({
  agent,
  projects,
  preset,
  openChat,
}: {
  agent: ChatAgent;
  projects: Project[] | undefined;
  preset?: TasksPreset;
  openChat(chatId: string): void;
}) {
  const [view, setView] = useState<"board" | "archive">("board");
  const board = useFilters();
  const archive = useFilters();
  const [statuses, setStatuses] = useState<TaskStatus[]>(
    defaultArchiveStatuses,
  );
  const [archivedProjects, setArchivedProjects] = useState(true);
  const [opened, setOpened] = useState<string>();
  const [adding, setAdding] = useState(false);
  const [version, setVersion] = useState(0);
  const refresh = useCallback(() => setVersion((value) => value + 1), []);
  useTasksChanged(agent.id, refresh);
  // "View this project's tasks" from a project folder or archived project.
  useEffect(() => {
    if (!preset) return;
    setView(preset.view);
    const target = preset.view === "board" ? board : archive;
    target.clear();
    if (preset.projectId) target.setProjectId(preset.projectId);
    if (preset.view === "archive") {
      setStatuses(defaultArchiveStatuses);
      setArchivedProjects(true);
    }
    // Only when a new preset arrives.
  }, [preset?.nonce]);
  const active = (projects ?? []).filter((project) => !project.archivedAt);
  const archiveNarrowed =
    archive.narrowed ||
    !archivedProjects ||
    statuses.join() !== defaultArchiveStatuses.join();
  return (
    <div className="flex flex-col gap-4 px-6 py-5 max-[900px]:px-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex flex-col gap-1">
          <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
            {view === "board" ? (
              <Lock aria-hidden="true" className="size-3.5" />
            ) : (
              <Archive aria-hidden="true" className="size-3.5" />
            )}
            Private board
          </p>
          <h2 className="text-lg">
            {view === "board" ? `${agent.name}’s tasks` : "Task archive"}
          </h2>
          <p className="text-sm text-muted-foreground">
            {view === "board"
              ? "All active projects · highest priority first in each column."
              : "Find archived tasks and their comments."}
          </p>
        </div>
        <Button
          size="sm"
          onClick={() => setAdding(true)}
          disabled={!active.length}
        >
          <Plus aria-hidden="true" />
          New idea
        </Button>
      </div>
      <nav aria-label="Task views" className="flex gap-1 border-b">
        {(["board", "archive"] as const).map((item) => (
          <Button
            key={item}
            variant="ghost"
            size="sm"
            aria-current={view === item ? "page" : undefined}
            className={cn(
              "-mb-px rounded-none border-b-2 border-transparent",
              view === item && "border-primary",
            )}
            onClick={() => setView(item)}
          >
            {item === "board" ? "Board" : "Archive"}
          </Button>
        ))}
      </nav>
      {!projects ? (
        <Skeleton className="h-40" />
      ) : view === "board" ? (
        <>
          <FilterBar
            state={board}
            projects={active}
            agent={agent}
            label="Board filters"
            narrowed={board.narrowed}
            clearAll={board.clear}
          />
          <Board
            agent={agent}
            projects={projects}
            filters={board.filters}
            narrowed={board.narrowed}
            open={(task) => setOpened(task.id)}
            addIdea={() => setAdding(true)}
            version={version}
          />
        </>
      ) : (
        <>
          <FilterBar
            state={archive}
            projects={projects}
            agent={agent}
            label="Archive filters"
            narrowed={archiveNarrowed}
            clearAll={() => {
              archive.clear();
              setStatuses(defaultArchiveStatuses);
              setArchivedProjects(true);
            }}
          >
            <div className="flex items-center gap-2 pr-1">
              <Switch
                id="archived-projects"
                checked={archivedProjects}
                onCheckedChange={setArchivedProjects}
              />
              <Label htmlFor="archived-projects" className="font-normal">
                Show archived projects
              </Label>
            </div>
            <StatusFilter statuses={statuses} change={setStatuses} />
          </FilterBar>
          <p className="text-xs text-muted-foreground" aria-live="polite">
            {archivedProjects
              ? "Includes tasks from archived projects and tasks archived after 24 hours in active projects, with the selected statuses."
              : "Shows only tasks archived after 24 hours in active projects, with the selected statuses."}
          </p>
          <ArchiveList
            agent={agent}
            projects={projects}
            filters={archive.filters}
            statuses={statuses}
            archivedProjects={archivedProjects}
            narrowed={archiveNarrowed}
            open={(task) => setOpened(task.id)}
            version={version}
          />
        </>
      )}
      {opened && projects && (
        <TaskDialog
          key={opened}
          agent={agent}
          taskId={opened}
          projects={projects}
          close={() => setOpened(undefined)}
          changed={refresh}
          openChat={(chatId) => {
            setOpened(undefined);
            openChat(chatId);
          }}
        />
      )}
      {adding && (
        <NewIdeaDialog
          agent={agent}
          projects={active}
          projectId={
            board.projectId !== all &&
            active.some((project) => project.id === board.projectId)
              ? board.projectId
              : active.find((project) => project.general)?.id
          }
          close={() => setAdding(false)}
          created={(task) => {
            setAdding(false);
            refresh();
            setOpened(task.id);
          }}
        />
      )}
    </div>
  );
}
