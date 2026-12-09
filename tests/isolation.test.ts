import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { expect, it, vi } from "vitest";
import { Supervisor } from "../src/core/supervisor";

const settings = { concurrent: 1, queued: 2 };
const supervisorForTest = () =>
  new Supervisor(process.execPath, resolve("out/agent/host.js"));
const idle = { type: "run", work: "idle", durationMs: 20000 } as const;

async function isAlive(pid: number): Promise<boolean> {
  try {
    process.kill(pid, 0);
    if (process.platform === "linux") {
      // A container's PID 1 may leave orphaned zombies unreaped.
      const stat = await readFile(`/proc/${pid}/stat`, "utf8");
      return stat[stat.lastIndexOf(")") + 2] !== "Z";
    }
    return true;
  } catch (error) {
    if (
      error instanceof Error &&
      "code" in error &&
      (error.code === "ESRCH" || error.code === "ENOENT")
    )
      return false;
    throw error;
  }
}

it("stops one agent's group, including a child that cannot handle TERM, and leaves its sibling running", async () => {
  const supervisor = supervisorForTest();
  const alpha = supervisor.add("alpha", { ...settings, concurrent: 2 });
  const beta = supervisor.add("beta", settings);
  supervisor.start();
  try {
    await vi.waitFor(() => {
      expect(alpha.status.state).toBe("running");
      expect(beta.status.state).toBe("running");
    });
    const leader = alpha.status.pid;
    const sibling = beta.status.pid;
    if (leader === null || sibling === null)
      throw new Error("Missing host PID");
    expect(leader).not.toBe(sibling);
    await alpha.request({ ...idle, count: 3 });
    await beta.request({ ...idle, count: 1 });
    const children = alpha.status.subagents.map(({ pid }) => pid);
    const betaChild = beta.status.subagents[0];
    const stubborn = children[0];
    if (stubborn === undefined || !betaChild)
      throw new Error("Missing subagent");
    expect(children).toHaveLength(2);
    expect(alpha.status.queued).toBe(1);
    expect(await Promise.all(children.map(isAlive))).toEqual([true, true]);

    process.kill(stubborn, "SIGSTOP");
    await expect(
      supervisor.control({ type: "stopAgent", agentId: "alpha" }),
    ).resolves.toBe(true);
    await vi.waitFor(async () => {
      expect(await Promise.all([leader, ...children].map(isAlive))).toEqual([
        false,
        false,
        false,
      ]);
    });
    expect(alpha.status).toMatchObject({
      state: "offline",
      pid: null,
      subagents: [],
      queued: 0,
      lastFailure: null,
    });
    expect(beta.status.pid).toBe(sibling);
    expect(await isAlive(betaChild.pid)).toBe(true);
    await expect(
      beta.request({ type: "echo", text: "still here" }),
    ).resolves.toEqual({
      type: "echo",
      text: "still here",
    });
  } finally {
    await supervisor.stop();
  }
});

it("stops only the selected run and starts the next queued run", async () => {
  const supervisor = supervisorForTest();
  const agent = supervisor.add("alpha", settings);
  const sibling = supervisor.add("beta", settings);
  supervisor.start();
  try {
    await vi.waitFor(() => {
      expect(agent.status.state).toBe("running");
      expect(sibling.status.state).toBe("running");
    });
    await expect(agent.request({ ...idle, count: 6 })).resolves.toEqual({
      type: "accepted",
      count: 3,
    });
    const run = agent.status.subagents[0];
    if (!run) throw new Error("Missing subagent");
    const stop = { type: "stopSubagent", runId: run.id };
    await expect(
      supervisor.control({ ...stop, agentId: "alpha", pid: run.pid }),
    ).rejects.toThrow();
    await expect(
      supervisor.control({ ...stop, agentId: "beta" }),
    ).resolves.toBe(false);
    expect(await isAlive(run.pid)).toBe(true);
    await expect(
      supervisor.control({ ...stop, agentId: "alpha" }),
    ).resolves.toBe(true);
    await vi.waitFor(async () => {
      expect(await isAlive(run.pid)).toBe(false);
      expect(agent.status.subagents).toHaveLength(1);
      expect(agent.status.subagents[0]?.id).not.toBe(run.id);
      expect(agent.status.queued).toBe(1);
    });
    await expect(
      supervisor.control({ ...stop, agentId: "alpha" }),
    ).resolves.toBe(false);
    expect(agent.status.state).toBe("running");
  } finally {
    await supervisor.stop();
  }
});

it("times out one run without restarting the agent or clearing its queue", async () => {
  const supervisor = supervisorForTest();
  const agent = supervisor.add("deadline", settings);
  supervisor.start();
  try {
    await vi.waitFor(() => expect(agent.status.state).toBe("running"));
    const leader = agent.status.pid;
    await agent.request({ ...idle, count: 1, wallMs: 300 });
    await agent.request({ ...idle, count: 1 });
    const run = agent.status.subagents[0];
    if (!run) throw new Error("Missing subagent");
    await vi.waitFor(async () => {
      expect(await isAlive(run.pid)).toBe(false);
      expect(agent.status.queued).toBe(0);
    });
    expect(agent.status).toMatchObject({
      state: "running",
      pid: leader,
      lastFailure: null,
    });
  } finally {
    await supervisor.stop();
  }
});

it("cleans up a crashed host's child before restarting", async () => {
  const supervisor = supervisorForTest();
  const agent = supervisor.add("crash", settings, 1);
  supervisor.start();
  try {
    await vi.waitFor(() => expect(agent.status.state).toBe("running"));
    const host = agent.status.pid;
    await agent.request({ ...idle, count: 1 });
    const run = agent.status.subagents[0];
    if (host === null || !run) throw new Error("Missing PID");
    process.kill(host, "SIGKILL");
    await vi.waitFor(
      async () => {
        expect(agent.status.lastFailure).toMatch(/Agent (exited|disconnected)/);
        expect(agent.status.state).toBe("running");
        expect(agent.status.pid).not.toBe(host);
        expect(await isAlive(run.pid)).toBe(false);
      },
      { timeout: 5000 },
    );
  } finally {
    await supervisor.stop();
  }
});
