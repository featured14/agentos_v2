import { RuntimeUpdates, useRuntimeInstalls } from "./runtime-updates";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { Bot, TriangleAlert } from "lucide-react";
import { AnimatePresence, MotionConfig, motion } from "motion/react";
import { createRoot } from "react-dom/client";
import { connectedAccounts, type RuntimeState } from "../shared/runtimes";
import type { InboxItem } from "../shared/notifications";
import { useChatAttention } from "./chat-attention";
import {
  NotificationsPage,
  StorageHealthNotice,
  MemoryHealthNotice,
  useInbox,
} from "./notifications";
import { useUsage } from "./usage/data";
import { usageAccounts } from "./usage/accounts";
import { UsageSection } from "./usage/usage-page";
import { runtimeStateSource } from "./runtime-state";
import { SettingsPage } from "./settings-page";
import { SystemPage, type SystemSection } from "./system-page";
import type {
  AgentEdit,
  ChatAgent,
  Shell,
  StartupStatus,
} from "../shared/shell";
import { SidebarInset, SidebarProvider } from "./components/ui/sidebar";
import { ChatLayout, type AgentTab } from "./chat-layout";
import { MemoryPage, type MemoryTab } from "./memory/memory-page";
import { AgentMemory, type AgentMemoryTab } from "./memory/agent-memory";
import { ChatSession } from "./chat-panel";
import { ContextMeter } from "./context-meter";
import { useChatStore } from "./use-chat";
import { startTheme } from "./theme/controller";
import { AppSidebar } from "./app-sidebar";
import { Splash } from "./splash";
import { Button } from "./ui/controls";
import { EmptyState, Notice } from "./ui/feedback";
import { AgentsGrid, type Morph } from "./agents-grid";
import { agentAvatars } from "./avatar-asset";
import { AgentDialog, DialogHeader } from "./agent-dialog";
import { Wizard } from "./wizard";
import { DeleteAgent } from "./delete-agent";
import { trackHover } from "./lib/track-hover";
import {
  useWindowActive,
  windowActive as isWindowActive,
} from "./lib/window-active";
import { playSound } from "./sound-catalogue";
import { createMessageChime } from "./message-chime-trigger";
import {
  fade,
  layer,
  Presence,
  rise,
  Reveal,
  stack,
  transition,
} from "./lib/motion";
import { cn } from "./lib/utils";
import { useUnreadAgents, useWorkspace, work } from "./work/api";
import { TasksView, type TasksPreset } from "./work/tasks-view";
import { ScheduleView, type ScheduleRoute } from "./schedule/schedule-view";
import {
  ArchiveProjectDialog,
  ArchivedProjects,
  ChatSwitcher,
  NewProjectDialog,
  ProjectsOverview,
  RenameChatDialog,
  SidebarProjects,
} from "./work/projects";
import type { ChatSummary, Project } from "../shared/tasks";

declare global {
  interface Window {
    shell: Shell;
  }
}

