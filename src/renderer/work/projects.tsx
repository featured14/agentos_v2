import { useEffect, useState, type FormEvent } from "react";
import {
  Archive,
  ChevronRight,
  Folder,
  FolderArchive,
  ListTodo,
  MessageSquare,
  MoreHorizontal,
  Pin,
  Plus,
  Search,
  TriangleAlert,
} from "lucide-react";
import type { ChatAgent } from "../../shared/shell";
import {
  statusLabels,
  type ArchiveChange,
  type ChatSummary,
  type Project,
  type Task,
  type TaskStatus,
} from "../../shared/tasks";
import { Button, Field, Input, Textarea } from "../ui/controls";
import { Notice } from "../ui/feedback";
import { Modal } from "../ui/modal";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "../components/ui/collapsible";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "../components/ui/dropdown-menu";
import {
  SidebarGroup,
  SidebarGroupAction,
  SidebarGroupLabel,
  SidebarMenu,
  SidebarMenuAction,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSub,
  SidebarMenuSubButton,
  SidebarMenuSubItem,
} from "../components/ui/sidebar";
import { Badge } from "../components/ui/badge";
import { dateText, errorText, work } from "./api";
import { Choice } from "./parts";

const hiddenInRail = "group-data-[collapsible=icon]:hidden";
export const chatName = (chat: ChatSummary) => chat.title || "New chat";

/** The selected agent's project folders and their chats, in the sidebar
 *  under the agents (system items stay at the top). */
export function SidebarProjects({
  agent,
  projects,
  chats,
  chatId,
  archivedOpen,
  disabled,
  openChat,
  newChat,
  newProject,
  viewTasks,
  archiveProject,
  openArchived,
}: {
  agent: ChatAgent;
  projects: Project[];
  chats: ChatSummary[];
  chatId?: string;
  archivedOpen: boolean;
  disabled: boolean;
  openChat(chat: ChatSummary): void;
  newChat(projectId: string): void;
  newProject(): void;
  viewTasks(project: Project): void;
  archiveProject(project: Project): void;
  openArchived(): void;
}) {
  const active = projects.filter((project) => !project.archivedAt);
  const current = chats.find((chat) => chat.id === chatId);
  const [open, setOpen] = useState<ReadonlySet<string>>(
    () =>
      new Set(
        [
          projects.find((project) => project.general)?.id,
          current?.projectId,
        ].filter((id): id is string => !!id),
      ),
  );
  // The folder of the chat being shown opens with it.
  useEffect(() => {
    if (current && !open.has(current.projectId))
      setOpen(new Set([...open, current.projectId]));
  }, [current?.projectId]);
  const toggle = (id: string, next: boolean) => {
    const copy = new Set(open);
    if (next) copy.add(id);
    else copy.delete(id);
    setOpen(copy);
  };
  const currentProject = active.find(
    (project) => project.id === current?.projectId,
  );
  return (
    <SidebarGroup
      role="region"
      aria-label={`${agent.name}’s projects`}
      className={hiddenInRail}
    >
      <SidebarGroupLabel>Projects</SidebarGroupLabel>
      <SidebarGroupAction
        title="New project"
        aria-label="New project"
        disabled={disabled}
        onClick={newProject}
      >
        <Plus />
      </SidebarGroupAction>
      <SidebarMenu>
        <SidebarMenuItem>
          <SidebarMenuButton
            type="button"
            disabled={disabled}
            onClick={() =>
              newChat(
                (currentProject ?? active.find((project) => project.general))!
                  .id,
              )
            }
          >
            <Plus aria-hidden="true" />
            <span>New chat</span>
          </SidebarMenuButton>
        </SidebarMenuItem>
        {active.map((project) => {
          const own = chats.filter((chat) => chat.projectId === project.id);
          const expanded = open.has(project.id);
          return (
            <Collapsible
              key={project.id}
              asChild
              open={expanded}
              onOpenChange={(next) => toggle(project.id, next)}
            >
              <SidebarMenuItem data-project={project.name}>
                <CollapsibleTrigger asChild>
                  <SidebarMenuButton
                    type="button"
                    title={project.name}
                    aria-label={`${project.name} project`}
                  >
                    <ChevronRight
                      aria-hidden="true"
                      className={
                        expanded
                          ? "rotate-90 transition-transform"
                          : "transition-transform"
                      }
                    />
                    <Folder aria-hidden="true" />
                    <span className="truncate">{project.name}</span>
                    {project.general && (
                      <Pin
                        aria-label="Permanent project"
                        className="ml-auto size-3 opacity-60"
                      />
                    )}
                  </SidebarMenuButton>
                </CollapsibleTrigger>
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <SidebarMenuAction
                      aria-label={`${project.name} actions`}
                      disabled={disabled}
                    >
                      <MoreHorizontal />
                    </SidebarMenuAction>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent side="right" align="start">
                    <DropdownMenuItem onSelect={() => newChat(project.id)}>
                      <Plus aria-hidden="true" />
                      New chat
                    </DropdownMenuItem>
                    <DropdownMenuItem onSelect={() => viewTasks(project)}>
                      <ListTodo aria-hidden="true" />
                      View this project’s tasks
                    </DropdownMenuItem>
                    {!project.general && (
                      <DropdownMenuItem
                        onSelect={() => archiveProject(project)}
                      >
                        <Archive aria-hidden="true" />
                        Archive project
                      </DropdownMenuItem>
                    )}
                  </DropdownMenuContent>
                </DropdownMenu>
                <CollapsibleContent>
                  <SidebarMenuSub>
                    {own.length ? (
                      own.map((chat) => (
                        <SidebarMenuSubItem key={chat.id}>
                          <SidebarMenuSubButton
                            asChild
                            isActive={chat.id === chatId && !archivedOpen}
                          >
                            <Button
                              variant="ghost"
                              className="h-7 w-full justify-start px-2 font-normal"
                              title={chatName(chat)}
                              aria-current={
                                chat.id === chatId ? "page" : undefined
                              }
                              disabled={disabled}
                              onClick={() => openChat(chat)}
                            >
                              <MessageSquare aria-hidden="true" />
                              <span className="truncate">{chatName(chat)}</span>
                            </Button>
                          </SidebarMenuSubButton>
                        </SidebarMenuSubItem>
                      ))
                    ) : (
                      <li className="px-2 py-1 text-xs text-sidebar-foreground/70">
                        No chats yet
                      </li>
                    )}
                  </SidebarMenuSub>
                </CollapsibleContent>
              </SidebarMenuItem>
            </Collapsible>
          );
        })}
        <SidebarMenuItem>
          <SidebarMenuButton
            type="button"
            isActive={archivedOpen}
            disabled={disabled}
            onClick={openArchived}
          >
            <FolderArchive aria-hidden="true" />
            <span>Archived projects</span>
          </SidebarMenuButton>
        </SidebarMenuItem>
      </SidebarMenu>
    </SidebarGroup>
  );
}

