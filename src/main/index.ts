import { app, BrowserWindow, ipcMain, session } from "electron";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { ModuleRegistry } from "../core/modules";
import { Supervisor } from "../core/supervisor";
import { echoManifest, loadEcho } from "../agent/demo-module";
import { statusChannel, type CoreStatus } from "../shared/status";

const page = join(__dirname, "../renderer/index.html");
const url = pathToFileURL(page).href;
const supervisor = new Supervisor(
  process.execPath,
  join(__dirname, "../agent/host.js"),
);
const modules = new ModuleRegistry([
  {
    manifest: {
      id: "core",
      version: "0.1.0",
      dependencies: [],
      provides: ["agent.supervision"],
      requires: [],
      placement: "kernel",
      maxRestarts: 0,
    },
    load: () => ({
      start: () => supervisor.start(),
      stop: () => supervisor.stop(),
      health: () => "running",
    }),
  },
  {
    manifest: echoManifest,
    load: () => loadEcho(supervisor, process.env.AGENTOS_DEMO),
  },
]);

// Register all agents while loading the composition, before entering the sample loop.
app.enableSandbox();
let stopping = false;
let readyToQuit = false;
app.on("before-quit", (event) => {
  if (readyToQuit) return;
  event.preventDefault();
  if (stopping) return;
  stopping = true;
  void modules
    .stop()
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
    await modules.start();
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
    ipcMain.handle(statusChannel, (event, ...args: unknown[]): CoreStatus => {
      if (
        args.length ||
        event.sender !== window.webContents ||
        event.senderFrame !== window.webContents.mainFrame ||
        event.senderFrame.url !== url
      )
        throw new Error("Unauthorized status request");
      return { modules: modules.status, agents: supervisor.status };
    });
    await window.loadFile(page);
  })
  .catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : "Startup failed");
    app.quit();
  });
