import { spawn, type ChildProcess } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import type { AgentRequest, RunSettings } from "../shared/agent-protocol";
import type { AgentStatus } from "../shared/status";
import { agentBus } from "./agent-bus";
import { signalGroup } from "./process-group";

export class AgentProcess {
  readonly status: AgentStatus;
  private child?: ChildProcess;
  private bus?: ReturnType<typeof agentBus>;
  private cleanup?: Promise<boolean>;
  private failures = 0;
  private disabled = false;
  private retry?: NodeJS.Timeout;

  constructor(
    id: string,
    private settings: RunSettings,
    private executable: string,
    private entry: string,
    private maxRestarts: number,
  ) {
    this.status = {
      id,
      pid: null,
      state: "offline",
      subagents: [],
      queued: 0,
      lastFailure: null,
    };
  }

  start(): void {
    if (this.disabled || this.child || this.cleanup) return;
    this.status.state = "starting";
    const child = spawn(this.executable, [this.entry], {
      detached: true,
      stdio: ["ignore", "ignore", "ignore", "ipc"],
      env: { ELECTRON_RUN_AS_NODE: "1" },
    });
    this.child = child;
    const bus = agentBus((frame) => {
      if (!child.connected) throw new Error("Agent disconnected");
      child.send(frame, (error) => {
        if (error && this.child === child) this.fail("Agent IPC send failed");
      });
    });
    this.bus = bus;
    this.status.pid = child.pid ?? null;
    bus.onEvent = ({ subagents, queued }) => {
      if (this.status.state === "stopping") return;
      Object.assign(this.status, { subagents, queued });
    };
    child.on("message", (message) => {
      void bus.receive(message).catch(() => {
        if (this.child === child) this.fail("Agent IPC failure");
      });
    });
    child.once("error", () => {
      if (this.child === child) this.fail("Agent spawn failure");
    });
    child.once("exit", () => {
      if (this.child === child) this.fail("Agent exited");
    });
    child.once("disconnect", () => {
      bus.close();
      if (this.child === child) this.fail("Agent disconnected");
    });
    void bus
      .call({ type: "start", settings: this.settings })
      .then((reply) => {
        if (reply.type !== "ready") throw new Error("Invalid readiness reply");
        if (this.bus === bus && this.status.state === "starting")
          this.status.state = "running";
      })
      .catch(() => {
        if (this.bus === bus) this.fail("Agent startup failed");
      });
  }

  request(request: Exclude<AgentRequest, { type: "start" }>) {
    if (this.status.state !== "running" || !this.bus)
      return Promise.reject(new Error("Agent offline"));
    return this.bus.call(request);
  }

  private fail(reason: string): void {
    if (!this.child || this.cleanup || this.status.state === "stopping") return;
    this.status.lastFailure = reason;
    void this.end().then((clean) => {
      if (clean && !this.disabled && this.failures++ < this.maxRestarts) {
        this.retry = setTimeout(() => this.start(), 500);
      }
    });
  }

  async stop(): Promise<void> {
    this.disabled = true;
    clearTimeout(this.retry);
    if (this.child && !(await this.end()))
      throw new Error("Agent group could not be stopped");
    if (this.status.pid !== null)
      throw new Error("Agent group could not be stopped");
  }

  private end(): Promise<boolean> {
    if (this.cleanup) return this.cleanup;
    this.status.state = "stopping";
    this.bus?.close();
    this.bus = undefined;
    const pid = this.status.pid;
    this.cleanup = this.reap(pid, this.child)
      .catch(() => false)
      .then((clean) => {
        this.child = undefined;
        this.cleanup = undefined;
        Object.assign(this.status, {
          pid: clean ? null : pid,
          state: "offline",
          subagents: [],
          queued: 0,
        });
        if (!clean) {
          this.disabled = true;
          this.status.lastFailure = "Group could not be stopped";
        }
        return clean;
      });
    return this.cleanup;
  }

  private async reap(
    pid: number | null,
    child?: ChildProcess,
  ): Promise<boolean> {
    if (pid === null) return true;
    // Register before sending TERM. On crash the child may already be reaped.
    const hostExited =
      child && child.exitCode === null && child.signalCode === null
        ? new Promise<boolean>((resolve) => {
            const onExit = () => {
              clearTimeout(timer);
              resolve(true);
            };
            const timer = setTimeout(() => {
              child.off("exit", onExit);
              resolve(false);
            }, 1500);
            child.once("exit", onExit);
          })
        : Promise.resolve(true);
    if (signalGroup(pid, "SIGTERM")) {
      await delay(150);
      signalGroup(pid, "SIGKILL");
    }
    return hostExited;
  }
}
