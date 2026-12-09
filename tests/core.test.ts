import { describe, expect, it, vi } from "vitest";
import { agentBus } from "../src/core/agent-bus";
import { ModuleRegistry, type Definition } from "../src/core/modules";
import { Governor, parseProcessTable } from "../src/core/resources";

describe("agent bus", () => {
  it("correlates a reply, validates payloads, and delivers typed events", async () => {
    const sender = agentBus((frame) => {
      void receiver.receive(frame);
    });
    const receiver = agentBus((frame) => {
      void sender.receive(frame);
    });
    const onEvent = vi.fn();
    sender.onEvent = onEvent;
    receiver.onRequest = (request) => ({
      type: "echo",
      text: request.type === "echo" ? request.text : "",
    });
    await expect(sender.call({ type: "echo", text: "hello" })).resolves.toEqual(
      { type: "echo", text: "hello" },
    );
    await expect(
      sender.call({ type: "echo", text: "a".repeat(4097) }),
    ).rejects.toThrow("Request rejected");
    receiver.emit({ active: 1, queued: 2, wallExpired: 0 });
    expect(onEvent).toHaveBeenCalledWith({
      active: 1,
      queued: 2,
      wallExpired: 0,
    });
    await sender.receive({
      version: 1,
      kind: "event",
      data: { active: -1, queued: 2, wallExpired: 0 },
    });
    expect(onEvent).toHaveBeenCalledTimes(1);
  });

  it("rejects outstanding requests on disconnect", async () => {
    const sender = agentBus(() => {});
    const result = sender.call({ type: "echo", text: "pending" });
    sender.close();
    await expect(result).rejects.toThrow("Peer disconnected");
  });
});

const limits = {
  concurrent: 1,
  queued: 2,
  heapMiB: 64,
  rssMiB: 100,
  cpuPercent: 50,
  wallMs: 2000,
};

describe("governor", () => {
  it("parses cumulative CPU and RSS on macOS and Linux, excluding zombies", () => {
    const members = parseProcessTable(
      "10 10 12345 10:03.45 S\n11 10 0 00:00.01 Z\n12 10 456 1-01:02:03 R\n",
    );
    expect(members).toEqual([
      { pid: 10, group: 10, rssKiB: 12345, cpuSeconds: 603.45 },
      { pid: 12, group: 10, rssKiB: 456, cpuSeconds: 90123 },
    ]);
  });

  it("deprioritizes a CPU spike before stopping sustained overuse", () => {
    const governor = new Governor();
    const sample = (seconds: number) =>
      governor.sample(
        [{ pid: 1, group: 1, rssKiB: 1024, cpuSeconds: seconds }],
        seconds * 1000,
        limits,
      );
    expect(sample(1).usage.cpuPercent).toBeNull();
    expect(sample(2)).toMatchObject({
      usage: { cpuPercent: 100 },
      throttle: true,
    });
    expect(sample(3).reason).toBeUndefined();
    expect(sample(4).reason).toBe("CPU limit");
  });

  it("uses the sum of child and agent RSS", () => {
    const sample = new Governor().sample(
      [1, 2].map((pid) => ({
        pid,
        group: 1,
        rssKiB: 60 * 1024,
        cpuSeconds: 0,
      })),
      1000,
      limits,
    );
    expect(sample).toMatchObject({
      usage: { rssMiB: 120 },
      reason: "Memory limit",
    });
  });
});

function definition(
  id: string,
  log: string[],
  dependencies: string[] = [],
  requires: string[] = [],
): Definition {
  return {
    manifest: {
      id,
      version: "1.0.0",
      provides: [id],
      dependencies,
      requires,
      placement: "kernel",
      maxRestarts: 0,
    },
    load: () => ({
      start() {
        log.push(`+${id}`);
      },
      stop() {
        log.push(`-${id}`);
      },
      health: () => "healthy",
    }),
  };
}

describe("module registry", () => {
  it("starts dependencies first and shuts them down last", async () => {
    const log: string[] = [];
    const registry = new ModuleRegistry([
      definition("demo", log, ["core"], ["core"]),
      definition("core", log),
    ]);
    await registry.start();
    expect(registry.status.every((module) => module.health === "healthy")).toBe(
      true,
    );
    await registry.stop();
    expect(log).toEqual(["+core", "+demo", "-demo", "-core"]);
  });

  it("rejects missing capabilities and cycles before loading", async () => {
    const log: string[] = [];
    await expect(
      new ModuleRegistry([definition("demo", log, [], ["core"])]).start(),
    ).rejects.toThrow("Missing capability");
    await expect(
      new ModuleRegistry([definition("loop", log, ["loop"])]).start(),
    ).rejects.toThrow("Dependency cycle");
    expect(log).toEqual([]);
  });
});