function App() {
  useEffect(trackHover, []);
  const [boot, setBoot] = useState(true);
  const [status, setStatus] = useState<StartupStatus>();
  const [checkError, setCheckError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [limited, setLimited] = useState(false);
  const [agents, setAgents] = useState<ChatAgent[]>([]);
  const [listStatus, setListStatus] = useState<"loading" | "ready" | "error">(
    "loading",
  );
  const [screen, setScreen] = useState<
    | "control-center"
    | "agents"
    | "settings"
    | "memory"
    | "notifications"
    | "system"
    | ChatAgent
  >("control-center");
  const usage = useUsage(!boot);
  const [systemSection, setSystemSection] = useState<SystemSection>("Updates");
  // Where the Memory views are: the global page's tab and turn, and the
  // agent page's tab, its Memory tab and turn, and a reply to reveal.
  const [memoryTab, setMemoryTab] = useState<MemoryTab>("memories");
  const [memoryTurn, setMemoryTurn] = useState<string>();
  const [agentTab, setAgentTab] = useState<AgentTab>("projects");
  const [agentMemoryTab, setAgentMemoryTab] =
    useState<AgentMemoryTab>("memories");
  const [agentMemoryTurn, setAgentMemoryTurn] = useState<string>();
  const [reveal, setReveal] = useState<{
    turnId: string;
    nonce: number;
    reviewId?: string;
  }>();
  const inbox = useInbox(!boot);
  const [notificationDetail, setNotificationDetail] = useState<InboxItem>();
  const attention = useChatAttention(!boot);
  const [inboxFilter, setInboxFilter] = useState("all");
  const [inboxSelection, setInboxSelection] = useState<number>();
  const [inboxError, setInboxError] = useState<string>();
  const [sourceVisit, setSourceVisit] = useState<{
    id: number;
    runId?: string;
    chatId?: string;
    located?: boolean;
    openedAt?: number;
  }>();
  const inboxOpen = useRef(0);
  const [working, setWorking] = useState(false);
  const agent = typeof screen === "object" ? screen : undefined;
  // The add or edit wizard opens as a dialog over the Agents view.
  const [dialog, setDialog] = useState<
    { kind: "add" } | { kind: "edit"; id: string }
  >();
  const [dirty, setDirty] = useState(false);
  const editId = dialog?.kind === "edit" ? dialog.id : undefined;
  const [editResult, setEditResult] = useState<{
    id: string;
    form: AgentEdit | null;
  }>();
  useEffect(() => {
    if (!editId) return;
    let live = true;
    void window.shell.agentEdit(editId).then(
      (form) => {
        if (live) setEditResult({ id: editId, form });
      },
      () => {
        if (live) setEditResult({ id: editId, form: null });
      },
    );
    return () => {
      live = false;
    };
  }, [editId]);
  // The agent's projects and chats, and the chat shown for each agent.
  const workspace = useWorkspace(agent?.id);
  const [focusChatTitle, setFocusChatTitle] = useState<string>();
  const [chatByAgent, setChatByAgent] = useState<Record<string, string>>({});
  const chatId = agent ? chatByAgent[agent.id] : undefined;
  const currentChat = workspace.chats?.find((entry) => entry.id === chatId);
  const currentProject = workspace.projects?.find(
    (project) => project.id === currentChat?.projectId,
  );
  const selectChat = useCallback((agentId: string, id: string | undefined) => {
    setChatByAgent((current) => {
      const next = { ...current };
      if (id) next[agentId] = id;
      else delete next[agentId];
      return next;
    });
  }, []);
  const creatingChat = useRef(false);
  // Opens the newest chat of an active project, or starts the agent's first
  // chat in General.
  useEffect(() => {
    if (!agent || !workspace.projects || !workspace.chats) return;
    if (chatId && workspace.chats.some((entry) => entry.id === chatId)) return;
    const active = new Set(
      workspace.projects
        .filter((project) => !project.archivedAt)
        .map((project) => project.id),
    );
    const newest = workspace.chats.find((entry) => active.has(entry.projectId));
    if (newest) {
      selectChat(agent.id, newest.id);
      return;
    }
    const general = workspace.projects.find((project) => project.general);
    if (!general || creatingChat.current) return;
    creatingChat.current = true;
    const agentId = agent.id;
    void work({ kind: "chatCreate", agentId, projectId: general.id })
      .then(async (created) => {
        await workspace.reload();
        selectChat(agentId, created.id);
      })
      .catch(() => undefined)
      .finally(() => {
        creatingChat.current = false;
      });
  }, [agent?.id, workspace.projects, workspace.chats, chatId]);
  const chatStore = useChatStore();
  // The chat on screen marks its replies seen, only while the window is
  // focused and visible: replies that arrive while the user is in another
  // app stay unread until they come back.
  const unseen = currentChat?.unread ?? 0;
  const windowActive = useWindowActive();
  useEffect(() => {
    if (!agent || !currentChat || !unseen || !windowActive) return;
    if (sourceVisit && !sourceVisit.chatId) return;
    const after =
      sourceVisit?.chatId === currentChat.id ? sourceVisit.openedAt : undefined;
    void work({
      kind: "chatRead",
      agentId: agent.id,
      chatId: currentChat.id,
      ...(after !== undefined && { after }),
    }).catch(() => undefined);
  }, [agent?.id, currentChat, unseen, windowActive, sourceVisit]);
  // A chat left without a message is removed (the kernel keeps any chat
  // with a message, a running turn, or the agent's only chat).
  const shownChat = useRef<{ agentId: string; chatId: string }>(undefined);
  useEffect(() => {
    const previous = shownChat.current;
    shownChat.current =
      agent && chatId ? { agentId: agent.id, chatId } : undefined;
    if (!previous || previous.chatId === chatId) return;
    if (chatStore.started(previous.chatId)) return;
    void work({ kind: "chatDiscard", ...previous }).catch(() => undefined);
  }, [agent?.id, chatId]);
  const unreadAgents = useUnreadAgents(agents.map((entry) => entry.id));
  const openChatId = useRef(chatId);
  openChatId.current = chatId;
  useEffect(() => {
    const chime = createMessageChime({
      getSound: async () => {
        const { messageEnabled, messageSound } = await window.shell.inbox({
          kind: "sounds",
        });
        return messageEnabled ? messageSound : undefined;
      },
      play: playSound,
      focusedChat: () => (isWindowActive() ? openChatId.current : undefined),
      isUnread: (agentId, id) => window.shell.chatUnread(agentId, id),
    });
    return window.shell.onChatEvent((event) => {
      void chime(event).catch(() => undefined);
    });
  }, []);
  const [renaming, setRenaming] = useState<ChatSummary>();
  const [tasksPreset, setTasksPreset] = useState<TasksPreset>();
  // Where each agent's Schedule tab is: never another agent's schedule.
  const [scheduleRoutes, setScheduleRoutes] = useState<
    Record<string, ScheduleRoute>
  >({});
  const scheduleRoute: ScheduleRoute = (agent && scheduleRoutes[agent.id]) || {
    view: "upcoming",
  };
  const setScheduleRoute = (route: ScheduleRoute) => {
    if (agent)
      setScheduleRoutes((current) => ({ ...current, [agent.id]: route }));
  };
  /** Opens one of the agent's schedules in its Schedule tab. */
  function openSchedule(scheduleId: string) {
    setScheduleRoute({ view: "detail", scheduleId, from: "upcoming" });
    setAgentTab("schedule");
  }
  const [projectDialog, setProjectDialog] = useState<
    { kind: "new" } | { kind: "archive"; project: Project }
  >();
  const newChat = useCallback(
    async (projectId: string) => {
      if (!agent) return;
      const agentId = agent.id;
      try {
        const created = await work({ kind: "chatCreate", agentId, projectId });
        await workspace.reload();
        selectChat(agentId, created.id);
      } catch {
        // The sidebar stays as it was; the project may have been archived.
        void workspace.reload();
      }
    },
    [agent?.id, workspace.reload, selectChat],
  );
  const viewTasks = useCallback((project: Project) => {
    setTasksPreset((current) => ({
      view: project.archivedAt ? "archive" : "board",
      projectId: project.id,
      nonce: (current?.nonce ?? 0) + 1,
    }));
    setAgentTab("tasks");
  }, []);
  const openChat = useCallback(
    (id: string, fromSidebar = false) => {
      if (!agent) return;
      setSourceVisit(undefined);
      selectChat(agent.id, id);
      const pending = attention?.chats.get(id);
      setReveal(pending && { ...pending, nonce: Date.now() });
      setFocusChatTitle(fromSidebar && !pending ? id : undefined);
    },
    [agent?.id, selectChat, attention?.chats],
  );
  useEffect(() => {
    if (!focusChatTitle || focusChatTitle !== currentChat?.id) return;
    document
      .querySelector<HTMLElement>(
        `[data-chat-title="${CSS.escape(focusChatTitle)}"]`,
      )
      ?.focus({ preventScroll: true });
    setFocusChatTitle(undefined);
  }, [focusChatTitle, currentChat?.id]);
  /** Opens the project's newest chat, or starts its first one. */
  function openProject(project: Project) {
    const newest = workspace.chats?.find(
      (entry) => entry.projectId === project.id,
    );
    if (newest) openChat(newest.id);
    else void newChat(project.id);
  }
  const [smallWindow, setSmallWindow] = useState(
    () => matchMedia("(width < 800px)").matches,
  );
  useEffect(() => {
    const query = matchMedia("(width < 800px)");
    const update = () => setSmallWindow(query.matches);
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);
  // The dialog morphs out of the card that shares its layoutId and back into
  // it. Once it creates an agent, it lands in the new card instead: that card
  // mounts with the add card's layoutId (Motion animates it from the dialog),
  // and a fresh add card with a new layoutId takes the last place.
  const [addRound, setAddRound] = useState(0);
  const [landed, setLanded] = useState<Record<string, string>>({});
  const [lastMorph, setLastMorph] = useState<string>();
  const addLayoutId = `agent-add-${addRound}`;
  const layoutIdOf = (id: string) =>
    id === "add" ? addLayoutId : (landed[id] ?? `agent-${id}`);
  const morph = (id: string): Morph => ({
    layoutId: layoutIdOf(id),
    active: layoutIdOf(id) === lastMorph,
    landed: id in landed,
  });
  // Where focus returns once the dialog closes: the button that opened it,
  // or the Chat button of the agent it created.
  const returnFocus = useRef<HTMLElement | null>(null);
  const [focusAgent, setFocusAgent] = useState<string>();
  function openDialog(next: { kind: "add" } | { kind: "edit"; id: string }) {
    returnFocus.current =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    setFocusAgent(undefined);
    setLastMorph(layoutIdOf(next.kind === "add" ? "add" : next.id));
    setDirty(false);
    setEditResult(undefined);
    setDialog(next);
  }
  function closeDialog() {
    setDialog(undefined);
    setDirty(false);
    setEditResult(undefined);
  }
  useEffect(() => {
    if (dialog) return;
    const target = focusAgent
      ? document.querySelector<HTMLElement>(
          `[data-agent-id="${focusAgent}"] [data-chat]`,
        )
      : returnFocus.current;
    returnFocus.current = null;
    if (target?.isConnected) target.focus({ preventScroll: true });
  }, [dialog, focusAgent]);
  // Deleting an agent asks first. From the edit dialog, the dialog closes
  // (back into the card) before the card leaves and the others glide over.
  const [removal, setRemoval] = useState<{
    agent: ChatAgent;
    from: "card" | "dialog";
  }>();
  const removeAfterDialog = useRef<string>(undefined);
  // Cancel returns focus to the control that asked, once the app behind the
  // confirmation is no longer inert.
  const removalFocus = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (removal) return;
    removalFocus.current?.focus({ preventScroll: true });
    removalFocus.current = null;
  }, [removal]);
  const [removalWarning, setRemovalWarning] = useState<string>();
  const agentList = useRef(agents);
  agentList.current = agents;
  function removeAgent(id: string) {
    const list = agentList.current;
    const index = list.findIndex((entry) => entry.id === id);
    const next = list[index + 1] ?? list[index - 1];
    setAgents(list.filter((entry) => entry.id !== id));
    void inbox.reload();
    // Freed once the card has animated out: until then it shows the image.
    setTimeout(() => agentAvatars.forget(id), 1000);
    // Focus moves to the neighbouring card, or to Add agent.
    requestAnimationFrame(() =>
      document
        .querySelector<HTMLElement>(
          next
            ? `[data-agent-id="${next.id}"] [data-chat]`
            : "[data-add-agent]",
        )
        ?.focus({ preventScroll: true }),
    );
  }
  const openSettings = useCallback(() => {
    inboxOpen.current++;
    setSourceVisit(undefined);
    chatStore.clearUnavailable(chatId);
    setScreen("settings");
  }, [chatStore, chatId]);
  const clearReveal = useCallback(() => setReveal(undefined), []);
  const showReply = (turnId: string) =>
    setReveal({ turnId, nonce: (reveal?.nonce ?? 0) + 1 });
  /** Shows a reply in the chat it belongs to. */
  async function revealTurn(agentId: string, turnId: string) {
    const owner = await work({ kind: "turnChat", agentId, turnId }).catch(
      () => null,
    );
    if (owner) selectChat(agentId, owner);
    showReply(turnId);
  }
  function openAgentReply(agentId: string, turnId: string) {
    const target = agents.find((entry) => entry.id === agentId);
    if (!target) return;
    setScreen(target);
    void revealTurn(agentId, turnId);
  }

  const openInbox = useCallback(() => {
    inboxOpen.current++;
    setSourceVisit(undefined);
    setInboxError(undefined);
    setScreen("notifications");
  }, []);

  const leaveNotification = useCallback(
    (target: "control-center" | "agents" | "memory" | "system" | ChatAgent) => {
      inboxOpen.current++;
      setSourceVisit(undefined);
      setReveal(undefined);
      setScreen(target);
    },
    [],
  );

  const openSystem = useCallback(
    (section: SystemSection) => {
      setSystemSection(section);
      leaveNotification("system");
    },
    [leaveNotification],
  );

  const sourceUnavailable = useCallback((id: number) => {
    setInboxSelection(id);
    setSourceVisit(undefined);
    setInboxError("This notification’s source is unavailable.");
    setScreen("notifications");
  }, []);

  const sourceLocated = useCallback((id: number) => {
    setSourceVisit((visit) =>
      visit?.id === id ? { ...visit, located: true } : visit,
    );
    void window.shell.inbox({ kind: "read", id }).catch(() => undefined);
  }, []);

  async function openNotification(id: number) {
    const current = ++inboxOpen.current;
    setInboxSelection(id);
    setInboxError(undefined);
    try {
      const detail = await window.shell.inbox({ kind: "detail", id });
      const source = detail?.source;
      if (current !== inboxOpen.current) return;
      setNotificationDetail(detail ?? undefined);
      if (!source) return sourceUnavailable(id);
      if (source.kind === "update") {
        setSourceVisit({ id });
        setSystemSection("Updates");
        setScreen("system");
        return;
      }
      const target = agents.find((entry) => entry.id === source.agentId);
      if (!target) return sourceUnavailable(id);
      if (source.kind === "delivery") {
        const result = await window.shell.schedule({
          kind: "get",
          agentId: source.agentId,
          scheduleId: source.scheduleId,
        });
        if (current !== inboxOpen.current) return;
        if (!result.ok || !result.value) return sourceUnavailable(id);
        setScheduleRoutes((routes) => ({
          ...routes,
          [source.agentId]: {
            view: "detail",
            scheduleId: source.scheduleId,
            from: "upcoming",
          },
        }));
        setAgentTab("schedule");
        setSourceVisit({ id });
        setScreen(target);
        return;
      }
      await chatStore.refreshCachedHistory(target.id, source.chatId);
      if (current !== inboxOpen.current) return;
      setReveal(undefined);
      setSourceVisit({
        id,
        chatId: source.chatId,
        runId: source.runId,
        openedAt: Date.now(),
      });
      selectChat(target.id, source.chatId);
      setScreen(target);
    } catch {
      if (current === inboxOpen.current) sourceUnavailable(id);
    }
  }

  useEffect(() => {
    if (sourceVisit && !sourceVisit.chatId && !sourceVisit.located)
      sourceLocated(sourceVisit.id);
  }, [sourceVisit, sourceLocated]);

  useEffect(() => {
    if (!boot) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        const next = await window.shell.checks();
        if (!live) return;
        setStatus(next);
        if (
          !next.checks.length ||
          next.checks.some(({ state }) => state === "pending")
        ) {
          timer = setTimeout(() => void poll(), 100);
        } else if (next.checks.every(({ state }) => state !== "fail")) {
          timer = setTimeout(() => {
            setLimited(false);
            setBoot(false);
          }, 750);
        }
      } catch {
        if (live) setCheckError(true);
      }
    }
    void poll();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [boot, attempt]);

  useEffect(() => {
    if (boot) return;
    let live = true;
    void window.shell.agents().then(
      (entries) => {
        if (live) {
          setAgents(entries);
          setListStatus("ready");
        }
      },
      () => {
        if (live) setListStatus("error");
      },
    );
    return () => {
      live = false;
    };
  }, [boot]);

  const [runtimeSource] = useState(() => runtimeStateSource(window.shell));
  const runtimeState = useSyncExternalStore(
    runtimeSource.subscribe,
    runtimeSource.get,
  );
  const loadRuntimes = runtimeSource.refresh;
  useEffect(() => {
    if (!boot) return runtimeSource.connect();
  }, [boot, runtimeSource]);
  const refreshInstalledRuntimes = useCallback(() => {
    void loadRuntimes();
  }, [loadRuntimes]);
  const installs = useRuntimeInstalls(refreshInstalledRuntimes);
  const accounts = useMemo(
    () => usageAccounts(runtimeState?.accounts ?? [], usage.history),
    [runtimeState?.accounts, usage.history],
  );
  const [setupContinued, setSetupContinued] = useState(false);

  async function retry() {
    setStatus(undefined);
    setCheckError(false);
    setListStatus("loading");
    try {
      await window.shell.retry();
      setAttempt((id) => id + 1);
    } catch {
      setCheckError(true);
    }
    setBoot(true);
  }

  // One key per main view: the old view fades out while the new one fades in
  // over it, in the same grid cell. Each visit gets its own key, so coming back to a view that is
  // still fading out mounts it afresh instead of reviving the old one.
  const view = agent ? `agent:${agent.id}` : screen;
  const [visit, setVisit] = useState({ view, count: 0 });
  if (visit.view !== view) {
    setVisit({ view, count: visit.count + 1 });
    // The grid mounts afresh on the next visit: every card enters as usual.
    setLanded({});
    setFocusAgent(undefined);
  }

  const navigation = useMemo(
    () => ({
      controlCenter: () => leaveNotification("control-center"),
      memory: () => leaveNotification("memory"),
      agents: () => leaveNotification("agents"),
      system: () => openSystem("Updates"),
      usage: () => openSystem("Usage"),
    }),
    [leaveNotification, openSystem],
  );
  const sidebarProjects = useMemo(
    () =>
      agent &&
      workspace.projects &&
      workspace.chats && (
        <SidebarProjects
          key={agent.id}
          agent={agent}
          projects={workspace.projects}
          chats={workspace.chats}
          chatId={chatId}
          archivedOpen={agentTab === "archived"}
          attention={attention?.chats}
          disabled={working}
          openChat={(entry) => openChat(entry.id, true)}
          newChat={(projectId) => void newChat(projectId)}
          newProject={() => setProjectDialog({ kind: "new" })}
          viewTasks={viewTasks}
          archiveProject={(project) =>
            setProjectDialog({ kind: "archive", project })
          }
          openArchived={() => setAgentTab("archived")}
        />
      ),
    [
      agent,
      workspace.projects,
      workspace.chats,
      chatId,
      agentTab,
      attention?.chats,
      working,
      openChat,
      newChat,
      viewTasks,
    ],
  );

  if (boot)
    return (
      <Splash
        status={status}
        error={checkError}
        retry={() => void retry()}
        proceed={() => {
          setLimited(true);
          setBoot(false);
        }}
      />
    );

  if (
    installs?.claude.setupRequired &&
    installs.codex.setupRequired &&
    !setupContinued
  ) {
    return (
      <main className="grid min-h-svh place-items-center overflow-auto p-6">
        <div className="w-full max-w-2xl">
          <RuntimeUpdates
            installs={installs}
            setup
            continueSetup={() => setSetupContinued(true)}
          />
        </div>
      </main>
    );
  }
  const readyAccount = connectedAccounts(runtimeState).length > 0;
  const settings = screen === "settings";
  const systemNotices = inbox.data?.items.filter(
    (item) => item.source.kind === "update" && !item.source.runtime,
  );
  const systemUpdate =
    (notificationDetail &&
    notificationDetail.id === sourceVisit?.id &&
    notificationDetail.source.kind === "update" &&
    !notificationDetail.source.runtime
      ? notificationDetail
      : undefined) ??
    systemNotices?.find(({ id }) => id === sourceVisit?.id) ??
    systemNotices?.[0];
  const backToInbox = sourceVisit && (
    <Button variant="outline" size="sm" onClick={openInbox}>
      Back to Notifications
    </Button>
  );
  const form = editResult?.id === editId ? editResult?.form : undefined;
  const blocked =
    limited || listStatus !== "ready"
      ? "Resolve startup or registry failures before activating."
      : undefined;
  return (
    <SidebarProvider
      className="h-svh"
      defaultOpen={!agent || !smallWindow}
      // The dialogs are modal: everything behind them is out of reach.
      inert={!!dialog || !!removal}
    >
      <AppSidebar
        agents={agents}
        accounts={accounts}
        usage={usage}
        showControlCenter={navigation.controlCenter}
        controlCenterOpen={screen === "control-center"}
        selected={agent?.id}
        limited={limited}
        working={working}
        unread={unreadAgents}
        attention={attention?.agents}
        notificationsOpen={screen === "notifications"}
        notificationCount={inbox.unread}
        showNotifications={openInbox}
        systemOpen={screen === "system"}
        showSystem={navigation.system}
        showUsage={navigation.usage}
        settingsOpen={settings}
        showSettings={openSettings}
        memoryOpen={screen === "memory"}
        showMemory={navigation.memory}
        showAgents={navigation.agents}
        openAgent={leaveNotification}
        projects={sidebarProjects}
      />
      <div
        className={cn(
          stack,
          "min-h-0 min-w-0 flex-1 grid-rows-[auto_minmax(0,1fr)]",
        )}
      >
        <div>
          <StorageHealthNotice inbox={inbox} />
          <MemoryHealthNotice />
        </div>
        <AnimatePresence initial={false}>
          <Presence
            key={`${view}#${visit.count}`}
            data-view={view}
            className={cn("flex min-h-0 min-w-0", "[grid-area:2/1]")}
            {...rise}
          >
            {agent ? (
              <ChatLayout
                agent={agent}
                tab={agentTab}
                setTab={setAgentTab}
                projects={
                  <ProjectsOverview
                    key={agent.id}
                    agent={agent}
                    projects={workspace.projects}
                    chats={workspace.chats}
                    chatId={chatId}
                    disabled={working}
                    openChat={(entry) => openChat(entry.id)}
                    newChat={(projectId) => void newChat(projectId)}
                    newProject={() => setProjectDialog({ kind: "new" })}
                    viewTasks={viewTasks}
                    archiveProject={(project) =>
                      setProjectDialog({ kind: "archive", project })
                    }
                    openArchived={() => setAgentTab("archived")}
                  />
                }
                tasks={
                  <TasksView
                    key={agent.id}
                    agent={agent}
                    projects={workspace.projects}
                    preset={tasksPreset}
                    openChat={openChat}
                  />
                }
                schedule={
                  <ScheduleView
                    key={agent.id}
                    agent={agent}
                    projects={workspace.projects}
                    chats={workspace.chats}
                    route={scheduleRoute}
                    setRoute={setScheduleRoute}
                    openChat={openChat}
                  />
                }
                archived={
                  <ArchivedProjects
                    key={agent.id}
                    agent={agent}
                    projects={workspace.projects}
                    chats={workspace.chats}
                    openChat={(entry) => openChat(entry.id)}
                    viewTasks={viewTasks}
                    restored={() => void workspace.reload()}
                  />
                }
                memory={
                  <AgentMemory
                    key={agent.id}
                    agent={agent}
                    tab={agentMemoryTab}
                    setTab={setAgentMemoryTab}
                    turn={agentMemoryTurn}
                    setTurn={setAgentMemoryTurn}
                    viewReply={(turnId) => void revealTurn(agent.id, turnId)}
                  />
                }
                overview={
                  <div className="flex flex-col gap-4 px-6 py-5 max-[900px]:px-4">
                    <h2 className="text-lg">About {agent.name}</h2>
                    <section className="flex flex-col gap-2 rounded-xl border bg-card p-5">
                      <h3 className="text-base">Memory</h3>
                      <p className="text-sm text-muted-foreground">
                        Inspect {agent.name}’s private store and see what it
                        recalled beside the chat.
                      </p>
                      <Button
                        variant="outline"
                        size="sm"
                        className="w-fit"
                        onClick={() => setAgentTab("memory")}
                      >
                        Open Memory
                      </Button>
                    </section>
                  </div>
                }
              >
                <ChatSession
                  key={`${agent.id}:${chatId ?? ""}`}
                  agent={agent}
                  store={chatStore}
                  chatId={chatId}
                  openSchedule={openSchedule}
                  notification={
                    sourceVisit?.runId &&
                    sourceVisit.chatId === chatId &&
                    !sourceVisit.located
                      ? { id: sourceVisit.id, runId: sourceVisit.runId }
                      : undefined
                  }
                  notificationLocated={sourceLocated}
                  notificationUnavailable={sourceUnavailable}
                  header={(chat) => (
                    <>
                      {backToInbox && (
                        <div className="px-3 py-2">{backToInbox}</div>
                      )}
                      {currentChat &&
                        currentProject &&
                        workspace.projects &&
                        workspace.chats && (
                          <ChatSwitcher
                            project={currentProject}
                            chat={currentChat}
                            projects={workspace.projects}
                            chats={workspace.chats}
                            disabled={working}
                            openChat={(entry) => openChat(entry.id)}
                            openProject={openProject}
                            newChat={() => void newChat(currentProject.id)}
                            rename={() => setRenaming(currentChat)}
                            compact={
                              chat.turns.length &&
                              !chat.compacting &&
                              !chat.turns.some(
                                (turn) => turn.state === "streaming",
                              ) &&
                              !currentProject.archivedAt
                                ? () => void chat.compact()
                                : undefined
                            }
                            status={
                              chat.context && (
                                <ContextMeter usage={chat.context} />
                              )
                            }
                          />
                        )}
                    </>
                  )}
                  locked={
                    currentProject?.archivedAt ? (
                      <Notice icon={<TriangleAlert />}>
                        <p className="font-semibold">Archived project</p>
                        <p className="text-xs text-muted-foreground">
                          Read this chat, or restore {currentProject.name} to
                          continue.
                        </p>
                        <Button
                          className="mt-2"
                          size="sm"
                          variant="outline"
                          onClick={() => setAgentTab("archived")}
                        >
                          Go to archived projects
                        </Button>
                      </Notice>
                    ) : undefined
                  }
                  openSettings={openSettings}
                  reveal={reveal}
                  revealed={clearReveal}
                  openRecall={(turnId) => {
                    setAgentMemoryTab("recalls");
                    setAgentMemoryTurn(turnId);
                    setAgentTab("memory");
                  }}
                />
              </ChatLayout>
            ) : screen === "control-center" ? (
              <SidebarInset className="min-w-0 overflow-hidden">
                <header className="flex min-h-[70px] shrink-0 items-center border-b px-8 py-3 max-[900px]:px-4">
                  <h1>Control Center</h1>
                </header>
                <p className="px-8 py-6 text-sm text-muted-foreground max-[900px]:px-4">
                  Nothing to show yet.
                </p>
              </SidebarInset>
            ) : screen === "notifications" ? (
              <SidebarInset className="min-w-0 overflow-hidden">
                <NotificationsPage
                  inbox={inbox}
                  filter={inboxFilter}
                  setFilter={setInboxFilter}
                  selected={inboxSelection}
                  error={inboxError}
                  open={(id) => void openNotification(id)}
                />
              </SidebarInset>
            ) : screen === "system" ? (
              <SidebarInset className="min-w-0 overflow-hidden">
                <SystemPage
                  section={systemSection}
                  onSelect={setSystemSection}
                  actions={backToInbox}
                  updates={systemUpdate?.preview ?? "No update notices."}
                  runtimes={installs && <RuntimeUpdates installs={installs} />}
                  usage={<UsageSection accounts={accounts} usage={usage} />}
                />
              </SidebarInset>
            ) : screen === "memory" ? (
              <SidebarInset className="min-w-0 overflow-hidden">
                <MemoryPage
                  tab={memoryTab}
                  setTab={setMemoryTab}
                  turn={memoryTurn}
                  setTurn={setMemoryTurn}
                  openAgentReply={openAgentReply}
                />
              </SidebarInset>
            ) : (
              <SidebarInset className="min-w-0 overflow-hidden">
                <header className="flex min-h-[70px] shrink-0 flex-wrap items-center justify-between gap-3 border-b px-8 py-3 max-[900px]:px-4">
                  <div className="flex min-w-0 flex-col gap-1">
                    <h1>{settings ? "Settings" : "Agents"}</h1>
                    <p className="small muted">
                      {settings
                        ? "Manage this installation."
                        : "Create and open local chat agents."}
                    </p>
                  </div>
                </header>
                {settings ? (
                  <SettingsPage state={runtimeState} load={loadRuntimes} />
                ) : (
                  <div className="work-body">
                    <Reveal show={limited || listStatus === "error"}>
                      <div className="m-4">
                        <Notice icon={<TriangleAlert />} tone="warning" alert>
                          <div className="flex flex-wrap items-center justify-between gap-3">
                            <p>
                              {listStatus === "error"
                                ? "The agent registry is unavailable."
                                : "Agent activation is unavailable until startup checks pass."}
                            </p>
                            <Button
                              variant="outline"
                              onClick={() => void retry()}
                            >
                              Retry checks
                            </Button>
                          </div>
                        </Notice>
                      </div>
                    </Reveal>
                    <Reveal show={!!removalWarning}>
                      <div className="m-4">
                        <Notice icon={<TriangleAlert />} tone="warning" alert>
                          <div className="flex flex-wrap items-center justify-between gap-3">
                            <p className="min-w-0 break-words">
                              {removalWarning}
                            </p>
                            <Button
                              variant="outline"
                              onClick={() => setRemovalWarning(undefined)}
                            >
                              Dismiss
                            </Button>
                          </div>
                        </Notice>
                      </div>
                    </Reveal>
                    <div className={cn(stack, "flex-1")}>
                      <AnimatePresence initial={false}>
                        {listStatus === "loading" ? (
                          <motion.p
                            key="loading"
                            className={cn("m-4 text-muted-foreground", layer)}
                            role="status"
                            {...fade}
                          >
                            Loading agents…
                          </motion.p>
                        ) : agents.length > 0 || readyAccount ? (
                          <AgentsGrid
                            key="grid"
                            agents={agents}
                            morph={morph}
                            add={
                              readyAccount
                                ? () => openDialog({ kind: "add" })
                                : undefined
                            }
                            edit={({ id }) => openDialog({ kind: "edit", id })}
                            remove={(entry) =>
                              setRemoval({ agent: entry, from: "card" })
                            }
                            chat={setScreen}
                          />
                        ) : (
                          <Presence
                            key="empty"
                            className={cn("flex min-h-0 flex-col", layer)}
                            {...fade}
                          >
                            <EmptyState
                              title="Connect a runtime first"
                              icon={
                                <span className="grid size-13 place-items-center rounded-lg border bg-popover text-primary">
                                  <Bot aria-hidden="true" className="size-6" />
                                </span>
                              }
                              action={
                                <Button onClick={openSettings}>
                                  Connect a runtime
                                </Button>
                              }
                            >
                              Connect and verify an account in Settings before
                              adding your first agent.
                            </EmptyState>
                          </Presence>
                        )}
                      </AnimatePresence>
                    </div>
                  </div>
                )}
              </SidebarInset>
            )}
          </Presence>
        </AnimatePresence>
      </div>
      <AnimatePresence
        onExitComplete={() => {
          const id = removeAfterDialog.current;
          removeAfterDialog.current = undefined;
          if (id) removeAgent(id);
        }}
      >
        {dialog && (
          <AgentDialog
            key={dialog.kind === "add" ? "add" : dialog.id}
            layoutId={layoutIdOf(dialog.kind === "add" ? "add" : dialog.id)}
            dirty={dirty}
            locked={working}
            covered={!!removal}
            close={closeDialog}
          >
            {(request) =>
              editId && !form ? (
                <>
                  <DialogHeader
                    title="Edit agent"
                    description="Update this agent’s configuration."
                  />
                  <div className="p-6">
                    {form === null ? (
                      <div className="flex items-center gap-3" role="alert">
                        This agent could not be loaded for editing.
                        <Button variant="outline" onClick={closeDialog}>
                          Close
                        </Button>
                      </div>
                    ) : (
                      <p role="status">Loading agent settings…</p>
                    )}
                  </div>
                </>
              ) : (
                <Wizard
                  edit={form ?? undefined}
                  blocked={blocked}
                  remove={
                    editId && form
                      ? () =>
                          setRemoval({
                            agent: agents.find(({ id }) => id === editId) ?? {
                              id: editId,
                              name: form.draft.name,
                            },
                            from: "dialog",
                          })
                      : undefined
                  }
                  runtimeState={runtimeState}
                  setWorking={setWorking}
                  setDirty={setDirty}
                  cancel={request}
                  activated={(entry) => {
                    // Every avatar on screen follows the saved image.
                    if (entry.staticAvatar) void agentAvatars.reload(entry.id);
                    else agentAvatars.forget(entry.id);
                    if (editId)
                      setAgents((current) =>
                        current.map((agent) =>
                          agent.id === entry.id ? entry : agent,
                        ),
                      );
                    else {
                      setLanded((current) => ({
                        ...current,
                        [entry.id]: addLayoutId,
                      }));
                      setAddRound((round) => round + 1);
                      setAgents((current) => [...current, entry]);
                      setFocusAgent(entry.id);
                    }
                    closeDialog();
                  }}
                />
              )
            }
          </AgentDialog>
        )}
      </AnimatePresence>
      {agent && projectDialog?.kind === "new" && (
        <NewProjectDialog
          agent={agent}
          close={() => setProjectDialog(undefined)}
          created={(project) => {
            setProjectDialog(undefined);
            void newChat(project.id);
          }}
        />
      )}
      {agent && renaming && (
        <RenameChatDialog
          agent={agent}
          chat={renaming}
          close={() => setRenaming(undefined)}
        />
      )}
      {agent && projectDialog?.kind === "archive" && (
        <ArchiveProjectDialog
          agent={agent}
          project={projectDialog.project}
          close={() => setProjectDialog(undefined)}
          archived={() => {
            const archived = projectDialog.project;
            setProjectDialog(undefined);
            if (currentChat?.projectId === archived.id)
              selectChat(agent.id, undefined);
            setAgentTab("archived");
            void workspace.reload();
          }}
        />
      )}
      <AnimatePresence>
        {removal && (
          <DeleteAgent
            key={removal.agent.id}
            agent={removal.agent}
            cancel={() => {
              removalFocus.current = document.querySelector<HTMLElement>(
                removal.from === "dialog"
                  ? "[data-delete-agent]"
                  : `[data-agent-id="${removal.agent.id}"] [data-agent-menu]`,
              );
              setRemoval(undefined);
            }}
            deleted={(warning) => {
              const { id } = removal.agent;
              setRemoval(undefined);
              setRemovalWarning(warning);
              if (dialog?.kind === "edit" && dialog.id === id) {
                removeAfterDialog.current = id;
                closeDialog();
              } else removeAgent(id);
            }}
          />
        )}
      </AnimatePresence>
    </SidebarProvider>
  );
}

const root = document.getElementById("root");
// reducedMotion="user" follows the macOS Reduce Motion setting: Motion then
// skips transform and layout animations and keeps the opacity fades.
startTheme();
if (root)
  createRoot(root).render(
    <MotionConfig reducedMotion="user" transition={transition}>
      <App />
    </MotionConfig>,
  );
