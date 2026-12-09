import type { SubagentStatus } from "./agent-protocol";

export interface AgentStatus {
  id: string;
  pid: number | null;
  state: "starting" | "running" | "stopping" | "offline";
  subagents: SubagentStatus[];
  queued: number;
  lastFailure: string | null;
}

export type ModuleHealth = "healthy" | "degraded" | "offline";
