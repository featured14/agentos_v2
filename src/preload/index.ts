import { contextBridge, ipcRenderer } from "electron";
import {
  statusChannel,
  controlChannel,
  type CoreStatus,
} from "../shared/status";

import type { ShellCommand } from "../shared/agent-protocol";

contextBridge.exposeInMainWorld("core", {
  control: (command: ShellCommand): Promise<boolean> =>
    ipcRenderer.invoke(controlChannel, command),
  status: (): Promise<CoreStatus> => ipcRenderer.invoke(statusChannel),
});
