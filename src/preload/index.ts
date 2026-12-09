import { contextBridge, ipcRenderer } from "electron";
import { channels, type Shell } from "../shared/shell";

const shell: Shell = {
  checks: () => ipcRenderer.invoke(channels.checks),
  retry: () => ipcRenderer.invoke(channels.retry),
  agents: () => ipcRenderer.invoke(channels.agents),
  folder: () => ipcRenderer.invoke(channels.folder),
  activate: (draft) => ipcRenderer.invoke(channels.activate, draft),
};
contextBridge.exposeInMainWorld("shell", shell);
