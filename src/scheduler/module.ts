import { z } from "zod";
import { Bus } from "../core/bus";
import type { Manifest, Module } from "../core/modules";
import { ProcessModule, type ProcessStatus } from "../core/process-module";
import type { SchedulerState } from "../shared/schedule";
import type { loadStorage } from "../storage/module";
import {
  kernelRequest,
  schedulerEvent,
  schedulerRequest,
  type DeliverStatus,
  type KernelRequest,
  type SchedulerEvent,
  type SchedulerRequest,
  type ToolCaller,
  type ToolOp,
} from "./protocol";
import type { DueRun } from "./storage";

export const schedulerManifest: Manifest = {
  id: "scheduler",
  version: "0.1.0",
  dependencies: ["storage"],
  provides: ["schedule.engine"],
  requires: ["runtime.storage"],
};

/** How the Schedule tab sees the process. */
export function schedulerState(
  status: Readonly<ProcessStatus>,
): SchedulerState {
  return {
    state:
      status.state === "running"
        ? "running"
        : // Being reaped after a crash: a restart may follow.
          status.restarting || status.state === "stopping"
          ? "restarting"
          : status.state === "starting"
            ? "starting"
            : "stopped",
  };
}

/**
 * The kernel's side of the scheduler: it supervises the scheduler process
 * and only forwards. The process's storage requests go to the storage
 * worker unchanged (they are schedule requests by schema); a due run goes
 * to `deliver`, which shows a reminder card or starts a wake-up turn.
 */
export function loadScheduler(options: {
  entry: string;
  env?: NodeJS.ProcessEnv;
  storage: Pick<ReturnType<typeof loadStorage>, "schedule">;
  deliver(run: DueRun): Promise<DeliverStatus>;
  /** Runs being delivered or running now. */
  live(): string[];
  changed(event: SchedulerEvent): void;
  onStatus?(state: SchedulerState): void;
}) {
  const process = new ProcessModule<
    SchedulerRequest,
    unknown,
    SchedulerEvent,
    KernelRequest,
    unknown
  >({
    entry: options.entry,
    env: options.env,
    bus: (send) =>
      new Bus<
        SchedulerRequest,
        unknown,
        SchedulerEvent,
        KernelRequest,
        unknown
      >(send, schedulerRequest, z.unknown(), schedulerEvent, kernelRequest),
    hello: { type: "start" },
    ready: (reply) =>
      typeof reply === "object" &&
      reply !== null &&
      "type" in reply &&
      reply.type === "ready",
    async serve(request) {
      switch (request.type) {
        case "storage":
          return options.storage.schedule(request.request);
        case "deliver":
          return options.deliver(request.run);
        case "live":
          return { runs: options.live().slice(0, 100) };
      }
    },
    onEvent: (event) => options.changed(event),
    onStatus: (status) => options.onStatus?.(schedulerState(status)),
  });
  const module: Module = {
    start: () => process.start(),
    stop: () => process.stop(),
    health: () => process.health(),
  };
  return {
    module,
    state: () => schedulerState(process.status),
    /** The process's pid while it runs (diagnostics and tests). */
    pid: () => process.status.pid,
    /** Starts the process again after it stopped for good. */
    retry: () => {
      process.restart();
      return schedulerState(process.status);
    },
    /** Due times may have changed; with an agent, its turn just ended. */
    poke(agentId?: string) {
      if (process.status.state !== "running") return;
      void process
        .request({ type: "poke", ...(agentId && { agentId }) })
        .catch(() => undefined);
    },
    tool: (caller: ToolCaller, op: ToolOp) =>
      process.request({ type: "tool", caller, op }, 20_000),
    ui: (request: unknown) => process.request({ type: "ui", request }, 15_000),
  };
}
export type Scheduler = ReturnType<typeof loadScheduler>;
