import { resolve } from "node:path";
import { expect, it, vi } from "vitest";
import { Supervisor } from "../src/core/supervisor";
import { posixResources } from "../src/core/resources";

const limits = {
  concurrent: 1,
  queued: 2,
  heapMiB: 64,
  rssMiB: 125,
  cpuPercent: 300,
  wallMs: 4000,
};
const supervisorForTest = () =>
  new Supervisor(
    process.execPath,
    resolve("out/agent/host.js"),
    posixResources,
    150,
  );

it("bounds admission, kills an over-budget group, and restarts it without touching its sibling", async () => {
  const supervisor = supervisorForTest();
  const alpha = supervisor.add("alpha", limits, 1);
  const beta = supervisor.add("beta", { ...limits, rssMiB: 512 });
  supervisor.start();
  try {
    await vi.waitFor(() => {
      expect(alpha.status.state).toBe("running");
      expect(beta.status.state).toBe("running");
    });
    const original = alpha.status.pid;
    const sibling = beta.status.pid;
    expect(original).not.toBe(sibling);
    await expect(
      alpha.request({
        type: "run",
        count: 6,
        work: "memory",
        durationMs: 3500,
      }),
    ).resolves.toEqual({ type: "accepted", count: 3 });
    expect(alpha.status).toMatchObject({ active: 1, queued: 2 });
    await vi.waitFor(
      () => {
        expect(alpha.status.lastFailure).toBe("Memory limit");
        expect(alpha.status.state).toBe("running");
        expect(alpha.status.pid).not.toBe(original);
      },
      { timeout: 5000 },
    );
    expect(
      (await posixResources.snapshot()).some(
        (member) => member.group === original,
      ),
    ).toBe(false);
    expect(beta.status.pid).toBe(sibling);
    await expect(
      beta.request({ type: "echo", text: "still here" }),
    ).resolves.toEqual({ type: "echo", text: "still here" });
  } finally {
    await supervisor.stop();
  }
}, 9000);

it("expires a run by wall time and does not drain its queue into a failed generation", async () => {
  const supervisor = supervisorForTest();
  const agent = supervisor.add(
    "deadline",
    { ...limits, wallMs: 300, rssMiB: 512 },
    0,
  );
  supervisor.start();
  try {
    await vi.waitFor(() => expect(agent.status.state).toBe("running"));
    await agent.request({
      type: "run",
      count: 2,
      work: "idle",
      durationMs: 2000,
    });
    await vi.waitFor(
      () =>
        expect(agent.status).toMatchObject({
          lastFailure: "Run wall-time limit",
          state: "offline",
          pid: null,
          active: 0,
          queued: 0,
        }),
      { timeout: 3000 },
    );
  } finally {
    await supervisor.stop();
  }
});

it("reaps surviving children after a host crashes and restarts the agent", async () => {
  const supervisor = supervisorForTest();
  const agent = supervisor.add("crash", { ...limits, rssMiB: 512 }, 1);
  supervisor.start();
  try {
    await vi.waitFor(() => expect(agent.status.state).toBe("running"));
    const group = agent.status.pid;
    if (group === null) throw new Error("Missing agent PID");
    await agent.request({
      type: "run",
      count: 1,
      work: "idle",
      durationMs: 3500,
    });
    await vi.waitFor(async () => {
      const members = (await posixResources.snapshot()).filter(
        (member) => member.group === group,
      );
      expect(members).toHaveLength(2);
    });
    process.kill(group, "SIGKILL");
    await vi.waitFor(
      () => {
        expect(agent.status.lastFailure).toMatch(/Agent (exited|disconnected)/);
        expect(agent.status.state).toBe("running");
        expect(agent.status.pid).not.toBe(group);
      },
      { timeout: 5000 },
    );
    expect(
      (await posixResources.snapshot()).some(
        (member) => member.group === group,
      ),
    ).toBe(false);
  } finally {
    await supervisor.stop();
  }
}, 9000);
