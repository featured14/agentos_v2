import {
  app,
  BrowserWindow,
  ipcMain,
  session,
  type IpcMainInvokeEvent,
} from "electron";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { ModuleRegistry } from "../core/modules";
import { loadStorage, storageManifest } from "../storage/module";
import { Supervisor } from "../core/supervisor";
import { StartupChecks } from "../core/startup";
import { runtimeChecks } from "./runtime-checks";
import { installAgentIpc, type Confirmation } from "./agent-ipc";
import { channels } from "../shared/shell";

export function startApp(
  confirmation: Confirmation,
  output = join(__dirname, ".."),
) {
  const page = join(output, "renderer/index.html");
  const url = pathToFileURL(page).href;
  const supervisor = new Supervisor(
    process.execPath,
    join(output, "agent/host.js"),
  );
  const storage = loadStorage(
    join(output, "storage/worker.js"),
    join(app.getPath("userData"), "agentos.db"),
  );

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
            const offline = modules.status.filter(
              ({ id, health }) => id !== "storage" && health !== "healthy",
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
        ...runtimeChecks,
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
  ]);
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
    });
  }

  app.enableSandbox();
  let starting: Promise<void> | undefined;
  let stopping = false;
  let readyToQuit = false;
  app.on("before-quit", (event) => {
    if (readyToQuit) return;
    event.preventDefault();
    if (stopping) return;
    stopping = true;
    void (starting ?? Promise.resolve())
      .catch(() => undefined)
      .then(() => modules.stop())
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
      beginChecks();
      const window = new BrowserWindow({
        title: "AgentOS v2",
        width: 1200,
        height: 820,
        minWidth: 740,
        minHeight: 600,
        backgroundColor: "#101317",
        webPreferences: {
          preload: join(output, "preload/index.js"),
          sandbox: true,
          contextIsolation: true,
          nodeIntegration: false,
        },
      });
      window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
      window.webContents.on("will-navigate", (event) => event.preventDefault());
      const authorize = (
        event: IpcMainInvokeEvent,
        args: unknown[],
        arity: number,
      ) => {
        if (
          args.length !== arity ||
          event.sender !== window.webContents ||
          event.senderFrame !== window.webContents.mainFrame ||
          event.senderFrame?.url !== url
        )
          throw new Error("Unauthorized shell request");
      };
      ipcMain.handle(channels.checks, (event, ...args: unknown[]) => {
        authorize(event, args, 0);
        return {
          checks: checks.status,
          confirmationAvailable: confirmation.available(),
        };
      });
      ipcMain.handle(channels.retry, (event, ...args: unknown[]) => {
        authorize(event, args, 0);
        beginChecks();
      });
      installAgentIpc(
        window,
        authorize,
        storage.registry,
        confirmation,
        () =>
          !stopping &&
          !starting &&
          checks.ready &&
          storage.health() === "healthy",
      );
      await window.loadFile(page);
    })
    .catch((error: unknown) => {
      console.error(error instanceof Error ? error.message : "Startup failed");
      app.quit();
    });
}
