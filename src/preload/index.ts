import { contextBridge, ipcRenderer } from "electron";
import { channels, type Shell } from "../shared/shell";

const shell: Shell = {
  runtimes: () => ipcRenderer.invoke(channels.runtimes),
  runtimeAction: (action) => ipcRenderer.invoke(channels.runtimeAction, action),
  checks: () => ipcRenderer.invoke(channels.checks),
  retry: () => ipcRenderer.invoke(channels.retry),
  agents: () => ipcRenderer.invoke(channels.agents),
  folder: () => ipcRenderer.invoke(channels.folder),
  avatarStage: (input) => ipcRenderer.invoke(channels.avatarStage, input),
  avatarDiscard: (id) => ipcRenderer.invoke(channels.avatarDiscard, id),
  activate: (draft) => ipcRenderer.invoke(channels.activate, draft),
};
contextBridge.exposeInMainWorld("shell", shell);
