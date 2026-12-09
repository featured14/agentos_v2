import { spawn, type ChildProcess } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import type { AgentRequest } from "../shared/agent-protocol";
import type { AgentStatus, Limits } from "../shared/status";
import { agentBus } from "./agent-bus";
import { Governor, type ResourceBackend } from "./resources";

export class AgentProcess {
  readonly status: AgentStatus;
  private child?: ChildProcess;
  private bus?: ReturnType<typeof agentBus>;
  private governor = new Governor();
  private cleanup?: Promise<boolean>;
  private failures = 0;
  private disabled = false;
  private retry?: NodeJS.Timeout;

  constructor(
    id: string,
    limits: Limits,
    private executable: string,
    private entry: string,
    private resources: ResourceBackend,
    private maxRestarts: number,
  ) {
    this.status = {
      id,
      limits,
      pid: null,
      state: "offline",
      active: 0,
      queued: 0,
      usage: null,
      lastFailure: null,
    };
  }

  start(): void {
    if (this.disabled || this.child || this.cleanup) return;
    this.status.state = "starting";
    this.governor = new Governor();
    const child = spawn(
      this.executable,
      [`--max-old-space-size=${this.status.limits.heapMiB}`, this.entry],
      {
        detached: true,
        stdio: ["ignore", "ignore", "ignore", "ipc"],
        env: { ELECTRON_RUN_AS_NODE: "1" },
      },
    );
    this.child = child;
    const bus = agentBus((frame) => {
      if (!child.connected) throw new Error("Agent disconnected");
      child.send(frame, (error) => {
        if (error && this.child === child) this.fail("Agent IPC send failed");
      });
    });
    this.bus = bus;
    this.status.pid = child.pid ?? null;
    bus.onEvent = ({ active, queued, wallExpired }) => {
      if (this.status.state === "stopping") return;
      Object.assign(this.status, { active, queued });
      if (wallExpired) this.fail("Run wall-time limit");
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
      .call({ type: "start", limits: this.status.limits })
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

  sample(
    table: Awaited<ReturnType<ResourceBackend["snapshot"]>>,
    now: number,
  ): void {
    const { pid, state, limits } = this.status;
    if (!pid || (state !== "running" && state !== "starting")) return;
    const members = table.filter((member) => member.group === pid);
    // An in-flight snapshot may precede process creation.
    if (!members.length) return;
    const { usage, reason, throttle } = this.governor.sample(
      members,
      now,
      limits,
    );
    this.status.usage = usage;
    if (reason) this.fail(reason);
    else if (throttle) this.resources.deprioritize(members);
  }

  fail(reason: string): void {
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
    if (this.child) await this.end();
  }

  private end(): Promise<boolean> {
    if (this.cleanup) return this.cleanup;
    this.status.state = "stopping";
    this.bus?.close();
    this.bus = undefined;
    const pid = this.status.pid;
    this.cleanup = this.reap(pid)
      .catch(() => false)
      .then((clean) => {
        this.child = undefined;
        this.cleanup = undefined;
        Object.assign(this.status, {
          pid: clean ? null : pid,
          state: "offline",
          active: 0,
          queued: 0,
          usage: null,
        });
        if (!clean) {
          this.disabled = true;
          this.status.lastFailure = "Group cleanup could not be verified";
        }
        return clean;
      });
    return this.cleanup;
  }

  private async reap(pid: number | null): Promise<boolean> {
    if (!pid) return true;
    this.resources.signal(pid, "SIGTERM");
    await delay(150);
    try {
      if (
        !(await this.resources.snapshot()).some(
          (member) => member.group === pid,
        )
      )
        return true;
    } catch {
      /* Still escalate if the sampler is unavailable. */
    }
    this.resources.signal(pid, "SIGKILL");
    for (let attempt = 0; attempt < 5; attempt++) {
      if (
        !(await this.resources.snapshot()).some(
          (member) => member.group === pid,
        )
      )
        return true;
      await delay(50);
    }
    return false;
  }
}