/** The chat's project and title above the transcript. */
export function ChatScope({
  project,
  chat,
  newChat,
}: {
  project: Project;
  chat: ChatSummary;
  newChat(): void;
}) {
  return (
    <div className="mx-auto flex w-full max-w-[680px] items-center gap-2 px-5 pt-3 text-sm">
      <Folder aria-hidden="true" className="size-4 text-muted-foreground" />
      <span className="truncate font-medium" title={project.name}>
        {project.name}
      </span>
      {project.archivedAt !== null && <Badge variant="outline">Archived</Badge>}
      <span className="truncate text-muted-foreground" title={chatName(chat)}>
        · {chatName(chat)}
      </span>
      <Button
        variant="ghost"
        size="sm"
        className="ml-auto"
        disabled={project.archivedAt !== null}
        aria-label={`New chat in ${project.name}`}
        onClick={newChat}
      >
        <Plus aria-hidden="true" />
        New chat
      </Button>
    </div>
  );
}

export function NewProjectDialog({
  agent,
  close,
  created,
}: {
  agent: ChatAgent;
  close(): void;
  created(project: Project): void;
}) {
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!name.trim()) return;
    setBusy(true);
    try {
      created(
        await work({ kind: "projectCreate", agentId: agent.id, name: name }),
      );
    } catch (failure) {
      setError(errorText(failure));
      setBusy(false);
    }
  }
  return (
    <Modal
      title="New project"
      description={`Projects organize ${agent.name}’s chats. They don’t need a brief.`}
      close={close}
    >
      <form className="flex flex-col gap-3" onSubmit={(e) => void submit(e)}>
        <Field label="Project name">
          {(id) => (
            <Input
              id={id}
              data-autofocus
              required
              maxLength={100}
              placeholder="e.g. Release planning"
              value={name}
              onChange={(event) => setName(event.currentTarget.value)}
            />
          )}
        </Field>
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={close} disabled={busy}>
            Cancel
          </Button>
          <Button type="submit" disabled={busy || !name.trim()}>
            Create project
          </Button>
        </div>
      </form>
    </Modal>
  );
}

type Decision = { to: TaskStatus; reason: string };

