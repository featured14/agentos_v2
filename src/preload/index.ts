import { contextBridge, ipcRenderer } from "electron";
import { statusChannel, type CoreStatus } from "../shared/status";

contextBridge.exposeInMainWorld("core", {
  status: (): Promise<CoreStatus> => ipcRenderer.invoke(statusChannel),
});
