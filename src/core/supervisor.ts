import {
  agentSettings,
  controlCommand,
  type AgentSettingsInput,
} from "../shared/agent-protocol";
import { AgentProcess, type AgentHooks } from "./agent-process";

export class Supervisor {
  private agents = new Map<string, AgentProcess>();
  private running = false;

  constructor(
    private executable: string,
    private entry: string,
    readonly hooks: AgentHooks = {},
  ) {}

  /** Registers an agent host. Once the supervisor runs, it starts at once. */
  add(id: string, settings: AgentSettingsInput): AgentProcess {
    if (this.agents.has(id)) throw new Error("Cannot register agent");
    const agent = new AgentProcess(
      id,
      agentSettings.parse(settings),
      this.executable,
      this.entry,
      this.hooks,
    );
    this.agents.set(id, agent);
    if (this.running) agent.restart();
    return agent;
  }

  get(id: string): AgentProcess | undefined {
    return this.agents.get(id);
  }

  get ids() {
    return [...this.agents.keys()];
  }

  /** Stops an agent host and forgets it. */
  async remove(id: string): Promise<void> {
    const agent = this.agents.get(id);
    if (!agent) return;
    await agent.stop();
    if (this.agents.get(id) === agent) this.agents.delete(id);
  }

  get status() {
    return Array.from(this.agents.values(), (agent) => agent.status);
  }

  async control(command: unknown): Promise<boolean> {
    const target = controlCommand.parse(command);
    const agent = this.agents.get(target.agentId);
    if (!agent || !this.running) return false;
    if (target.type === "restartAgent") return agent.restart();
    if (target.type === "stopAgent") {
      await agent.stop();
      return true;
    }
    if (agent.status.state !== "running") return false;
    const reply = await agent.request({
      type: "stopSubagent",
      runId: target.runId,
    });
    return reply.type === "stopped" && reply.found;
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    for (const agent of this.agents.values()) agent.restart();
  }

  async stop(): Promise<void> {
    this.running = false;
    await Promise.all(
      Array.from(this.agents.values(), (agent) => agent.stop()),
    );
  }
}