/**
 * Archives a project. Open tasks are listed with their status; the user may
 * mark some Done or Won't Do. Only changed tasks are written ("Apply and
 * archive"); the others keep their status. Cancel changes nothing.
 */
export function ArchiveProjectDialog({
  agent,
  project,
  close,
  archived,
}: {
  agent: ChatAgent;
  project: Project;
  close(): void;
  archived(): void;
}) {
  const [tasks, setTasks] = useState<Task[]>();
  const [decisions, setDecisions] = useState<Record<string, Decision>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  useEffect(() => {
    let live = true;
    work({
      kind: "board",
      agentId: agent.id,
      filters: { projectId: project.id },
    }).then(
      (board) => {
        if (!live) return;
        const open = board.filter(
          (task) => task.status !== "done" && task.status !== "wont_do",
        );
        setTasks(open);
        setDecisions(
          Object.fromEntries(
            open.map((task) => [task.id, { to: task.status, reason: "" }]),
          ),
        );
      },
      (failure: unknown) => {
        if (live) setError(errorText(failure));
      },
    );
    return () => {
      live = false;
    };
  }, [agent.id, project.id]);
  const changes: ArchiveChange[] = (tasks ?? []).flatMap((task) => {
    const decision = decisions[task.id];
    if (!decision || decision.to === task.status) return [];
    const to = decision.to as ArchiveChange["to"];
    const reason = decision.reason.trim();
    return [
      {
        taskId: task.id,
        from: task.status,
        to,
        ...(to === "wont_do" && reason && { reason }),
      },
    ];
  });
  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(undefined);
    try {
      await work({
        kind: "projectArchive",
        agentId: agent.id,
        projectId: project.id,
        changes,
      });
      archived();
    } catch (failure) {
      setError(errorText(failure));
      setBusy(false);
    }
  }
  const count = changes.length;
  return (
    <Modal
      wide
      kicker={
        <>
          <Archive aria-hidden="true" /> Project
        </>
      }
      title="Archive project?"
      close={close}
    >
      <form className="flex flex-col gap-4" onSubmit={(e) => void submit(e)}>
        <p className="text-sm">
          <strong>{project.name}</strong> and its chats and tasks will leave the
          sidebar and the active board. You can find them in the archives and
          restore them together.
        </p>
        {!tasks && !error && (
          <p role="status" className="text-sm text-muted-foreground">
            Loading open tasks…
          </p>
        )}
        {tasks && tasks.length > 0 && (
          <section
            aria-labelledby="archive-open-tasks"
            className="flex flex-col gap-3"
          >
            <Notice icon={<TriangleAlert />} tone="warning">
              <p id="archive-open-tasks" className="font-semibold">
                {tasks.length} open {tasks.length === 1 ? "task" : "tasks"}
              </p>
              <p className="text-xs">
                Leave tasks in their current status or mark individual tasks
                Done or Won’t Do. An optional Won’t Do reason is saved as a
                comment.
              </p>
            </Notice>
            <ul className="flex flex-col divide-y rounded-xl border">
              {tasks.map((task) => {
                const decision = decisions[task.id]!;
                return (
                  <li
                    key={task.id}
                    data-archive-task={task.number}
                    className="flex flex-col gap-2 p-3"
                  >
                    <div className="flex flex-wrap items-center gap-3">
                      <div className="min-w-0 flex-1">
                        <strong
                          id={`archive-task-${task.id}`}
                          className="font-medium [overflow-wrap:anywhere]"
                        >
                          {task.title}
                        </strong>
                        <p className="text-xs text-muted-foreground">
                          Currently {statusLabels[task.status]}
                        </p>
                      </div>
                      <Choice<TaskStatus>
                        label={`Status for ${task.title}`}
                        value={decision.to}
                        disabled={busy}
                        className="w-40"
                        options={[
                          {
                            value: task.status,
                            label: statusLabels[task.status],
                          },
                          { value: "done", label: statusLabels.done },
                          { value: "wont_do", label: statusLabels.wont_do },
                        ]}
                        change={(to) =>
                          setDecisions({
                            ...decisions,
                            [task.id]: { ...decision, to },
                          })
                        }
                      />
                    </div>
                    {decision.to === "wont_do" && (
                      <Field label={`Reason for Won’t Do (optional)`}>
                        {(id) => (
                          <Textarea
                            id={id}
                            rows={2}
                            maxLength={1000}
                            placeholder="Why are we skipping this?"
                            value={decision.reason}
                            onChange={(event) =>
                              setDecisions({
                                ...decisions,
                                [task.id]: {
                                  ...decision,
                                  reason: event.currentTarget.value,
                                },
                              })
                            }
                          />
                        )}
                      </Field>
                    )}
                  </li>
                );
              })}
            </ul>
          </section>
        )}
        {tasks && tasks.length > 0 && (
          <p className="text-xs text-muted-foreground" role="status">
            {count
              ? `${count} status ${count === 1 ? "change" : "changes"}. Other tasks keep their status.`
              : "No status changes."}
          </p>
        )}
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={close} disabled={busy}>
            Cancel
          </Button>
          <Button type="submit" disabled={busy || !tasks}>
            {count ? "Apply and archive" : "Archive"}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

/** Archived projects of the agent: browse their chats, see their tasks,
 *  restore a project with its chats and tasks as they were. */
export function ArchivedProjects({
  agent,
  projects,
  chats,
  openChat,
  viewTasks,
  restored,
}: {
  agent: ChatAgent;
  projects: Project[] | undefined;
  chats: ChatSummary[] | undefined;
  openChat(chat: ChatSummary): void;
  viewTasks(project: Project): void;
  restored(project: Project): void;
}) {
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState<string>();
  const [error, setError] = useState<string>();
  const needle = query.trim().toLowerCase();
  const archived = (projects ?? []).filter(
    (project) =>
      project.archivedAt !== null &&
      (!needle ||
        project.name.toLowerCase().includes(needle) ||
        (chats ?? []).some(
          (chat) =>
            chat.projectId === project.id &&
            chatName(chat).toLowerCase().includes(needle),
        )),
  );
  async function restore(project: Project) {
    setBusy(project.id);
    setError(undefined);
    try {
      await work({
        kind: "projectRestore",
        agentId: agent.id,
        projectId: project.id,
      });
      restored(project);
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(undefined);
    }
  }
  return (
    <div className="flex flex-col gap-4 px-6 py-5 max-[900px]:px-4">
      <div className="flex flex-col gap-1">
        <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <Folder aria-hidden="true" className="size-3.5" />
          Projects
        </p>
        <h2 className="text-lg">Archived projects</h2>
        <p className="text-sm text-muted-foreground">
          Restore a project to bring back its chats and tasks together.
        </p>
      </div>
      <div className="relative max-w-xl">
        <Search
          aria-hidden="true"
          className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground"
        />
        <Input
          type="search"
          aria-label="Search archived projects and chats"
          placeholder="Search projects and chats…"
          className="h-8 pl-8"
          value={query}
          onChange={(event) => setQuery(event.currentTarget.value)}
        />
      </div>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      {!projects ? (
        <p role="status" className="text-sm text-muted-foreground">
          Loading archived projects…
        </p>
      ) : !archived.length ? (
        <div className="rounded-xl border bg-card p-5">
          <h3 className="font-medium">
            {needle ? "No matching projects" : "No archived projects"}
          </h3>
          <p className="text-sm text-muted-foreground">
            {needle
              ? "Try a project or chat title."
              : "Projects you archive will appear here."}
          </p>
        </div>
      ) : (
        <ul className="flex flex-col divide-y rounded-xl border bg-card">
          {archived.map((project) => {
            const own = (chats ?? []).filter(
              (chat) => chat.projectId === project.id,
            );
            return (
              <li
                key={project.id}
                data-archived-project={project.name}
                className="flex flex-col gap-3 p-4"
              >
                <div className="flex flex-wrap items-center gap-3">
                  <Folder
                    aria-hidden="true"
                    className="size-4 text-muted-foreground"
                  />
                  <div className="min-w-0 flex-1">
                    <strong className="font-medium [overflow-wrap:anywhere]">
                      {project.name}
                    </strong>
                    <p className="text-xs text-muted-foreground">
                      {own.length} {own.length === 1 ? "chat" : "chats"} ·
                      archived {dateText.format(project.archivedAt ?? 0)}
                    </p>
                  </div>
                  <Button
                    size="sm"
                    variant="outline"
                    aria-label={`Restore ${project.name}`}
                    disabled={busy !== undefined}
                    onClick={() => void restore(project)}
                  >
                    Restore
                  </Button>
                </div>
                <div className="flex flex-wrap gap-2">
                  {own.map((chat) => (
                    <Button
                      key={chat.id}
                      size="sm"
                      variant="secondary"
                      onClick={() => openChat(chat)}
                    >
                      <MessageSquare aria-hidden="true" />
                      {chatName(chat)}
                    </Button>
                  ))}
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => viewTasks(project)}
                  >
                    <ListTodo aria-hidden="true" />
                    View this project’s tasks
                  </Button>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
