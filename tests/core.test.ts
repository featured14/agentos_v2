import { describe, expect, it, vi } from "vitest";
import { agentBus } from "../src/core/agent-bus";
import { ModuleRegistry, type Definition } from "../src/core/modules";
import { signalGroup } from "../src/core/process-group";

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
    receiver.emit({ subagents: [], queued: 2 });
    expect(onEvent).toHaveBeenCalledWith({
      subagents: [],
      queued: 2,
    });
    await sender.receive({
      version: 1,
      kind: "event",
      data: {
        subagents: [{ id: "invalid", pid: 0, stopping: false }],
        queued: 2,
      },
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

it("rejects unsafe group IDs before signaling", () => {
  const kill = vi.spyOn(process, "kill");
  try {
    for (const id of [-10, 0, 1, 2.5])
      expect(() => signalGroup(id, "SIGTERM")).toThrow("Invalid process group");
    expect(kill).not.toHaveBeenCalled();
  } finally {
    kill.mockRestore();
  }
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
