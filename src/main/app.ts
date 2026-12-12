import {
  app,
  BrowserWindow,
  ipcMain,
  net,
  powerMonitor,
  safeStorage,
  screen,
  session,
  shell,
} from "electron";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { mkdir } from "node:fs/promises";
import { systemPath } from "../core/tool-path";
import {
  loadManagedRuntimes,
  type ManagedRuntimes,
} from "../runtimes/managed/module";
import { installRuntimeUpdatesIpc } from "./runtime-updates-ipc";
import { pathToFileURL } from "node:url";
import { ModuleRegistry } from "../core/modules";
import { loadStorage, storageManifest } from "../storage/module";
import { Supervisor } from "../core/supervisor";
import { StartupChecks } from "../core/startup";
import { runtimeManifest } from "../runtimes/module";
import { provider, type RuntimeProvider } from "../runtimes/provider";
import { encryptedCredentials } from "../runtimes/credentials";
import { runtimeId, runtimeAction } from "../shared/runtimes";
import { avatars } from "./avatars";
import { sandboxCheck, runtimeCheckRefresh } from "./runtime-checks";
import { runtimeRequest } from "./runtime-request";
import { installAgentIpc, shellAuthorization } from "./agent-ipc";
import { memoryService } from "../memory/service";
import { installMemoryIpc } from "./memory-ipc";
import { installChatIpc } from "./chat-ipc";
import { agentServices } from "./agent-services";
import { loadRuntimeAccounts } from "./runtime-account-events";
import { installChatUnreadIpc } from "./chat-unread-ipc";
import { installWorkIpc } from "./work-ipc";
import { taskRecallSync } from "./task-recall";
import { chatTitler } from "./chat-titles";
import { loadTasks, tasksManifest } from "../tasks/module";
import { loadScheduler, schedulerManifest } from "../scheduler/module";
import { installNotificationIpc } from "./notification-ipc";
import { NotificationEvents } from "./notification-events";
import { scheduleDelivery } from "./schedule-delivery";
import { usageService } from "../usage/service";
import { loadUsage, usageManifest } from "../usage/module";
import { usageReader } from "../usage/target";
import { installScheduleIpc } from "./schedule-ipc";
import { channels, type StartupStatus } from "../shared/shell";
import {
  minHeight,
  minWidth,
  readWindowState,
  saveWindowState,
} from "./window-state";

