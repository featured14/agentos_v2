import type { Limits } from "../shared/status";
import { limitsSchema } from "../shared/agent-protocol";
import { AgentProcess } from "./agent-process";
import { posixResources, type ResourceBackend } from "./resources";

export class Supervisor {
  private agents = new Map<string, AgentProcess>();
  private timer?: NodeJS.Timeout;
  private running = false;
  private samplingFailures = 0;

  constructor(
    private executable: string,
    private entry: string,
    private resources: ResourceBackend = posixResources,
    private interval = 500,
  ) {}

  add(id: string, limits: Limits, maxRestarts = 2): AgentProcess {
    if (this.agents.has(id) || this.running)
      throw new Error("Cannot register agent");
    const agent = new AgentProcess(
      id,
      limitsSchema.parse(limits),
      this.executable,
      this.entry,
      this.resources,
      maxRestarts,
    );
    this.agents.set(id, agent);
    return agent;
  }

  get status() {
    return Array.from(this.agents.values(), (agent) => agent.status);
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    for (const agent of this.agents.values()) agent.start();
    void this.sample();
  }

  async stop(): Promise<void> {
    this.running = false;
    clearTimeout(this.timer);
    await Promise.all(
      Array.from(this.agents.values(), (agent) => agent.stop()),
    );
  }

  private async sample(): Promise<void> {
    try {
      const table = await this.resources.snapshot();
      if (!this.running) return;
      this.samplingFailures = 0;
      const now = performance.now();
      for (const agent of this.agents.values()) agent.sample(table, now);
    } catch {
      if (++this.samplingFailures >= 3 && this.running) {
        for (const agent of this.agents.values())
          agent.fail("Resource sampling failed");
      }
    } finally {
      if (this.running)
        this.timer = setTimeout(() => {
          void this.sample();
        }, this.interval);
    }
  }
}
