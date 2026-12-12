import type { RuntimeInstalls, RuntimeUpdateAction } from "./runtime-updates";
import type { z } from "zod";
import type { InboxRequest, inboxReplies, SoundId } from "./notifications";
import type {
  MemoryActivity,
  MemoryRequest,
  MemoryViewRequest,
  MemoryViewResponse,
} from "./memory";
import type { ChatEvent, ChatPage, ChatRequest } from "./chat";
import type { avatarExt, avatarState, Draft } from "./draft";
import type { WorkRequest, WorkResult } from "./tasks";
import type {
  ScheduleChanged,
  ScheduleRequest,
  ScheduleResult,
} from "./schedule";

import type {
  RuntimeAction,
  RuntimeState,
  RuntimeAccountsChanged,
} from "./runtimes";

import type { UsageSnapshot } from "./usage";

export const channels = {
  runtimes: "shell:runtimes",
  runtimesChanged: "shell:runtimes-changed",
  chatUnread: "shell:chat-unread",
  runtimeInstalls: "shell:runtime-installs",
  runtimeUpdate: "shell:runtime-update",
  runtimeInstallsChanged: "shell:runtime-installs-changed",
  usage: "shell:usage",
  usageChanged: "shell:usage-changed",
  runtimeAction: "shell:runtime-action",
  checks: "shell:checks",
  retry: "shell:retry",
  agents: "shell:agents",
  folder: "shell:folder",
  agentEdit: "shell:agent-edit",
  avatarRead: "shell:avatar-read",
  avatarStage: "shell:avatar-stage",
  avatarDiscard: "shell:avatar-discard",
  activate: "shell:activate",
  agentDelete: "shell:agent-delete",
  chatHistory: "shell:chat-history",
  chatSend: "shell:chat-send",
  chatInterrupt: "shell:chat-interrupt",
  chatCompact: "shell:chat-compact",
  memory: "shell:memory",
  memoryView: "shell:memory-view",
  memoryActivity: "shell:memory-activity",
  memoryHealth: "shell:memory-health",
  memoryHealthChanged: "shell:memory-health-changed",
  memoryRetry: "shell:memory-retry",
  chatEvent: "shell:chat-event",
  agentProcess: "shell:agent-process",
  agentRestart: "shell:agent-restart",
  agentProcessEvent: "shell:agent-process-event",
  work: "shell:work",
  tasksChanged: "shell:tasks-changed",
  inbox: "shell:inbox",
  inboxEvent: "shell:inbox-event",
  schedule: "shell:schedule",
  scheduleChanged: "shell:schedule-changed",
} as const;

/** A main agent's process, as the chat panel shows it. */
export interface AgentProcessState {
  agentId: string;
  state: "starting" | "running" | "stopping" | "offline";
  lastFailure: string | null;
  /** Offline, but an automatic restart is scheduled. */
  restarting: boolean;
}

export interface CheckResult {
  state: "pending" | "pass" | "warning" | "fail";
  detail: string;
}

export interface StartupStatus {
  checks: ({ id: string; label: string } & CheckResult)[];
}

export interface Folder {
  id: string;
  path: string;
}

export interface ChatAgent {
  id: string;
  name: string;
  runtime?: Draft["runtime"];
  color?: Draft["color"];
  effort?: Draft["effort"];
  staticAvatar?: boolean;
}

export type AgentEdit = {
  draft: Omit<Draft, "revisionId">;
  folders: (Folder & { mode: Draft["folders"][number]["mode"] })[];
};

export type AvatarAsset = {
  bytes: Uint8Array<ArrayBuffer>;
  ext: (typeof avatarExt.options)[number];
};

export type Activation = { agent: ChatAgent } | { error: string };

/** A deleted agent, with a warning when its home folder stayed in place. */
export type Deletion = { deleted: true; warning?: string } | { error: string };

export type InboxEvent = {
  kind: "changed";
  sound: false | SoundId;
  available?: boolean;
};

export interface Shell {
  inbox<R extends InboxRequest>(
    request: R,
  ): Promise<z.infer<(typeof inboxReplies)[R["kind"]]>>;
  onInboxEvent(listener: (event: InboxEvent) => void): () => void;
  runtimeInstalls(): Promise<RuntimeInstalls | undefined>;
  runtimeUpdate(action: RuntimeUpdateAction): Promise<void>;
  onRuntimeInstallsChanged(listener: () => void): () => void;
  runtimes(): Promise<RuntimeState>;
  onRuntimesChanged(
    listener: (event: RuntimeAccountsChanged) => void,
  ): () => void;
  /** Unread replies in one chat of an active project. */
  chatUnread(agentId: string, chatId: string): Promise<boolean>;
  usage(): Promise<UsageSnapshot>;
  onUsageChanged(listener: () => void): () => void;
  runtimeAction(action: RuntimeAction): Promise<{ error?: string }>;
  checks(): Promise<StartupStatus>;
  retry(): Promise<void>;
  agents(): Promise<ChatAgent[]>;
  folder(): Promise<Folder | null>;
  agentEdit(id: string): Promise<AgentEdit | null>;
  avatarRead(
    id: string,
    state: (typeof avatarState.options)[number],
  ): Promise<AvatarAsset | null>;
  avatarStage(input: {
    state: (typeof avatarState.options)[number];
    ext: (typeof avatarExt.options)[number];
    bytes: ArrayBuffer;
  }): Promise<string | null>;
  avatarDiscard(id: string): Promise<void>;
  memoryDegraded(): Promise<boolean>;
  onMemoryHealth(listener: (degraded: boolean) => void): () => void;
  retryMemory(): Promise<void>;
  memory(request: MemoryRequest): Promise<unknown>;
  memoryView<R extends MemoryViewRequest>(
    request: R,
  ): Promise<MemoryViewResponse[R["kind"]]>;
  onMemoryActivity(listener: (activity: MemoryActivity) => void): () => void;
  /** The newest page of one of the agent's chats, or the page before
   *  `before`. */
  chatHistory(
    agentId: string,
    chatId: string,
    before?: number,
  ): Promise<ChatPage>;
  /** Projects, chats and the task board of one agent. */
  work<R extends WorkRequest>(request: R): Promise<WorkResult<R["kind"]>>;
  /** An agent's board or projects changed (by the user or the agent). */
  onTasksChanged(listener: (agentId: string | null) => void): () => void;
  /** One agent's schedule (the Schedule tab), or the scheduler's state. */
  schedule<R extends ScheduleRequest>(
    request: R,
  ): Promise<ScheduleResult<R["kind"]>>;
  /** An agent's schedule or its chats' scheduler marks changed. */
  onScheduleChanged(listener: (change: ScheduleChanged) => void): () => void;
  chatSend(request: ChatRequest): Promise<void>;
  chatInterrupt(agentId: string, turnId: string): Promise<void>;
  /** Compacts the chat in place; its events arrive as chat events. */
  chatCompact(agentId: string, chatId: string): Promise<void>;
  onChatEvent(listener: (event: ChatEvent) => void): () => void;
  agentProcess(agentId: string): Promise<AgentProcessState | null>;
  agentRestart(agentId: string): Promise<boolean>;
  onAgentProcess(listener: (state: AgentProcessState) => void): () => void;
  activate(draft: Draft): Promise<Activation>;
  agentDelete(agentId: string): Promise<Deletion>;
}
