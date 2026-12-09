import type { avatarExt, avatarState, Draft } from "./draft";

import type { RuntimeAction, RuntimeState } from "./runtimes";

export const channels = {
  runtimes: "shell:runtimes",
  runtimeAction: "shell:runtime-action",
  checks: "shell:checks",
  retry: "shell:retry",
  agents: "shell:agents",
  folder: "shell:folder",
  avatarStage: "shell:avatar-stage",
  avatarDiscard: "shell:avatar-discard",
  activate: "shell:activate",
} as const;

export interface CheckResult {
  state: "pending" | "pass" | "warning" | "fail";
  detail: string;
}

export interface StartupStatus {
  runtimes: "shell:runtimes";
  runtimeAction: "shell:runtime-action";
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
  runtimes(): Promise<RuntimeState>;
  runtimeAction(action: RuntimeAction): Promise<{ error?: string }>;
  checks(): Promise<StartupStatus>;
  retry(): Promise<void>;
  agents(): Promise<ChatAgent[]>;
  folder(): Promise<Folder | null>;
  avatarStage(input: {
    state: (typeof avatarState.options)[number];
    ext: (typeof avatarExt.options)[number];
    bytes: ArrayBuffer;
  }): Promise<string | null>;
  avatarDiscard(id: string): Promise<void>;
  activate(draft: Draft): Promise<Activation>;
}
