import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import type {
  AgentEvent,
  AgentRequest,
  RunSettings,
} from "../shared/agent-protocol";

type Job = Omit<Extract<AgentRequest, { type: "run" }>, "count" | "type">;

interface Run {
  child: ChildProcess;
  deadline?: NodeJS.Timeout;
  escalation?: NodeJS.Timeout;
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
    if (run.escalation) return true;
    clearTimeout(run.deadline);
    if (!run.child.kill("SIGTERM")) return false;
    run.escalation = setTimeout(() => run.child.kill("SIGKILL"), 150);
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
                stopping: run.escalation !== undefined,
              },
            ],
      ),
      queued: this.queued.length,
    });
  }

  private pump(): void {
    while (this.active.size < this.settings.concurrent) {
      const job = this.queued.shift();
      if (!job) break;
      const child = spawn(
        process.execPath,
        [join(__dirname, "workload.js"), job.work, String(job.durationMs)],
        { stdio: "ignore" },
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
        clearTimeout(run.escalation);
        this.active.delete(id);
        this.pump();
      });
    }
    this.publish();
  }
}
