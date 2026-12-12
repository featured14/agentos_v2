import { spawn, type ChildProcess } from "node:child_process";
import type { HostRequest } from "../agent/protocol";
import type {
  AgentRequest,
  AgentSettings,
  ChatSettings,
  TurnRelay,
} from "../shared/agent-protocol";
import type { AgentStatus } from "../shared/status";
import { agentBus } from "./agent-bus";
import { reapGroup } from "./process-group";
import { watchLiveness } from "./liveness";

/** Kernel callbacks shared by every agent host of a supervisor. */
export interface AgentHooks {
  /** Extra environment for the host process (never credentials). */
  env?: NodeJS.ProcessEnv;
  /** Chat runtime settings, for agents that run chat turns. */
  chat?(agentId: string): ChatSettings | undefined;
  /** Serves a host's request; scoped to that host's agent. */
  host?(agentId: string, request: HostRequest): Promise<unknown>;
  onTurn?(agentId: string, relay: TurnRelay): void;
  onStatus?(status: Readonly<AgentStatus>): void;
}

export class AgentProcess {
  readonly status: AgentStatus;
  private child?: ChildProcess;
  private bus?: ReturnType<typeof agentBus>;
  private cleanup?: Promise<boolean>;
  private failures = 0;
  private disabled = false;
  private retry?: NodeJS.Timeout;
  private unwatch?: () => void;
  private waiters = new Set<() => void>();

  constructor(
    id: string,
    private settings: AgentSettings,
    private executable: string,
    private entry: string,
    private hooks: AgentHooks = {},
  ) {
    this.status = {
      id,
      pid: null,
      state: "offline",
      subagents: [],
      queued: 0,
      lastFailure: null,
      restarting: false,
    };
  }

  private changed(): void {
    this.hooks.onStatus?.(this.status);
    for (const wake of this.waiters) wake();
  }

  private start(): void {
    if (this.disabled || this.child || this.cleanup) return;
    this.retry = undefined;
    this.status.restarting = false;
    this.status.state = "starting";
    const id = this.status.id;
    const child = spawn(this.executable, [this.entry], {
      detached: true,
      stdio: ["ignore", "ignore", "ignore", "ipc"],
      env: { ...this.hooks.env, ELECTRON_RUN_AS_NODE: "1" },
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
    this.changed();
    bus.onRequest = (request) => {
      if (!this.hooks.host) throw new Error("No kernel services");
      return this.hooks.host(id, request);
    };
    bus.onEvent = (event) => {
      if (!("type" in event)) {
        if (this.status.state === "stopping") return;
        Object.assign(this.status, event);
      } else this.hooks.onTurn?.(id, event);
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
    const chat = this.hooks.chat?.(id);
    void bus
      .call({
        type: "start",
        settings: { concurrent, queued, termGraceMs },
        ...(chat && { chat }),
      })
      .then((reply) => {
        if (reply.type !== "ready") throw new Error("Invalid readiness reply");
        if (this.bus === bus && this.status.state === "starting") {
          this.status.state = "running";
          let responsiveSince = performance.now();
          this.unwatch = watchLiveness(
            (ms) => bus.ping(ms),
            () => this.fail("Agent heartbeat missed"),
            {},
            (healthy) => {
              if (!healthy) responsiveSince = performance.now();
              else if (performance.now() - responsiveSince >= 30_000)
                this.failures = 0;
            },
          );
          this.changed();
        }
      })
      .catch(() => {
        if (this.bus === bus) this.fail("Agent startup failed");
      });
  }

  request(
    request: Exclude<AgentRequest, { type: "start" }>,
    timeoutMs?: number | null,
  ) {
    if (this.status.state !== "running" || !this.bus)
      return Promise.reject(new Error("Agent offline"));
    return this.bus.call(request, timeoutMs);
  }

  /** Resolves true once the host is running, or false after `timeoutMs` or
   *  when it went offline without a pending restart. */
  whenRunning(timeoutMs: number): Promise<boolean> {
    return new Promise((resolve) => {
      const check = () => {
        const { state } = this.status;
        const settled =
          state === "running" ||
          (state === "offline" && !this.retry && !this.cleanup);
        if (!settled) return;
        finish(state === "running");
      };
      const finish = (running: boolean) => {
        clearTimeout(timer);
        this.waiters.delete(check);
        resolve(running);
      };
      const timer = setTimeout(() => finish(false), timeoutMs);
      this.waiters.add(check);
      check();
    });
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
        this.status.restarting = true;
      }
      this.changed();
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
    this.retry = undefined;
    this.status.restarting = false;
    this.disabled = false;
    this.failures = 0;
    this.status.lastFailure = null;
    this.start();
    return true;
  }

  async stop(): Promise<void> {
    this.disabled = true;
    clearTimeout(this.retry);
    this.retry = undefined;
    this.status.restarting = false;
    if (this.child && !(await this.end()))
      throw new Error("Agent group could not be stopped");
    if (this.status.pid !== null)
      throw new Error("Agent group could not be stopped");
    this.changed();
  }

  private end(): Promise<boolean> {
    if (this.cleanup) return this.cleanup;
    this.unwatch?.();
    this.unwatch = undefined;
    this.status.state = "stopping";
    this.changed();
    this.bus?.close();
    this.bus = undefined;
    const pid = this.status.pid;
    // The host's group includes its runtime CLIs and their tools.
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
