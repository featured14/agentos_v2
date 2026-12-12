import { z } from "zod";
import { runtimeId, type RuntimeId } from "./runtimes";

export const runtimeUpdateAction = z
  .strictObject({
    type: z.enum([
      "check-updates",
      "install",
      "apply-update",
      "rollback",
      "repair",
    ]),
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
  };
  previous?: { version: string };
  channel: "stable";
  checking?: boolean;
  setupRequired?: boolean;
  update?: {
    version: string;
    phase: "downloading" | "verifying" | "ready" | "failed";
    progress?: number;
    error?: string;
  };
  waiting?: "apply-update" | "rollback";
  lastCheckedAt?: string;
  checkError?: string;
  error?: string;
  newerThanTested?: boolean;
  rolledBack?: boolean;
  diskBytes: number;
  activeTurns: number;
};
export type RuntimeInstalls = Record<RuntimeId, RuntimeInstall>;
