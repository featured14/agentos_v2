import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { agentServices } from "../src/main/agent-services";
import { NotificationEvents } from "../src/main/notification-events";
import { scheduleDelivery } from "../src/main/schedule-delivery";
import { loadScheduler } from "../src/scheduler/module";
import type { DueRun } from "../src/scheduler/storage";
import { loadStorage } from "../src/storage/module";

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "agentos-scheduler-process-"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

async function until(check: () => boolean | Promise<boolean>, ms = 8000) {
  const end = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > end) throw new Error("Timed out");
    await delay(25);
  }
}

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

async function setup() {
  const storage = loadStorage(
    resolve("out/storage/worker.js"),
    join(root, "agentos.db"),
  );
  await storage.start();
  const agentId = randomUUID();
  await storage.registry.create({
    author: "owner",
    reason: "initial",
    agentId,
    revisionId: randomUUID(),
    definition: { name: "Agent", kind: "main", keychainRef: randomUUID() },
  });
  const [general] = await storage.tasks({ type: "project.list", agentId });
  const chat = await storage.chats.create(agentId, randomUUID(), general!.id);
  if ("error" in chat) throw new Error(chat.error);
  const delivered: DueRun[] = [];
  const states: string[] = [];
  const scheduler = loadScheduler({
    entry: resolve("out/scheduler/host.js"),
    storage,
    async deliver(run) {
      if (run.action !== "notify") return "unavailable";
      await storage.schedule({
        type: "schedule.deliver",
        agentId: run.agentId,
        runId: run.runId,
        chatId: run.chatId!,
        turnId: null,
        newChat: false,
        fallback: null,
        now: Date.now(),
      });
      delivered.push(run);
      return "delivered";
    },
    live: () => [],
    changed: () => {},
    onStatus: ({ state }) => states.push(state),
  });
  void scheduler.module.start();
  await until(() => scheduler.state().state === "running");
  const caller = {
    agentId,
    projectId: general!.id,
    chatId: chat.id,
    turnId: randomUUID(),
    origin: "user" as const,
  };
  return { storage, scheduler, delivered, states, caller, agentId, chat };
}

describe("the scheduler process", () => {
  it("arms its timer and delivers on time, then survives a crash with its schedules", async () => {
    const { storage, scheduler, delivered, states, caller, agentId } =
      await setup();
    let last: number | null = null;
    try {
      const added = (await scheduler.tool(caller, {
        op: "add",
        input: {
          action: "notify",
          payload: "Stand up",
          importance: "important",
          when: { inMinutes: 0.02 },
        },
      })) as { schedule: { id: number } };
      expect(added.schedule.id).toBe(1);
      await until(() => delivered.length === 1);

      // A schedule for later, then the process dies.
      await scheduler.tool(caller, {
        op: "add",
        input: {
          action: "notify",
          payload: "Later",
          importance: "important",
          when: { inMinutes: 0.05 },
        },
      });
      const pid = scheduler.pid()!;
      process.kill(pid, "SIGKILL");
      await until(() => scheduler.state().state !== "running");
      await expect(scheduler.ui({ kind: "list", agentId })).rejects.toThrow();
      await until(() => scheduler.state().state === "running");
      expect(states).toContain("restarting");
      expect(scheduler.pid()).not.toBe(pid);
      // Saved schedules survived, and the restarted clock still delivers.
      await until(() => delivered.length === 2);
      const history = (await scheduler.ui({
        kind: "history",
        agentId,
        query: { search: "", outcomes: ["delivered"], page: 0 },
      })) as { total: number };
      expect(history.total).toBe(2);
      last = scheduler.pid();
    } finally {
      await scheduler.module.stop();
      await storage.stop();
    }
    expect(alive(last!)).toBe(false);
  });

  it("lets only the kernel's own record of the turn decide what a tool call may schedule", async () => {
    const { storage, scheduler, caller, agentId, chat } = await setup();
    try {
      let running: { chatId: string; turnId: string; runId?: string } = {
        chatId: chat.id,
        turnId: randomUUID(),
        runId: `${randomUUID()}:1`,
      };
      const serve = agentServices({
        storage,
        runtimes: { chatLaunch: async () => undefined },
        schedule: scheduler,
        turnInfo: () => running,
        turnChat: () => running.chatId,
      });
      const wake = {
        type: "schedule.op" as const,
        chatId: chat.id,
        op: {
          op: "add" as const,
          input: {
            action: "wake" as const,
            payload: "Check the build",
            importance: "important" as const,
            when: { inMinutes: 30 },
          },
        },
      };
      // A scheduled turn can't create a wake-up of its own.
      expect(await serve(agentId, wake)).toHaveProperty("error");
      // The user's own turn can.
      running = { chatId: chat.id, turnId: randomUUID() };
      expect(await serve(agentId, wake)).toHaveProperty("schedule");
      // Another chat than the running turn's is refused outright.
      await expect(
        serve(agentId, { ...wake, chatId: randomUUID() }),
      ).rejects.toThrow();
      // Another agent's host can't reach this agent's chat.
      await expect(serve(randomUUID(), wake)).rejects.toThrow();
      void caller;
    } finally {
      await scheduler.module.stop();
      await storage.stop();
    }
  });
});

