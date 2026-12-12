import { z } from "zod";
import { runtimeId, type RuntimeId } from "./runtimes";

export const runtimeUpdateAction = z
  .strictObject({
    type: z.enum(["check-updates", "install", "apply-update", "rollback"]),
    runtime: runtimeId.optional(),
  })
  .refine(
    ({ type, runtime }) =>
      runtime !== undefined ||
      type === "check-updates" ||
      type === "apply-update",
  );

export type RuntimeUpdateAction = z.infer<typeof runtimeUpdateAction>;
export type RuntimeInstall = {
  runtime: RuntimeId;
  phase: "missing" | "installing" | "ready" | "repairing" | "error";
  current?: {
    version: string;
    path: string;
    target: string;
    verifiedAt: string;
    quarantined: boolean;
    source: string;
  };
  previous?: { version: string };
  channel: "stable";
  checking?: boolean;
  setupRequired?: boolean;
  update?: {
    version: string;
    phase: "downloading" | "verifying" | "ready" | "retry" | "failed";
    progress?: number;
    error?: string;
  };
  waiting?: { version: string };
  latestVersion?: string;
  lastCheckedAt?: string;
  checkError?: string;
  error?: string;
  newerThanTested?: boolean;
  rolledBack?: boolean;
  diskBytes: number;
  activeTurns: number;
};
export type RuntimeInstalls = Record<RuntimeId, RuntimeInstall>;
