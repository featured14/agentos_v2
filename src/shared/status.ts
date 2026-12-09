import type { SubagentStatus } from "./agent-protocol";

export interface AgentStatus {
  id: string;
  pid: number | null;
  state: "starting" | "running" | "stopping" | "offline";
  subagents: SubagentStatus[];
  queued: number;
  lastFailure: string | null;
}

export interface CoreStatus {
  modules: { id: string; version: string; health: string }[];
  agents: AgentStatus[];
}

export const statusChannel = "core:status";
export const stopChannel = "core:stop";
