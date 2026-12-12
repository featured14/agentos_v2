import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { agentBus, hostBus } from "../src/core/agent-bus";
import { ModuleRegistry, type Definition } from "../src/core/modules";
import { signalGroup } from "../src/core/process-group";
import { agentSettings } from "../src/shared/agent-protocol";

describe("agent bus", () => {
  it("correlates a reply, validates payloads, and delivers typed events", async () => {
    const sender = agentBus((frame) => {
      void receiver.receive(frame);
    });
    const receiver = hostBus((frame) => {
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

  it("validates host requests to the kernel separately from kernel requests", async () => {
    const kernel = agentBus((frame) => {
      void host.receive(frame);
    });
    const host = hostBus((frame) => {
      void kernel.receive(frame);
    });
    const served = vi.fn(async () => "history");
    kernel.onRequest = served;
    await expect(
      host.call({ type: "chat.last", chatId: randomUUID() }),
    ).resolves.toBe("history");
    // A kernel-side request type is not a valid host request.
    await expect(
      host.call({ type: "echo", text: "x" } as never),
    ).rejects.toThrow("Request rejected");
    expect(served).toHaveBeenCalledTimes(1);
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

it("validates the agent grace period and restart budget separately from modules", () => {
  const limits = { concurrent: 1, queued: 0 };
  expect(agentSettings.parse(limits)).toMatchObject({
    termGraceMs: 3000,
    maxRestarts: 2,
  });
  expect(agentSettings.safeParse({ ...limits, termGraceMs: 0 }).success).toBe(
    false,
  );
  expect(agentSettings.safeParse({ ...limits, maxRestarts: -1 }).success).toBe(
    false,
  );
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

  it("rolls back only successfully started modules", async () => {
    const log: string[] = [];
    const failure = definition("failure", log, ["core"]);
    failure.load = () => ({
      start() {
        throw new Error("Broken module");
      },
      stop() {
        log.push("-failure");
      },
      health: () => "degraded",
    });
    const registry = new ModuleRegistry([
      definition("core", log),
      failure,
      definition("later", log, ["failure"]),
    ]);
    await expect(registry.start()).rejects.toThrow("Broken module");
    await registry.stop();
    expect(log).toEqual(["+core", "-core"]);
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

it("checks peer liveness outside application handlers and closes outstanding probes", async () => {
  const kernel = agentBus((frame) => {
    void host.receive(frame);
  });
  const host = hostBus((frame) => {
    void kernel.receive(frame);
  });
  await expect(kernel.ping(50)).resolves.toBeUndefined();
  const disconnected = agentBus(() => {});
  const pending = expect(disconnected.ping(1000)).rejects.toThrow(
    "Peer disconnected",
  );
  disconnected.close();
  await pending;
  const hung = agentBus(() => {});
  await expect(hung.ping(10)).rejects.toThrow("Heartbeat timed out");
});
