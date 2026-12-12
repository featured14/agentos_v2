import { ipcMain, type BrowserWindow } from "electron";
import type { ManagedRuntimes } from "../runtimes/managed/updates";
import { runtimeUpdateAction } from "../shared/runtime-updates";
import { channels } from "../shared/shell";
import type { shellAuthorization } from "./agent-ipc";

export function installRuntimeUpdatesIpc(
  authorize: ReturnType<typeof shellAuthorization>,
  window: BrowserWindow,
  managed?: ManagedRuntimes,
) {
  ipcMain.handle(channels.runtimeInstalls, (event, ...args: unknown[]) => {
    authorize(event, args, 0);
    return managed?.status();
  });
  ipcMain.handle(channels.runtimeUpdate, (event, ...args: unknown[]) => {
    authorize(event, args, 1);
    managed?.action(runtimeUpdateAction.parse(args[0]));
  });
  const unsubscribe = managed?.onChanged(() => {
    if (!window.isDestroyed() && !window.webContents.isLoadingMainFrame()) {
      window.webContents.send(channels.runtimeInstallsChanged);
    }
  });
  if (unsubscribe) window.once("closed", unsubscribe);
}
