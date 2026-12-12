import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import {
  Archive,
  Check,
  ChevronDown,
  ChevronRight,
  FoldVertical,
  Folder,
  FolderArchive,
  ListTodo,
  MessageSquare,
  MoreHorizontal,
  Pencil,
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
import { markerLabel } from "../chat-attention";
import { cn } from "../lib/utils";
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
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "../components/ui/dropdown-menu";
import {
  SidebarGroup,
  SidebarGroupAction,
  SidebarGroupLabel,
  SidebarMenu,
  SidebarMenuAction,
  SidebarMenuBadge,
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
const projectUnread = (chats: ChatSummary[], projectId: string) =>
  chats.reduce(
    (sum, chat) => sum + (chat.projectId === projectId ? chat.unread : 0),
    0,
  );
/** The shared message and attention marker for sidebar rows. */
export function UnreadCount({
  count,
  attention = false,
  className,
}: {
  count: number;
  attention?: boolean;
  className?: string;
}) {
  if (!count && !attention) return null;
  return (
    <span
      aria-label={markerLabel(count, attention)}
      data-unread={count || undefined}
      data-attention={attention || undefined}
      className={cn(
        "ml-auto inline-flex shrink-0 items-center justify-center rounded-full",
        count
          ? "h-5 min-w-5 px-1.5 text-[11px] font-semibold text-background tabular-nums"
          : "size-2",
        attention ? "bg-warning" : "bg-success",
        className,
      )}
    >
      {count ? (count > 99 ? "99+" : count) : null}
    </span>
  );
}

/** The selected agent's project folders and their chats, in the sidebar
 *  under the agents (system items stay at the top). */
export function SidebarProjects({
  agent,
  projects,
  chats,
  chatId,
  archivedOpen,
  attention,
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
  attention: ReadonlyMap<string, unknown> | undefined;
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
          const unread = expanded
            ? 0
            : own.reduce((sum, chat) => sum + chat.unread, 0);
          const pending = !expanded && own.some(({ id }) => attention?.has(id));
          const status = markerLabel(unread, pending);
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
                    className={status ? "pr-15" : undefined}
                    title={[project.name, status].filter(Boolean).join(" · ")}
                    aria-label={[`${project.name} project`, status]
                      .filter(Boolean)
                      .join(", ")}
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
                    {project.general && !status && (
                      <Pin
                        aria-label="Permanent project"
                        className="ml-auto size-3 opacity-60"
                      />
                    )}
                  </SidebarMenuButton>
                </CollapsibleTrigger>
                {status && (
                  <SidebarMenuBadge aria-hidden="true" className="right-8">
                    <UnreadCount count={unread} attention={pending} />
                  </SidebarMenuBadge>
                )}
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
                      own.map((chat) => {
                        const pending = attention?.has(chat.id) ?? false;
                        const status = markerLabel(chat.unread, pending);
                        return (
                          <SidebarMenuSubItem key={chat.id}>
                            <SidebarMenuSubButton
                              asChild
                              isActive={chat.id === chatId && !archivedOpen}
                            >
                              <Button
                                variant="ghost"
                                className="h-7 w-full justify-start px-2 font-normal"
                                title={[chatName(chat), status]
                                  .filter(Boolean)
                                  .join(" · ")}
                                aria-label={[chatName(chat), status]
                                  .filter(Boolean)
                                  .join(", ")}
                                aria-current={
                                  chat.id === chatId ? "page" : undefined
                                }
                                disabled={disabled}
                                onClick={() => openChat(chat)}
                              >
                                <MessageSquare aria-hidden="true" />
                                <span
                                  className={cn(
                                    "truncate",
                                    chat.unread > 0 && "font-semibold",
                                  )}
                                >
                                  {chatName(chat)}
                                </span>
                                <UnreadCount
                                  count={chat.unread}
                                  attention={pending}
                                />
                              </Button>
                            </SidebarMenuSubButton>
                          </SidebarMenuSubItem>
                        );
                      })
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

/**
 * The chat's project and title above the transcript, as switchers: pick a
 * project (its newest chat opens), or another chat of this project. The
 * chat menu also renames the chat. Works with the sidebar collapsed.
 */
export function ChatSwitcher({
  project,
  chat,
  projects,
  chats,
  disabled,
  openChat,
  openProject,
  newChat,
  rename,
  compact,
  status,
}: {
  project: Project;
  chat: ChatSummary;
  projects: Project[];
  chats: ChatSummary[];
  disabled: boolean;
  openChat(chat: ChatSummary): void;
  openProject(project: Project): void;
  newChat(): void;
  rename(): void;
  /** Compacts the chat in place; absent while it can't be compacted. */
  compact?(): void;
  /** Shown before New chat, e.g. how full the context is. */
  status?: ReactNode;
}) {
  const choices = projects.filter(
    (entry) => !entry.archivedAt || entry.id === project.id,
  );
  const own = chats.filter((entry) => entry.projectId === project.id);
  const elsewhere = chats.reduce(
    (sum, entry) => sum + (entry.projectId === project.id ? 0 : entry.unread),
    0,
  );
  return (
    <div className="flex w-full min-w-0 items-center gap-1 border-b px-3 py-2 text-sm">
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost"
            size="sm"
            className="min-w-0 shrink gap-1.5 px-2"
            disabled={disabled}
            aria-label={`Project: ${project.name}. Switch project`}
          >
            <Folder aria-hidden="true" className="text-muted-foreground" />
            <span className="truncate font-medium">{project.name}</span>
            {elsewhere > 0 && (
              <span
                aria-hidden="true"
                data-unread-elsewhere
                className="size-2 shrink-0 rounded-full bg-success"
              />
            )}
            <ChevronDown aria-hidden="true" className="opacity-60" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="max-h-80 w-64">
          <DropdownMenuLabel>Projects</DropdownMenuLabel>
          {choices.map((entry) => (
            <DropdownMenuItem
              key={entry.id}
              aria-current={entry.id === project.id ? "true" : undefined}
              onSelect={() => {
                if (entry.id !== project.id) openProject(entry);
              }}
            >
              <Folder aria-hidden="true" />
              <span className="truncate">{entry.name}</span>
              {entry.id === project.id ? (
                <Check aria-hidden="true" className="ml-auto" />
              ) : (
                <UnreadCount count={projectUnread(chats, entry.id)} />
              )}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
      {project.archivedAt !== null && <Badge variant="outline">Archived</Badge>}
      <span aria-hidden="true" className="text-muted-foreground">
        /
      </span>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost"
            size="sm"
            className="min-w-0 shrink gap-1.5 px-2 font-normal"
            disabled={disabled}
            data-chat-title={chat.id}
            aria-label={`Chat: ${chatName(chat)}. Switch chat`}
          >
            <MessageSquare
              aria-hidden="true"
              className="text-muted-foreground"
            />
            <span className="truncate">{chatName(chat)}</span>
            <ChevronDown aria-hidden="true" className="opacity-60" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="max-h-80 w-64">
          <DropdownMenuLabel>Chats in {project.name}</DropdownMenuLabel>
          {own.map((entry) => (
            <DropdownMenuItem
              key={entry.id}
              aria-current={entry.id === chat.id ? "true" : undefined}
              onSelect={() => {
                if (entry.id !== chat.id) openChat(entry);
              }}
            >
              <MessageSquare aria-hidden="true" />
              <span className="truncate">{chatName(entry)}</span>
              {entry.id === chat.id ? (
                <Check aria-hidden="true" className="ml-auto" />
              ) : (
                <UnreadCount count={entry.unread} />
              )}
            </DropdownMenuItem>
          ))}
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={rename}>
            <Pencil aria-hidden="true" />
            Rename chat…
          </DropdownMenuItem>
          <DropdownMenuItem disabled={!compact} onSelect={compact}>
            <FoldVertical aria-hidden="true" />
            Compact conversation
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <div className="ml-auto flex shrink-0 items-center gap-1">
        {status}
        <Button
          variant="ghost"
          size="sm"
          className="shrink-0"
          disabled={disabled || project.archivedAt !== null}
          aria-label={`New chat in ${project.name}`}
          onClick={newChat}
        >
          <Plus aria-hidden="true" />
          New chat
        </Button>
      </div>
    </div>
  );
}

export function RenameChatDialog({
  agent,
  chat,
  close,
}: {
  agent: ChatAgent;
  chat: ChatSummary;
  close(): void;
}) {
  const [title, setTitle] = useState(chat.title);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!title.trim()) return;
    setBusy(true);
    try {
      await work({
        kind: "chatRename",
        agentId: agent.id,
        chatId: chat.id,
        title,
      });
      close();
    } catch (failure) {
      setError(errorText(failure));
      setBusy(false);
    }
  }
  return (
    <Modal title="Rename chat" close={close}>
      <form className="flex flex-col gap-3" onSubmit={(e) => void submit(e)}>
        <Field label="Chat title">
          {(id) => (
            <Input
              id={id}
              data-autofocus
              required
              maxLength={120}
              value={title}
              onChange={(event) => setTitle(event.currentTarget.value)}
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
          <Button type="submit" disabled={busy || !title.trim()}>
            Rename
          </Button>
        </div>
      </form>
    </Modal>
  );
}

/** The Projects tab: the agent's active projects and their chats. */
export function ProjectsOverview({
  agent,
  projects,
  chats,
  chatId,
  disabled,
  openChat,
  newChat,
  newProject,
  viewTasks,
  archiveProject,
  openArchived,
}: {
  agent: ChatAgent;
  projects: Project[] | undefined;
  chats: ChatSummary[] | undefined;
  chatId?: string;
  disabled: boolean;
  openChat(chat: ChatSummary): void;
  newChat(projectId: string): void;
  newProject(): void;
  viewTasks(project: Project): void;
  archiveProject(project: Project): void;
  openArchived(): void;
}) {
  const active = (projects ?? []).filter((project) => !project.archivedAt);
  return (
    <div className="flex flex-col gap-4 px-6 py-5 max-[900px]:px-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="flex flex-col gap-1">
          <h2 className="text-lg">Projects</h2>
          <p className="text-sm text-muted-foreground">
            {agent.name}’s projects and their chats. Open a chat beside this
            page.
          </p>
        </div>
        <div className="flex gap-2">
          <Button
            size="sm"
            variant="ghost"
            disabled={disabled}
            onClick={openArchived}
          >
            <FolderArchive aria-hidden="true" />
            Archived projects
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={disabled}
            onClick={newProject}
          >
            <Plus aria-hidden="true" />
            New project
          </Button>
        </div>
      </div>
      {!projects || !chats ? (
        <p role="status" className="text-sm text-muted-foreground">
          Loading projects…
        </p>
      ) : (
        <ul
          aria-label={`${agent.name}’s active projects`}
          className="flex flex-col gap-3"
        >
          {active.map((project) => {
            const own = chats.filter((chat) => chat.projectId === project.id);
            return (
              <li
                key={project.id}
                data-overview-project={project.name}
                className="flex flex-col gap-2 rounded-xl border bg-card p-4"
              >
                <div className="flex flex-wrap items-center gap-2">
                  <Folder
                    aria-hidden="true"
                    className="size-4 text-muted-foreground"
                  />
                  <h3 className="min-w-0 flex-1 font-medium [overflow-wrap:anywhere]">
                    {project.name}
                    {project.general && (
                      <Pin
                        aria-label="Permanent project"
                        className="ml-1.5 inline size-3 opacity-60"
                      />
                    )}
                  </h3>
                  <UnreadCount
                    className="ml-0"
                    count={projectUnread(chats, project.id)}
                  />
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={disabled}
                    aria-label={`New chat in ${project.name}`}
                    onClick={() => newChat(project.id)}
                  >
                    <Plus aria-hidden="true" />
                    New chat
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    aria-label={`View ${project.name} tasks`}
                    onClick={() => viewTasks(project)}
                  >
                    <ListTodo aria-hidden="true" />
                    Tasks
                  </Button>
                  {!project.general && (
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={disabled}
                      aria-label={`Archive ${project.name}`}
                      onClick={() => archiveProject(project)}
                    >
                      <Archive aria-hidden="true" />
                    </Button>
                  )}
                </div>
                {own.length ? (
                  <ul className="flex flex-col">
                    {own.map((chat) => (
                      <li key={chat.id}>
                        <Button
                          variant="ghost"
                          size="sm"
                          className="w-full justify-start font-normal"
                          aria-current={chat.id === chatId ? "page" : undefined}
                          disabled={disabled}
                          onClick={() => openChat(chat)}
                        >
                          <MessageSquare aria-hidden="true" />
                          <span className="truncate">{chatName(chat)}</span>
                          <span className="ml-auto shrink-0 text-xs text-muted-foreground tabular-nums">
                            {dateText.format(chat.lastAt)}
                          </span>
                          <UnreadCount className="ml-0" count={chat.unread} />
                        </Button>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-xs text-muted-foreground">No chats yet</p>
                )}
              </li>
            );
          })}
        </ul>
      )}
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
