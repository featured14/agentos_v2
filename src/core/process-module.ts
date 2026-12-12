import { spawn, type ChildProcess } from "node:child_process";
import type { Bus } from "./bus";
import type { Module } from "./modules";
import { reapGroup } from "./process-group";
import { watchLiveness, type LivenessOptions } from "./liveness";

export interface ProcessStatus {
  state: "offline" | "starting" | "running" | "stopping";
  pid: number | null;
  lastFailure: string | null;
  /** Offline, but an automatic restart is scheduled. */
  restarting: boolean;
}

type Send = ConstructorParameters<typeof Bus>[0];

export interface ProcessModuleOptions<Request, Reply, Event, Inbound, Out> {
  /** The bundled entry script, run with ELECTRON_RUN_AS_NODE. */
  entry: string;
  executable?: string;
  /** Extra environment (never credentials). */
  env?: NodeJS.ProcessEnv;
  /** The kernel's end of the private bus. */
  bus(send: Send): Bus<Request, Reply, Event, Inbound, Out>;
  /** The first request; the child is running once `ready` accepts the reply. */
  hello: Request;
  ready(reply: Reply): boolean;
  /** Serves the child's requests. */
  serve?(request: Inbound): Out | Promise<Out>;
  onEvent?(event: Event): void;
  onStatus?(status: Readonly<ProcessStatus>): void;
  /** Automatic restarts before it stays offline; the count resets after
   *  `stableMs` of running. */
  maxRestarts?: number;
  stableMs?: number;
  restartDelayMs?: number;
  termGraceMs?: number;
  liveness?: LivenessOptions;
}

/**
 * A module that runs in its own supervised process: a Node-mode child that
 * leads its own POSIX process group, reached over a private typed bus. It
 * restarts after a crash within a budget, reaps its whole group when it
 * stops, and reports `degraded` while it is not running, so the rest of the
 * app keeps working. Health: running is healthy; starting, restarting or a
 * spent budget is degraded.
 */
export class ProcessModule<
  Request,
  Reply,
  Event,
  Inbound,
  Out,
> implements Module {
  readonly status: ProcessStatus = {
    state: "offline",
    pid: null,
    lastFailure: null,
    restarting: false,
  };
  private child?: ChildProcess;
  private bus?: Bus<Request, Reply, Event, Inbound, Out>;
  private cleanup?: Promise<boolean>;
  private failures = 0;
  private disabled = true;
  private retry?: NodeJS.Timeout;
  private unwatch?: () => void;

  constructor(
    private options: ProcessModuleOptions<Request, Reply, Event, Inbound, Out>,
  ) {}

  private changed() {
    this.options.onStatus?.(this.status);
  }

  start(): void {
    if (this.child || this.cleanup || this.retry || this.status.pid !== null)
      return;
    this.disabled = false;
    this.failures = 0;
    this.spawn();
  }

  private spawn(): void {
    if (this.disabled || this.child || this.cleanup || this.status.pid !== null)
      return;
    this.retry = undefined;
    this.status.restarting = false;
    this.status.state = "starting";
    const child = spawn(
      this.options.executable ?? process.execPath,
      [this.options.entry],
      {
        detached: true,
        stdio: ["ignore", "ignore", "inherit", "ipc"],
        env: { ...this.options.env, ELECTRON_RUN_AS_NODE: "1" },
      },
    );
    this.child = child;
    const bus = this.options.bus((frame) => {
      if (!child.connected) throw new Error("Process disconnected");
      child.send(frame, (error) => {
        if (error && this.child === child) this.fail("IPC send failed");
      });
    });
    this.bus = bus;
    this.status.pid = child.pid ?? null;
    this.changed();
    bus.onRequest = (request) => {
      if (!this.options.serve) throw new Error("No services");
      return this.options.serve(request);
    };
    bus.onEvent = (event) => this.options.onEvent?.(event);
    child.on("message", (message) => {
      void bus.receive(message).catch(() => {
        if (this.child === child) this.fail("IPC failure");
      });
    });
    child.once("error", () => {
      if (this.child === child) this.fail("Spawn failure");
    });
    child.once("exit", () => {
      if (this.child === child) this.fail("Exited");
    });
    child.once("disconnect", () => {
      bus.close();
      if (this.child === child) this.fail("Disconnected");
    });
    void bus
      .call(this.options.hello, 10_000)
      .then((reply) => {
        if (!this.options.ready(reply)) throw new Error("Invalid hello");
        if (this.bus !== bus || this.status.state !== "starting") return;
        this.status.state = "running";
        let responsiveSince = performance.now();
        this.unwatch = watchLiveness(
          (ms) => bus.ping(ms),
          () => this.fail("Heartbeat missed"),
          this.options.liveness,
          (healthy) => {
            if (!healthy) responsiveSince = performance.now();
            else if (
              performance.now() - responsiveSince >=
              (this.options.stableMs ?? 30_000)
            )
              this.failures = 0;
          },
        );
        this.changed();
      })
      .catch(() => {
        if (this.bus === bus) this.fail("Startup failed");
      });
  }

  private fail(reason: string): void {
    if (!this.child || this.cleanup || this.status.state === "stopping") return;
    this.status.lastFailure = reason;
    void this.end().then((clean) => {
      if (
        clean &&
        !this.disabled &&
        this.failures++ < (this.options.maxRestarts ?? 2)
      ) {
        this.status.restarting = true;
        this.retry = setTimeout(
          () => this.spawn(),
          this.options.restartDelayMs ?? 500,
        );
      }
      this.changed();
    });
  }

  /** Starts it again after it stopped for good (the user's Try again). */
  restart(): boolean {
    if (this.status.state !== "offline" || this.status.restarting) return false;
    if (this.cleanup || this.status.pid !== null) return false;
    this.status.lastFailure = null;
    this.start();
    return true;
  }

  request(request: Request, timeoutMs?: number | null): Promise<Reply> {
    if (this.status.state !== "running" || !this.bus)
      return Promise.reject(new Error("Process offline"));
    return this.bus.call(request, timeoutMs);
  }

  health(): "healthy" | "degraded" {
    return this.status.state === "running" ? "healthy" : "degraded";
  }

  async stop(): Promise<void> {
    this.disabled = true;
    clearTimeout(this.retry);
    this.retry = undefined;
    this.status.restarting = false;
    if ((this.child || this.status.pid !== null) && !(await this.end()))
      throw new Error("Process group could not be stopped");
    if (this.status.pid !== null)
      throw new Error("Process group could not be stopped");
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
    this.cleanup = (
      pid === null
        ? Promise.resolve(true)
        : reapGroup(pid, this.options.termGraceMs ?? 3000)
    )
      .catch(() => false)
      .then((clean) => {
        this.child = undefined;
        this.cleanup = undefined;
        Object.assign(this.status, {
          pid: clean ? null : pid,
          state: "offline",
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

/** The child's end: a bus over the parent IPC channel. When the parent
 *  goes, the child exits (it leads its own group, so nothing outlives it). */
export function childBus<Request, Reply, Event, Inbound, Out>(
  create: (send: Send) => Bus<Request, Reply, Event, Inbound, Out>,
) {
  const bus = create((frame) => {
    if (process.connected) process.send?.(frame, () => {});
  });
  process.on("message", (message) => void bus.receive(message));
  process.on("disconnect", () => process.exit(0));
  return bus;
}
