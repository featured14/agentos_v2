import { contextBridge, ipcRenderer } from "electron";
import { statusChannel, stopChannel, type CoreStatus } from "../shared/status";

import type { StopCommand } from "../shared/agent-protocol";

contextBridge.exposeInMainWorld("core", {
  stop: (command: StopCommand): Promise<boolean> =>
    ipcRenderer.invoke(stopChannel, command),
  status: (): Promise<CoreStatus> => ipcRenderer.invoke(statusChannel),
});
