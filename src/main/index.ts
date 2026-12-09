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
import { echoManifest, loadEcho } from "./demo-module";
import {
  statusChannel,
  controlChannel,
  type CoreStatus,
} from "../shared/status";

import { shellCommand, wallTime } from "../shared/agent-protocol";

const page = join(__dirname, "../renderer/index.html");
const url = pathToFileURL(page).href;
const supervisor = new Supervisor(
  process.execPath,
  join(__dirname, "../agent/host.js"),
);
const demoWallMs = process.env.AGENTOS_DEMO_WALL_MS;
const demoTimeout =
  demoWallMs === undefined ? undefined : wallTime.safeParse(Number(demoWallMs));
if (demoTimeout && !demoTimeout.success)
  console.warn("Ignoring invalid AGENTOS_DEMO_WALL_MS");
const echo = loadEcho(supervisor, process.env.AGENTOS_DEMO, demoTimeout?.data);
const storage = loadStorage(
  join(__dirname, "../storage/worker.js"),
  join(app.getPath("userData"), "agentos.db"),
);
const modules = new ModuleRegistry([
  {
    manifest: {
      id: "core",
      version: "0.1.0",
      dependencies: [],
      provides: ["agent.supervision"],
      requires: [],
    },
    load: () => ({
      start: () => supervisor.start(),
      stop: () => supervisor.stop(),
      health: () => "healthy",
    }),
  },
  { manifest: storageManifest, load: () => storage },
  {
    manifest: echoManifest,
    load: () => echo,
  },
]);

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
    starting = modules.start();
    await starting;
    if (stopping) return;
    const window = new BrowserWindow({
      title: "AgentOS v2",
      width: 860,
      height: 480,
      webPreferences: {
        preload: join(__dirname, "../preload/index.js"),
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
        throw new Error("Unauthorized core request");
    };
    ipcMain.handle(statusChannel, (event, ...args: unknown[]): CoreStatus => {
      authorize(event, args, 0);
      return {
        modules: modules.status,
        agents: supervisor.status,
        storageFailure: storage.failure,
      };
    });
    ipcMain.handle(controlChannel, (event, ...args: unknown[]) => {
      authorize(event, args, 1);
      const command = shellCommand.parse(args[0]);
      return command.type === "demoRun"
        ? echo.run(command.agentId, command.wallMs)
        : supervisor.control(command);
    });
    await window.loadFile(page);
  })
  .catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : "Startup failed");
    app.quit();
  });
