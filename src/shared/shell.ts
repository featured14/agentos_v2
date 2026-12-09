import type { Draft } from "./draft";

export const channels = {
  checks: "shell:checks",
  retry: "shell:retry",
  agents: "shell:agents",
  folder: "shell:folder",
  activate: "shell:activate",
} as const;

export interface CheckResult {
  state: "pending" | "pass" | "warning" | "fail";
  detail: string;
}

export interface StartupStatus {
  checks: ({ id: string; label: string } & CheckResult)[];
  confirmationAvailable: boolean;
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
}

export type Activation = { agent: ChatAgent } | { error: string };

export interface Shell {
  checks(): Promise<StartupStatus>;
  retry(): Promise<void>;
  agents(): Promise<ChatAgent[]>;
  folder(): Promise<Folder | null>;
  activate(draft: Draft): Promise<Activation>;
}
