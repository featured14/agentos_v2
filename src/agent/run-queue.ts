import { spawn, type ChildProcess } from "node:child_process";
import { join } from "node:path";
import type { Limits } from "../shared/status";
import type { AgentEvent, AgentRequest } from "../shared/agent-protocol";

type Job = Omit<Extract<AgentRequest, { type: "run" }>, "count" | "type">;

export class RunQueue {
  private queued: Job[] = [];
  private active = new Set<ChildProcess>();
  private wallExpired = 0;

  constructor(
    private limits: Limits,
    private report: (event: AgentEvent) => void,
  ) {}

  submit(count: number, job: Job): number {
    if (this.wallExpired !== 0) return 0;
    const accepted = Math.min(
      count,
      this.limits.concurrent -
        this.active.size +
        this.limits.queued -
        this.queued.length,
    );
    for (let i = 0; i < accepted; i++) this.queued.push(job);
    this.pump();
    return accepted;
  }

  private publish(): void {
    this.report({
      active: this.active.size,
      queued: this.queued.length,
      wallExpired: this.wallExpired,
    });
  }

  private pump(): void {
    while (
      this.wallExpired === 0 &&
      this.active.size < this.limits.concurrent
    ) {
      const job = this.queued.shift();
      if (!job) break;
      const child = spawn(
        process.execPath,
        [
          `--max-old-space-size=${this.limits.heapMiB}`,
          join(__dirname, "workload.js"),
          job.work,
          String(job.durationMs),
        ],
        { stdio: "ignore" },
      );
      this.active.add(child);
      const timer = setTimeout(() => {
        this.wallExpired++;
        this.queued = [];
        this.publish();
      }, this.limits.wallMs);
      child.on("error", () => {
        /* close also fires on spawn failure */
      });
      child.once("close", () => {
        clearTimeout(timer);
        this.active.delete(child);
        this.pump();
      });
    }
    this.publish();
  }
}
