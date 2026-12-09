import {
  agentSettings,
  controlCommand,
  type AgentSettingsInput,
} from "../shared/agent-protocol";
import { AgentProcess } from "./agent-process";

export class Supervisor {
  private agents = new Map<string, AgentProcess>();
  private running = false;

  constructor(
    private executable: string,
    private entry: string,
  ) {}

  add(id: string, settings: AgentSettingsInput): AgentProcess {
    if (this.agents.has(id) || this.running)
      throw new Error("Cannot register agent");
    const agent = new AgentProcess(
      id,
      agentSettings.parse(settings),
      this.executable,
      this.entry,
    );
    this.agents.set(id, agent);
    return agent;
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