describe("wake-up turns in the kernel", () => {
  it("gives a wake-up's memory calls the system origin, whatever the host claims", async () => {
    const agentId = randomUUID();
    const logged: { origin: string }[] = [];
    let running: { chatId: string; turnId: string; runId?: string } = {
      chatId: randomUUID(),
      turnId: randomUUID(),
      runId: "x:1",
    };
    const serve = agentServices({
      storage: {
        registry: { get: async () => null },
      } as never,
      runtimes: { chatLaunch: async () => undefined },
      memory: {
        recall: async () => ({}) as never,
        call: async (op: { who?: { origin: string } }) => {
          if (op.who) logged.push(op.who);
          return null;
        },
      } as never,
      turnInfo: () => running,
    });
    const who = {
      agentId,
      turnId: running.turnId,
      session: randomUUID(),
      origin: "user" as const,
      runtime: "codex",
      model: "m",
      grants: [],
    };
    await serve(agentId, { type: "memory.log", who });
    running = { chatId: running.chatId, turnId: running.turnId };
    await serve(agentId, { type: "memory.log", who });
    expect(logged.map((entry) => entry.origin)).toEqual(["system", "user"]);
  });
});

describe("delivery", () => {
  it("reuses a scheduled chat when its creation committed but the reply was lost", async () => {
    const agentId = randomUUID();
    const projectId = randomUUID();
    const scheduleId = randomUUID();
    const chats = new Set<string>();
    const delivery = scheduleDelivery({
      storage: {
        chats: {
          info: async (_agentId: string, chatId: string) =>
            chats.has(chatId) ? { project: { id: projectId } } : null,
          create: async (_agentId: string, chatId: string) => {
            chats.add(chatId);
            throw new Error("Storage connection closed");
          },
        },
        schedule: async () => ({ ok: true, events: [] }),
      } as never,
      chat: { turnInfo: () => undefined, startWake: async () => "started" },
      notifications: new NotificationEvents(),
      changed: () => {},
    });
    const run = {
      runId: `${scheduleId}:1`,
      agentId,
      scheduleId,
      action: "wake",
      kind: "planned",
      plannedAt: 1,
      late: false,
      payload: "Check",
      title: "Check",
      projectId,
      chatId: null,
      chain: null,
    } as const;
    expect(await delivery.deliver(run)).toBe("unavailable");
    expect(await delivery.deliver(run)).toBe("started");
    expect(chats.size).toBe(1);
  });

  it("publishes a chain stop found at the last barrier and refreshes its chat", async () => {
    const events = new NotificationEvents();
    const seen: string[] = [];
    events.subscribe((event) => seen.push(event.type));
    const changed: string[][] = [];
    const agentId = randomUUID();
    const chatId = randomUUID();
    const projectId = randomUUID();
    const stop = {
      type: "schedule.chain.stopped" as const,
      agentId,
      scheduleId: randomUUID(),
      runId: "s:stop",
      chatId,
      at: 1,
    };
    const delivery = scheduleDelivery({
      storage: {
        chats: {
          info: async () => ({ project: { id: projectId } }),
        },
        schedule: async () => ({ ok: false, events: [stop] }),
      } as never,
      chat: {
        turnInfo: () => undefined,
        startWake: async (wake: {
          started(turnId: string): Promise<boolean>;
        }) => ((await wake.started(randomUUID())) ? "started" : "unavailable"),
      } as never,
      notifications: events,
      changed: (_agent, chats) => changed.push(chats),
    });
    const status = await delivery.deliver({
      runId: "s:1",
      agentId,
      scheduleId: stop.scheduleId,
      action: "wake",
      kind: "planned",
      plannedAt: 1,
      late: false,
      payload: "Check",
      title: "Check",
      projectId,
      chatId,
      chain: { id: randomUUID(), hop: 2, maxHops: 30, deadline: 1 },
    });
    expect(status).toBe("unavailable");
    expect(seen).toEqual(["schedule.chain.stopped"]);
    expect(changed).toContainEqual([chatId]);
  });
});

describe("notification events", () => {
  it("publishes typed, content-free events and isolates listeners", () => {
    const events = new NotificationEvents();
    const seen: string[] = [];
    events.subscribe(() => {
      throw new Error("broken consumer");
    });
    const stop = events.subscribe((event) => seen.push(event.type));
    const base = {
      agentId: randomUUID(),
      scheduleId: randomUUID(),
      runId: "x:1",
      chatId: null,
      at: 1,
    };
    events.publish({
      type: "schedule.reminder.delivered",
      ...base,
      late: false,
    });
    events.publish({ ...base, type: "nope" } as never);
    stop();
    events.publish({ type: "schedule.run.skipped", ...base });
    expect(seen).toEqual(["schedule.reminder.delivered"]);
  });
});