export function startApp(
  output = join(__dirname, ".."),
  createWindow = (options: Electron.BrowserWindowConstructorOptions) =>
    new BrowserWindow(options),
  createProvider?: (data: string, helpers: string) => RuntimeProvider,
  // Lets the e2e fixture pin the sandbox state, so tests don't depend on
  // whether Seatbelt is usable on the machine running them.
  sandbox = sandboxCheck,
  // Lets the e2e fixture run turns with a host that has no Seatbelt.
  hostScript = join(output, "agent/host.js"),
  // An updater can register its version-available callback here.
  connectNotices?: (post: ReturnType<typeof installNotificationIpc>) => void,
  managedFixture?: ManagedRuntimes,
) {
  const page = join(output, "renderer/index.html");
  const url = pathToFileURL(page).href;
  const storage = loadStorage(
    join(output, "storage/worker.js"),
    join(app.getPath("userData"), "agentos.db"),
  );

  const data = app.getPath("userData");
  const hostHome = join(data, "agent-host-home");
  const helpers = join(output, "core");
  const managed =
    managedFixture ??
    (createProvider
      ? undefined
      : loadManagedRuntimes({
          entry: join(output, "runtimes/managed/host.js"),
          data,
          fetch: runtimeRequest((options) => net.request(options)),
        }));
  const runtimeProvider =
    createProvider?.(data, helpers) ??
    provider(
      data,
      helpers,
      encryptedCredentials(safeStorage),
      undefined,
      managed?.detect,
    );
  const leases = new Map<
    string,
    NonNullable<ReturnType<NonNullable<typeof managed>["resolve"]>>
  >();
  function releaseRuntime(agentId: string) {
    leases.get(agentId)?.release();
    leases.delete(agentId);
  }
  const runtimes = loadRuntimeAccounts(
    storage.runtimes,
    runtimeProvider,
    (accountId) => usage.revokeAccount(accountId),
    (accountId) => usage.quiesceAccount(accountId),
  );
  let usageChanged = () => {};
  const poller = loadUsage({
    entry: join(output, "usage/host.js"),
    settings: {
      data,
      home: homedir(),
      app: app.getAppPath(),
      tempDir: tmpdir(),
      executableDirs: [join(data, "runtimes")],
    },
    changed: () => usageChanged(),
    tick: ({ poll, prune }) => {
      if (poll) void usage.tick().catch(() => undefined);
      if (prune) void storage.pruneUsage(Date.now()).catch(() => undefined);
    },
  });
  const usage = usageService(runtimeProvider, storage, runtimes.state, {
    // Injected fixture providers already return parsed quotas, with no CLI.
    ...(!createProvider && {
      read: usageReader({
        provider: runtimeProvider,
        poller,
        allowed: () => sandboxPassed(),
        ...(managed && { pin: () => managed.resolve("codex") }),
      }),
    }),
    changed: () => usageChanged(),
    ...(!createProvider && {
      quiesce: poller.quiesce,
      revoke: poller.revoke,
      pollerDegraded: () => poller.module.health() === "degraded",
    }),
  });
  const clips = avatars(app.getPath("userData"));
  const memory = memoryService(output, join(app.getPath("userData"), "memory"));
  // Board writes reach the agent's recall index through the memory writer.
  const taskIndex = taskRecallSync(storage.tasks, memory);
  const boardStorage = { ...storage, tasks: taskIndex.tasks };
  // Set once the window exists: refreshes open task views after an agent's
  // tools changed its board.
  let tasksChanged: (agentId: string) => void = () => {};
  // Set once the window exists: refreshes open boards after the tasks
  // module archived due tasks.
  let tasksArchived: () => void = () => {};
  // Set once chat IPC exists; until then no turn runs, so no chat is valid.
  let turnChat: (agentId: string) => string | undefined = () => undefined;
  let turnInfo: ReturnType<typeof installChatIpc>["turnInfo"] = () => undefined;
  const notifications = new NotificationEvents();
  // Set once the window and chat IPC exist (see below).
  let delivery: ReturnType<typeof scheduleDelivery> | undefined;
  let wakeRuns: () => string[] = () => [];
  let scheduleChanged: ReturnType<
    typeof installScheduleIpc
  >["changed"] = () => {};
  // The scheduler runs in its own supervised process; it reaches storage
  // through this kernel, which only forwards (see src/scheduler/module.ts).
  const scheduler = loadScheduler({
    entry: join(output, "scheduler/host.js"),
    storage,
    deliver: async (run) =>
      delivery ? delivery.deliver(run) : ("unavailable" as const),
    live: () => [...wakeRuns(), ...(delivery?.delivering() ?? [])],
    changed: ({ agentIds, chatIds, events }) => {
      delivery?.publish(events);
      for (const agentId of agentIds) {
        scheduleChanged(agentId, chatIds);
        tasksChanged(agentId);
      }
    },
    onStatus: ({ state }) => scheduleChanged(null, [], state),
  });
  // New chats are titled after their first message (see chat-titles.ts).
  const titleChat = chatTitler({
    rename: (agentId, chatId, title, ifTitle) =>
      storage.chats.rename(agentId, chatId, title, ifTitle),
    // The kernel picks the account and hands over its launch target; the
    // agent's host runs the CLI under Seatbelt and parses its output.
    async generate(agentId, message) {
      if (!sandboxPassed()) return undefined;
      const host = supervisor.get(agentId);
      if (!host || !(await host.whenRunning(10_000))) return undefined;
      const entry = await storage.registry.get(agentId);
      const definition = entry?.agent.enabled
        ? entry.revision?.definition
        : undefined;
      const config =
        definition?.kind === "main" ? definition.config : undefined;
      if (!config?.accountId) return undefined;
      const target = await runtimes.titleTarget({
        ...config,
        accountId: config.accountId,
      });
      if (!target) return undefined;
      const lease = managed?.resolve(target.runtime);
      if (managed && !lease) return undefined;
      try {
        const reply = await host.request(
          { type: "title", message, ...target, bin: lease?.path ?? target.bin },
          40_000,
        );
        return reply.type === "title" ? (reply.title ?? undefined) : undefined;
      } finally {
        lease?.release();
      }
    },
    changed: (agentId) => tasksChanged(agentId),
  });
  // One agent host process per enabled main agent. Chat turns, the runtime
  // CLI and the `agentos` tool bridge run there; storage, credentials and the
  // memory engine stay here and are reached through agentServices.
  const supervisor = new Supervisor(process.execPath, hostScript, {
    env: { PATH: systemPath, HOME: hostHome },
    chat: (agentId) => ({
      agentId,
      data: app.getPath("userData"),
      home: homedir(),
      app: app.getAppPath(),
      tempDir: tmpdir(),
      executableDirs: [join(data, "runtimes")],
      workspaceRoot: join(app.getPath("userData"), "agent-workspaces"),
      toolHelper: join(output, "tools/agentos-mcp"),
      memory: true,
    }),
    host: agentServices({
      storage: boardStorage,
      runtimes,
      memory,
      tasksChanged: (agentId) => tasksChanged(agentId),
      turnChat: (agentId) => turnChat(agentId),
      schedule: scheduler,
      turnInfo: (agentId) => turnInfo(agentId),
      recordClaudeAttempt: usage.recordClaudeAttempt,
      pinRuntime:
        managed &&
        ((agentId, id, turnId) => {
          if (chatControl?.activeTurnId(agentId) !== turnId)
            throw new Error("Runtime turn has ended.");
          const existing = leases.get(agentId);
          if (existing) return existing.path;
          const lease = managed.resolve(id);
          if (!lease) throw new Error("The managed runtime is unavailable.");
          leases.set(agentId, lease);
          return lease.path;
        }),
      activeTurnId: (agentId) => chatControl?.activeTurnId(agentId),
      beforeCodexTurn: async (agentId, account) => {
        const turnId = chatControl?.activeTurnId(agentId);
        if (turnId)
          await usage.beforeCodexTurn(
            agentId,
            account,
            () => chatControl?.activeTurnId(agentId) === turnId,
          );
      },
    }),
  });
  let storageStart: Promise<void> = Promise.resolve();
  const modules: ModuleRegistry = new ModuleRegistry([
    {
      manifest: {
        id: "core",
        version: "0.1.0",
        dependencies: [],
        provides: ["agent.supervision"],
        requires: [],
      },
      checks: [
        {
          id: "core",
          label: "Core modules",
          async run() {
            await storageStart;
            // Storage reports itself; the scheduler may be restarting
            // without blocking the app (its schedules wait meanwhile).
            const offline = modules.status.filter(
              ({ id, health }) =>
                id !== "storage" &&
                id !== "scheduler" &&
                id !== "usage" &&
                health !== "healthy",
            );
            return offline.length
              ? {
                  state: "fail",
                  detail:
                    "Required modules are offline. Retry, or restart AgentOS if this persists.",
                }
              : { state: "pass", detail: "Required modules healthy" };
          },
        },
        sandbox,
      ],
      load: () => ({
        start: () => supervisor.start(),
        stop: () => supervisor.stop(),
        health: () => "healthy",
      }),
    },
    {
      manifest: storageManifest,
      checks: [
        {
          id: "storage",
          label: "Storage",
          async run() {
            await storageStart;
            return storage.health() === "healthy"
              ? {
                  state: "pass",
                  detail: "Integrity verified · migrations current",
                }
              : {
                  state: "fail",
                  detail:
                    (storage.failure ?? "Storage unavailable.") +
                    " Check the app data folder or restore a known-good backup, then retry.",
                };
          },
        },
      ],
      load: () => storage,
    },
    {
      manifest: runtimeManifest,
      checks: runtimes.checks,
      load: () => runtimes,
    },
    { manifest: schedulerManifest, load: () => scheduler.module },
    { manifest: usageManifest, load: () => poller.module },
    {
      manifest: tasksManifest,
      load: () =>
        loadTasks(
          storage,
          () => tasksArchived(),
          // Catches every agent's recall index up with its board.
          () =>
            void taskIndex
              .all((after, limit) => storage.registry.list(after, limit))
              .catch(() => undefined),
        ),
    },
  ]);
  const sandboxPassed = () =>
    checks.status.some(({ id, state }) => id === "sandbox" && state === "pass");
  const checks = new StartupChecks(
    [...modules.checks].sort(
      (a, b) => Number(b.id === "storage") - Number(a.id === "storage"),
    ),
  );
  function beginChecks() {
    if (stopping || starting) return;
    const coreOnline = modules.status.some(
      ({ id, health }) => id === "core" && health === "healthy",
    );
    storageStart = coreOnline
      ? storage.retry()
      : modules.start().catch(() => undefined);
    starting = checks.run().finally(() => {
      starting = undefined;
      void chatControl?.sync();
      // Storage may be back: due schedules catch up now.
      scheduler.poke();
    });
  }

  app.enableSandbox();
  let starting: Promise<void> | undefined;
  let stopping = false;
  let readyToQuit = false;
  let chatControl: ReturnType<typeof installChatIpc> | undefined;
  storage.onHealth((available) => {
    // Initial/manual startup already reconciles; automatic recovery does too.
    if (available && !stopping && !starting) beginChecks();
  });
  app.on("before-quit", (event) => {
    if (readyToQuit) return;
    event.preventDefault();
    if (stopping) return;
    stopping = true;
    void (starting ?? Promise.resolve())
      .catch(() => undefined)
      .then(() => chatControl?.stop())
      .then(() =>
        Promise.all([
          modules.stop(),
          clips.stop(),
          memory.stop(),
          managed?.stop(),
        ]),
      )
      .catch(() => {
        process.exitCode = 1;
      })
      .finally(() => {
        readyToQuit = true;
        app.quit();
      });
  });
  app.on("window-all-closed", () => app.quit());

  void app
    .whenReady()
    .then(async () => {
      if (process.platform !== "darwin" && process.platform !== "linux")
        throw new Error("Unsupported host");
      session.defaultSession.setPermissionCheckHandler(() => false);
      session.defaultSession.setPermissionRequestHandler(
        (_contents, _permission, callback) => callback(false),
      );
      if (!app.requestSingleInstanceLock()) {
        app.quit();
        return;
      }
      if (stopping) return;
      await mkdir(hostHome, { recursive: true, mode: 0o700 });
      clips.cleanAbandonedDrafts();
      managed?.start();
      beginChecks();
      const statePath = join(app.getPath("userData"), "window-state.json");
      const state = readWindowState(statePath, screen);
      const window = createWindow({
        title: "AgentOS v2",
        width: 1200,
        height: 820,
        ...state?.bounds,
        minWidth,
        minHeight,
        backgroundColor: "#101317",
        webPreferences: {
          preload: join(output, "preload/index.js"),
          sandbox: true,
          contextIsolation: true,
          nodeIntegration: false,
          autoplayPolicy: "no-user-gesture-required",
        },
      });
      if (state?.maximized) window.maximize();
      saveWindowState(window, statePath);
      window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
      window.webContents.on("will-navigate", (event) => event.preventDefault());
      const authorize = shellAuthorization(window, url);
      const postNotice = installNotificationIpc(
        authorize,
        storage,
        notifications,
        window,
      );
      installChatUnreadIpc(authorize, storage);
      const stopAccountEvents = runtimes.onChanged((event) => {
        if (!window.isDestroyed() && !window.webContents.isLoadingMainFrame())
          window.webContents.send(channels.runtimesChanged, event);
      });
      window.once("closed", stopAccountEvents);
      installRuntimeUpdatesIpc(authorize, window, managed);
      if (managed) {
        const refreshChecks = runtimeCheckRefresh(
          checks,
          () => starting,
          () => {
            void chatControl?.sync();
          },
          () => stopping,
        );
        const noticed = new Map<string, string>();
        const detected = new Map<string, string>();
        const updateManaged = () => {
          const status = managed.status();
          let detectionChanged = false;
          for (const id of runtimeId.options) {
            const row = status[id];
            const current = row.current;
            const key = current ? `${current.path}:${current.verifiedAt}` : "";
            if ((detected.get(id) ?? "") !== key) {
              detected.set(id, key);
              detectionChanged = true;
              runtimes.updateDetection(
                id,
                current ? { ...current, source: "managed" } : null,
              );
            }
            if (
              row.update?.phase === "ready" &&
              noticed.get(id) !== row.update.version
            ) {
              noticed.set(id, row.update.version);
              void postNotice({
                kind: "update",
                runtime: id,
                version: row.update.version,
              }).catch(() => noticed.delete(id));
            }
          }
          if (detectionChanged) refreshChecks();
        };
        const stopWatching = managed.onChanged(updateManaged);
        updateManaged();
        window.once("closed", stopWatching);
      }
      ipcMain.handle(
        channels.checks,
        (event, ...args: unknown[]): StartupStatus => {
          authorize(event, args, 0);
          return {
            checks: checks.status,
          };
        },
      );
      ipcMain.handle(channels.retry, (event, ...args: unknown[]) => {
        authorize(event, args, 0);
        beginChecks();
      });
      usageChanged = () => {
        if (!window.isDestroyed())
          window.webContents.send(channels.usageChanged);
      };
      const usageVisibility = () =>
        poller.visible(window.isVisible() && !window.isMinimized());
      window.on("show", usageVisibility);
      window.on("hide", usageVisibility);
      window.on("minimize", usageVisibility);
      window.on("restore", usageVisibility);
      usageVisibility();
      ipcMain.handle(channels.usage, (event, ...args: unknown[]) => {
        authorize(event, args, 0);
        return usage.read();
      });
      ipcMain.handle(channels.runtimes, (event, ...args: unknown[]) => {
        authorize(event, args, 0);
        return runtimes.state();
      });
      ipcMain.handle(
        channels.runtimeAction,
        async (event, ...args: unknown[]) => {
          authorize(event, args, 1);
          const parsed = runtimeAction.safeParse(args[0]);
          if (!parsed.success)
            return { error: "Invalid runtime settings request." };
          try {
            await runtimes.action(parsed.data);
            return {};
          } catch {
            return {
              error:
                "The runtime action could not complete. Check the CLI and account status, then try again.",
            };
          }
        },
      );
      const ready = () =>
        !stopping &&
        !starting &&
        checks.ready &&
        storage.health() === "healthy";
      const chat = installChatIpc(
        authorize,
        supervisor,
        storage,
        ready,
        sandboxPassed,
        window.webContents,
        {
          firstMessage: (agentId, chatId, prompt) =>
            void titleChat.title(agentId, chatId, prompt),
          releaseRuntime,
          settled: (agentId) => {
            tasksChanged(agentId);
            // A wake-up that waited for this turn may start now.
            scheduler.poke(agentId);
            void storage.registry
              .get(agentId)
              .then(async (entry) => {
                const account = entry?.revision?.definition.config?.accountId;
                if (account) await usage.settled(account);
                if (!window.isDestroyed())
                  window.webContents.send(channels.usageChanged);
              })
              .catch(() => undefined);
          },
          isWake: (agentId, turnId) =>
            storage.schedule({ type: "schedule.isWake", agentId, turnId }),
          notes: (agentId, chatId) =>
            storage.schedule({ type: "schedule.notes", agentId, chatId }),
          marks: (agentId, chatId, page) =>
            storage.schedule({
              type: "schedule.marks",
              agentId,
              chatId,
              ...page,
            }),
        },
      );
      chatControl = chat;
      turnChat = chat.turnChat;
      turnInfo = chat.turnInfo;
      wakeRuns = chat.wakeRuns;
      delivery = scheduleDelivery({
        storage,
        chat,
        notifications,
        reminderUnavailable: ({ agentId, scheduleId, runId }) =>
          postNotice({ kind: "delivery", agentId, scheduleId, runId }),
        changed: (agentId, chatIds) => {
          scheduleChanged(agentId, chatIds);
          tasksChanged(agentId);
        },
      });
      scheduleChanged = installScheduleIpc(
        authorize,
        {
          registry: storage.registry,
          storage,
          scheduler,
          stopTurn: chat.stopTurn,
          ready,
        },
        window.webContents,
      ).changed;
      // Sleep and wake: the scheduler's timer may have slept too. Missed
      // runs catch up under their late and skip rules.
      powerMonitor.on("resume", () => scheduler.poke());
      powerMonitor.on("unlock-screen", () => scheduler.poke());
      const work = installWorkIpc(
        authorize,
        boardStorage,
        ready,
        window.webContents,
        {
          chatBusy: chat.chatBusy,
          renamed: titleChat.renamed,
          // Archiving holds a project's schedules; restoring resumes them.
          projectsChanged: () => scheduler.poke(),
        },
      );
      tasksChanged = work.changed;
      tasksArchived = () => {
        if (!window.isDestroyed())
          window.webContents.send(channels.tasksChanged, null);
      };
      installMemoryIpc(
        authorize,
        storage.registry,
        memory,
        storage.chatTimes,
        window.webContents,
      );
      void chat.sync();
      installAgentIpc(
        window,
        authorize,
        storage.registry,
        ready,
        runtimes,
        clips,
        {
          data: app.getPath("userData"),
          hold: chat.hold,
          activated: () => void chat.sync(),
          removeMemory: (agentId) => memory.call({ kind: "remove", agentId }),
          trash: (path) => shell.trashItem(path),
        },
      );
      await window.loadFile(page);
      connectNotices?.(postNotice);
    })
    .catch((error: unknown) => {
      console.error(error instanceof Error ? error.message : "Startup failed");
      app.quit();
    });
}
