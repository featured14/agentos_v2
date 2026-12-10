import { spawn } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { groupMembers } from "../src/core/group-members";
import { reapGroup } from "../src/core/process-group";
import { agentBus } from "../src/core/agent-bus";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { expect, it, vi } from "vitest";
import { Supervisor } from "../src/core/supervisor";

const settings = { concurrent: 1, queued: 2, termGraceMs: 120 };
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
  const agent = supervisor.add("crash", { ...settings, maxRestarts: 1 });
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

it("restarts an idle host after SIGKILL", async () => {
  const supervisor = supervisorForTest();
  const agent = supervisor.add("idle-crash", settings);
  supervisor.start();
  try {
    await vi.waitFor(() => expect(agent.status.state).toBe("running"));
    const host = agent.status.pid;
    if (host === null) throw new Error("Missing host PID");
    expect(agent.status.subagents).toEqual([]);
    process.kill(host, "SIGKILL");
    await vi.waitFor(
      () => {
        expect(agent.status.state).toBe("running");
        expect(agent.status.pid).not.toBe(host);
      },
      { timeout: 5000 },
    );
    await expect(
      agent.request({ type: "echo", text: "back" }),
    ).resolves.toEqual({
      type: "echo",
      text: "back",
    });
  } finally {
    await supervisor.stop();
  }
});

it.each(["manual stop", "wall timeout"])(
  "cleans up a TERM-resistant descendant after %s",
  async (mode) => {
    const supervisor = supervisorForTest();
    const agent = supervisor.add("tree", { ...settings, termGraceMs: 750 });
    supervisor.start();
    try {
      await vi.waitFor(() => expect(agent.status.state).toBe("running"));
      const host = agent.status.pid;
      if (host === null) throw new Error("Missing host PID");
      await agent.request({
        ...idle,
        work: "tree",
        count: 1,
        wallMs: mode === "wall timeout" ? 600 : undefined,
      });
      const run = agent.status.subagents[0];
      if (!run) throw new Error("Missing subagent");
      const descendant = await vi.waitFor(async () => {
        const match = (await groupMembers(host)).find(
          ({ parent }) => parent === run.pid,
        );
        if (!match) throw new Error("Missing descendant");
        return match.pid;
      });
      // Confirm the child has installed its TERM handler before exercising cleanup.
      await delay(100);
      if (mode === "manual stop") {
        await expect(
          supervisor.control({
            type: "stopSubagent",
            agentId: agent.status.id,
            runId: run.id,
          }),
        ).resolves.toBe(true);
      }
      await vi.waitFor(
        async () => {
          expect(await isAlive(run.pid)).toBe(false);
          expect(await isAlive(descendant)).toBe(true);
          expect(agent.status.subagents[0]?.stopping).toBe(true);
        },
        { timeout: 1500 },
      );
      await vi.waitFor(
        async () => {
          expect(await isAlive(descendant)).toBe(false);
          expect(agent.status.subagents).toEqual([]);
        },
        { timeout: 3000 },
      );
      expect(agent.status.pid).toBe(host);
    } finally {
      await supervisor.stop();
    }
  },
);

it("cleans up its subagent when the host loses its parent connection without supervisor intervention", async () => {
  const child = spawn(process.execPath, [resolve("out/agent/host.js")], {
    detached: true,
    stdio: ["ignore", "ignore", "ignore", "ipc"],
  });
  const bus = agentBus((frame) => {
    child.send(frame);
  });
  child.on("message", (frame) => {
    void bus.receive(frame);
  });
  child.once("disconnect", () => bus.close());
  try {
    await expect(bus.call({ type: "start", settings })).resolves.toEqual({
      type: "ready",
    });
    let subagent: number | undefined;
    bus.onEvent = (event) => {
      if ("subagents" in event) subagent = event.subagents[0]?.pid;
    };
    await bus.call({ ...idle, count: 1 });
    const host = child.pid;
    const runPid = subagent;
    if (!host || !runPid) throw new Error("Missing PID");
    child.disconnect();
    await vi.waitFor(async () => {
      expect(await isAlive(host)).toBe(false);
      expect(await isAlive(runPid)).toBe(false);
    });
  } finally {
    if (child.connected) child.disconnect();
    if (child.pid)
      expect(await reapGroup(child.pid, settings.termGraceMs)).toBe(true);
  }
});

it.each(["manual stop", "exhaustion"])(
  "does not automatically restart after %s, but allows a manual restart",
  async (reason) => {
    const supervisor = supervisorForTest();
    const agent = supervisor.add("restart", { ...settings, maxRestarts: 1 });
    supervisor.start();
    try {
      const runningPid = () =>
        vi.waitFor(
          () => {
            if (agent.status.state !== "running" || agent.status.pid === null)
              throw new Error("Agent is not running");
            return agent.status.pid;
          },
          { timeout: 5000 },
        );
      const old = await runningPid();
      process.kill(old, "SIGKILL");
      if (reason === "exhaustion") {
        await vi.waitFor(() => expect(agent.status.pid).not.toBe(old));
        const replacement = await runningPid();
        process.kill(replacement, "SIGKILL");
      }
      await vi.waitFor(() =>
        expect(agent.status).toMatchObject({ state: "offline", pid: null }),
      );
      if (reason === "manual stop")
        await expect(
          supervisor.control({ type: "stopAgent", agentId: "restart" }),
        ).resolves.toBe(true);
      await delay(650);
      expect(agent.status).toMatchObject({ state: "offline", pid: null });
      await expect(
        supervisor.control({ type: "restartAgent", agentId: "restart" }),
      ).resolves.toBe(true);
      expect(await runningPid()).not.toBe(old);
    } finally {
      await supervisor.stop();
    }
  },
);
