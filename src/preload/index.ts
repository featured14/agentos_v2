import { contextBridge, ipcRenderer } from "electron";
import type { RuntimeAccountsChanged } from "../shared/runtimes";
import type { ChatEvent } from "../shared/chat";
import type { MemoryActivity } from "../shared/memory";
import type { ScheduleChanged } from "../shared/schedule";
import {
  channels,
  type AgentProcessState,
  type InboxEvent,
  type Shell,
} from "../shared/shell";

const shell: Shell = {
  usage: () => ipcRenderer.invoke(channels.usage),
  onUsageChanged(listener) {
    const receive = () => listener();
    ipcRenderer.on(channels.usageChanged, receive);
    return () => {
      ipcRenderer.removeListener(channels.usageChanged, receive);
    };
  },
  runtimeInstalls: () => ipcRenderer.invoke(channels.runtimeInstalls),
  runtimeUpdate: (action) => ipcRenderer.invoke(channels.runtimeUpdate, action),
  onRuntimeInstallsChanged(listener) {
    const receive = () => listener();
    ipcRenderer.on(channels.runtimeInstallsChanged, receive);
    return () => {
      ipcRenderer.removeListener(channels.runtimeInstallsChanged, receive);
    };
  },
  runtimes: () => ipcRenderer.invoke(channels.runtimes),
  chatUnread: (agentId, chatId) =>
    ipcRenderer.invoke(channels.chatUnread, agentId, chatId),
  onRuntimesChanged(listener) {
    const receive = (_event: unknown, value: RuntimeAccountsChanged) =>
      listener(value);
    ipcRenderer.on(channels.runtimesChanged, receive);
    return () => {
      ipcRenderer.removeListener(channels.runtimesChanged, receive);
    };
  },
  runtimeAction: (action) => ipcRenderer.invoke(channels.runtimeAction, action),
  checks: () => ipcRenderer.invoke(channels.checks),
  retry: () => ipcRenderer.invoke(channels.retry),
  agents: () => ipcRenderer.invoke(channels.agents),
  folder: () => ipcRenderer.invoke(channels.folder),
  agentEdit: (id) => ipcRenderer.invoke(channels.agentEdit, id),
  avatarRead: (id, state) => ipcRenderer.invoke(channels.avatarRead, id, state),
  avatarStage: (input) => ipcRenderer.invoke(channels.avatarStage, input),
  avatarDiscard: (id) => ipcRenderer.invoke(channels.avatarDiscard, id),
  memoryDegraded: () => ipcRenderer.invoke(channels.memoryHealth),
  onMemoryHealth(listener) {
    const receive = (_event: unknown, degraded: boolean) => listener(degraded);
    ipcRenderer.on(channels.memoryHealthChanged, receive);
    return () =>
      ipcRenderer.removeListener(channels.memoryHealthChanged, receive);
  },
  retryMemory: () => ipcRenderer.invoke(channels.memoryRetry),
  memory: (request) => ipcRenderer.invoke(channels.memory, request),
  memoryView: (request) => ipcRenderer.invoke(channels.memoryView, request),
  onMemoryActivity(listener) {
    const receive = (_event: unknown, value: MemoryActivity) => listener(value);
    ipcRenderer.on(channels.memoryActivity, receive);
    return () => {
      ipcRenderer.removeListener(channels.memoryActivity, receive);
    };
  },
  chatHistory: (agentId, chatId, before) =>
    ipcRenderer.invoke(channels.chatHistory, agentId, chatId, before ?? null),
  work: (request) => ipcRenderer.invoke(channels.work, request),
  onTasksChanged(listener) {
    const receive = (_event: unknown, agentId: string | null) =>
      listener(agentId);
    ipcRenderer.on(channels.tasksChanged, receive);
    return () => {
      ipcRenderer.removeListener(channels.tasksChanged, receive);
    };
  },
  inbox: (request) => ipcRenderer.invoke(channels.inbox, request),
  onInboxEvent(listener) {
    const receive = (_event: unknown, value: InboxEvent) => listener(value);
    ipcRenderer.on(channels.inboxEvent, receive);
    return () => {
      ipcRenderer.removeListener(channels.inboxEvent, receive);
    };
  },
  schedule: (request) => ipcRenderer.invoke(channels.schedule, request),
  onScheduleChanged(listener) {
    const receive = (_event: unknown, value: ScheduleChanged) =>
      listener(value);
    ipcRenderer.on(channels.scheduleChanged, receive);
    return () => {
      ipcRenderer.removeListener(channels.scheduleChanged, receive);
    };
  },
  chatSend: (request) => ipcRenderer.invoke(channels.chatSend, request),
  chatInterrupt: (agentId, turnId) =>
    ipcRenderer.invoke(channels.chatInterrupt, agentId, turnId),
  chatCompact: (agentId, chatId) =>
    ipcRenderer.invoke(channels.chatCompact, agentId, chatId),
  onChatEvent(listener) {
    const receive = (_event: unknown, value: ChatEvent) => listener(value);
    ipcRenderer.on(channels.chatEvent, receive);
    return () => {
      ipcRenderer.removeListener(channels.chatEvent, receive);
    };
  },
  agentProcess: (agentId) => ipcRenderer.invoke(channels.agentProcess, agentId),
  agentRestart: (agentId) => ipcRenderer.invoke(channels.agentRestart, agentId),
  onAgentProcess(listener) {
    const receive = (_event: unknown, value: AgentProcessState) =>
      listener(value);
    ipcRenderer.on(channels.agentProcessEvent, receive);
    return () => {
      ipcRenderer.removeListener(channels.agentProcessEvent, receive);
    };
  },
  activate: (draft) => ipcRenderer.invoke(channels.activate, draft),
  agentDelete: (agentId) => ipcRenderer.invoke(channels.agentDelete, agentId),
};
contextBridge.exposeInMainWorld("shell", shell);
