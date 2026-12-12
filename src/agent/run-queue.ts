import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import type {
  AgentEvent,
  AgentRequest,
  RunSettings,
} from "../shared/agent-protocol";

import { stopSubtree } from "./subtree";

type Job = Omit<Extract<AgentRequest, { type: "run" }>, "count" | "type">;

interface Run {
  child: ChildProcess;
  deadline?: NodeJS.Timeout;
  stopping?: boolean;
  closed?: boolean;
}

export class RunQueue {
  private queued: Job[] = [];
  private active = new Map<string, Run>();

  constructor(
    private settings: RunSettings,
    private report: (event: AgentEvent) => void,
  ) {}

  submit(count: number, job: Job): number {
    const accepted = Math.min(
      count,
      this.settings.concurrent -
        this.active.size +
        this.settings.queued -
        this.queued.length,
    );
    for (let i = 0; i < accepted; i++) this.queued.push(job);
    this.pump();
    return accepted;
  }

  stop(id: string): boolean {
    const run = this.active.get(id);
    if (
      !run?.child.pid ||
      run.child.exitCode !== null ||
      run.child.signalCode !== null
    )
      return false;
    if (run.stopping) return true;
    clearTimeout(run.deadline);
    run.stopping = true;
    void stopSubtree(
      run.child.pid,
      this.settings.termGraceMs,
      () =>
        run.child.exitCode === null &&
        run.child.signalCode === null &&
        !run.closed,
    )
      .then(() => {
        run.stopping = false;
        if (run.closed) this.finish(id);
        else this.publish();
      })
      .catch((error: unknown) => {
        // Keep the slot occupied when cleanup cannot be confirmed.
        console.warn("Could not confirm subagent cleanup", error);
      });
    this.publish();
    return true;
  }

  private publish(): void {
    this.report({
      subagents: Array.from(this.active).flatMap(([id, run]) =>
        run.child.pid === undefined
          ? []
          : [
              {
                id,
                pid: run.child.pid,
                stopping: run.stopping === true,
              },
            ],
      ),
      queued: this.queued.length,
    });
  }

  private finish(id: string): void {
    this.active.delete(id);
    this.pump();
  }

  private pump(): void {
    while (this.active.size < this.settings.concurrent) {
      const job = this.queued.shift();
      if (!job) break;
      const child = spawn(
        process.execPath,
        [join(__dirname, "workload.js"), job.work, String(job.durationMs)],
        { env: {}, stdio: "ignore" },
      );
      const id = randomUUID();
      const run: Run = { child };
      this.active.set(id, run);
      if (job.wallMs !== undefined)
        run.deadline = setTimeout(() => this.stop(id), job.wallMs);
      child.on("error", () => {
        /* close also fires on spawn failure */
      });
      child.once("close", () => {
        clearTimeout(run.deadline);
        run.closed = true;
        if (!run.stopping) this.finish(id);
      });
    }
    this.publish();
  }
}
