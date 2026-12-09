import { spawn, type ChildProcess } from "node:child_process";
import type { AgentRequest, AgentSettings } from "../shared/agent-protocol";
import type { AgentStatus } from "../shared/status";
import { agentBus } from "./agent-bus";
import { reapGroup } from "./process-group";

export class AgentProcess {
  readonly status: AgentStatus;
  private child?: ChildProcess;
  private bus?: ReturnType<typeof agentBus>;
  private cleanup?: Promise<boolean>;
  private failures = 0;
  private disabled = false;
  private stable?: NodeJS.Timeout;
  private retry?: NodeJS.Timeout;

  constructor(
    id: string,
    private settings: AgentSettings,
    private executable: string,
    private entry: string,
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

  private start(): void {
    if (this.disabled || this.child || this.cleanup) return;
    this.retry = undefined;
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
    const { concurrent, queued, termGraceMs } = this.settings;
    void bus
      .call({ type: "start", settings: { concurrent, queued, termGraceMs } })
      .then((reply) => {
        if (reply.type !== "ready") throw new Error("Invalid readiness reply");
        if (this.bus === bus && this.status.state === "starting") {
          this.status.state = "running";
          this.stable = setTimeout(() => {
            this.failures = 0;
          }, 30_000);
        }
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
      if (
        clean &&
        !this.disabled &&
        this.failures++ < this.settings.maxRestarts
      ) {
        this.retry = setTimeout(() => this.start(), 500);
      }
    });
  }

  restart(): boolean {
    if (
      this.status.state !== "offline" ||
      this.status.pid !== null ||
      this.cleanup
    )
      return false;
    clearTimeout(this.retry);
    this.disabled = false;
    this.failures = 0;
    this.status.lastFailure = null;
    this.start();
    return true;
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
    clearTimeout(this.stable);
    this.status.state = "stopping";
    this.bus?.close();
    this.bus = undefined;
    const pid = this.status.pid;
    this.cleanup = (
      pid === null
        ? Promise.resolve(true)
        : reapGroup(pid, this.settings.termGraceMs)
    )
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
}
