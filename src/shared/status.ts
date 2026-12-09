export interface Limits {
  concurrent: number;
  queued: number;
  rssMiB: number;
  cpuPercent: number;
  wallMs: number;
  heapMiB: number;
}

export interface Usage {
  rssMiB: number;
  cpuPercent: number | null;
}

export interface AgentStatus {
  id: string;
  pid: number | null;
  state: "starting" | "running" | "stopping" | "offline";
  active: number;
  queued: number;
  usage: Usage | null;
  lastFailure: string | null;
  limits: Limits;
}

export interface CoreStatus {
  modules: { id: string; version: string; health: string }[];
  agents: AgentStatus[];
}

export const statusChannel = "core:status";
