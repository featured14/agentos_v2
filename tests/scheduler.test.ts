import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { agentRegistrySchema } from "../src/agent-registry/migrations";
import { registryRepository } from "../src/agent-registry/repository";
import {
  notificationRepository,
  notificationsSchema,
} from "../src/notifications/storage";
import { runtimeSchema } from "../src/runtimes/migrations";
import { runtimeRepository } from "../src/runtimes/storage";
import { SchedulerEngine, plan } from "../src/scheduler/engine";
import { scheduleSchema } from "../src/scheduler/migrations";
import type { DeliverStatus, ToolCaller } from "../src/scheduler/protocol";
import { scheduleRepository } from "../src/scheduler/repository";
import {
  scheduleReplies,
  type DueRun,
  type ScheduleStorageRequest,
} from "../src/scheduler/storage";
import type { ScheduleInput } from "../src/shared/schedule";
import { migrate } from "../src/storage/migrations";
import { projectsSchema, tasksSchema } from "../src/tasks/migrations";
import { taskRepository } from "../src/tasks/repository";

const minute = 60_000;
const hour = 60 * minute;
const t0 = Date.parse("2026-12-11T19:43:00.000Z");

let root: string;
let db: DatabaseSync;
let engine: SchedulerEngine | undefined;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "agentos-schedule-"));
  db = new DatabaseSync(join(root, "agentos.db"));
  migrate(
    db,
    [
      agentRegistrySchema,
      projectsSchema,
      tasksSchema,
      runtimeSchema,
      scheduleSchema,
    ],
    join(root, "backups"),
  );
});
afterEach(() => {
  engine?.stop();
  engine = undefined;
  db.close();
  rmSync(root, { recursive: true, force: true });
});

function world() {
  const registry = registryRepository(db);
  const runtimes = runtimeRepository(db);
  const tasks = taskRepository(db);
  const repo = scheduleRepository(db);
  const clock = { now: t0 };
  const deliveries: DueRun[] = [];
  const busy = new Set<string>();
  const live = new Set<string>();
  let turns = 0;
  const storage = async <T extends ScheduleStorageRequest>(request: T) =>
    scheduleReplies[request.type].parse(repo(request)) as never;
  engine = new SchedulerEngine(
    {
      storage,
      async deliver(run): Promise<DeliverStatus> {
        if (run.action === "wake" && busy.has(run.agentId)) return "busy";
        deliveries.push(run);
        const chatId = run.chatId!;
        if (run.action === "notify") {
          repo({
            type: "schedule.deliver",
            agentId: run.agentId,
            runId: run.runId,
            chatId,
            turnId: null,
            newChat: false,
            fallback: null,
            now: clock.now,
          });
          return "delivered";
        }
        const turnId = randomUUID();
        repo({
          type: "schedule.deliver",
          agentId: run.agentId,
          runId: run.runId,
          chatId,
          turnId,
          newChat: false,
          fallback: null,
          now: clock.now,
        });
        live.add(run.runId);
        turns++;
        return "started";
      },
      live: async () => [...live],
      changed: () => {},
      now: () => clock.now,
    },
    { maxArmMs: 3_600_000 },
  );
  engine.start();
  const run = async (at?: number) => {
    if (at !== undefined) clock.now = at;
    await engine!.poke();
  };
  function agent() {
    const agentId = randomUUID();
    registry({
      type: "registry.create",
      agentId,
      revisionId: randomUUID(),
      author: "owner",
      reason: "initial",
      definition: { name: "Agent", kind: "main", keychainRef: randomUUID() },
    });
    const [general] = tasks({ type: "project.list", agentId }) as {
      id: string;
    }[];
    const chatId = randomUUID();
    runtimes({
      type: "runtime.chat.create",
      agentId,
      chatId,
      projectId: general!.id,
      title: "Chat",
      now: clock.now,
    });
    const caller: ToolCaller = {
      agentId,
      projectId: general!.id,
      chatId,
      turnId: randomUUID(),
      origin: "user",
    };
    return { agentId, projectId: general!.id, chatId, caller };
  }
  const add = (caller: ToolCaller, input: Partial<ScheduleInput>) =>
    engine!.tool(caller, {
      op: "add",
      input: {
        action: "notify",
        payload: "Stand up and stretch",
        importance: "important",
        when: { inMinutes: 10 },
        ...input,
      } as ScheduleInput,
    }) as Promise<{ schedule?: { id: number }; error?: string }>;
  const finish = (
    runId: string,
    agentId: string,
    outcome: "finished" | "failed" = "finished",
  ) => {
    live.delete(runId);
    return repo({
      type: "schedule.finish",
      agentId,
      runId,
      outcome,
      reason: outcome === "failed" ? "runtime" : null,
      now: clock.now,
    });
  };
  const runs = (scheduleId?: string) =>
    db
      .prepare(
        `SELECT id, state, reason, late, kind, planned_at FROM schedule_runs ${scheduleId ? "WHERE schedule_id = ?" : ""} ORDER BY planned_at, rowid`,
      )
      .all(...(scheduleId ? [scheduleId] : []));
  return {
    repo,
    storage,
    clock,
    deliveries,
    busy,
    live,
    run,
    agent,
    add,
    finish,
    runs,
    turnsStarted: () => turns,
    runtimes,
    tasks,
  };
}

const idOf = (w: ReturnType<typeof world>, agentId: string, number: number) =>
  String(
    db
      .prepare(
        "SELECT id FROM schedule_items WHERE agent_id = ? AND number = ?",
      )
      .get(agentId, number)!.id,
  );

describe("reminders", () => {
  it("delivers a one-off reminder once, at its time", async () => {
    const w = world();
    const a = w.agent();
    const added = await w.add(a.caller, { when: { inMinutes: 10 } });
    expect(added.schedule?.id).toBe(1);
    await w.run(t0 + 5 * minute);
    expect(w.deliveries).toHaveLength(0);
    await w.run(t0 + 10 * minute);
    await w.run(t0 + 11 * minute);
    expect(w.deliveries).toHaveLength(1);
    expect(w.deliveries[0]).toMatchObject({ late: false, action: "notify" });
    expect(w.runs()).toMatchObject([{ state: "delivered", late: 0 }]);
  });

  it("delivers an important reminder late after downtime and marks it late", async () => {
    const w = world();
    const a = w.agent();
    await w.add(a.caller, { when: { inMinutes: 10 } });
    await w.run(t0 + 3 * hour);
    expect(w.deliveries).toHaveLength(1);
    expect(w.deliveries[0]!.late).toBe(true);
  });

  it("skips a droppable reminder that is past its expiry, counted from the planned time", async () => {
    const w = world();
    const a = w.agent();
    await w.add(a.caller, {
      importance: "droppable",
      expiryMinutes: 10,
      when: { inMinutes: 10 },
    });
    await w.run(t0 + 30 * minute);
    expect(w.deliveries).toHaveLength(0);
    expect(w.runs()).toMatchObject([{ state: "skipped", reason: "expired" }]);
  });

  it("collapses missed repeats into one late run, then keeps the phase", async () => {
    const w = world();
    const a = w.agent();
    await w.add(a.caller, {
      when: { cron: "0 9 * * *", timeZone: "Europe/Bucharest" },
    });
    // The Mac was off for three days.
    await w.run(Date.parse("2026-12-14T12:00:00Z"));
    expect(w.deliveries).toHaveLength(1);
    expect(w.deliveries[0]!.plannedAt).toBe(Date.parse("2026-12-14T07:00:00Z"));
    const next = db.prepare("SELECT next_at FROM schedule_items").get()!
      .next_at;
    expect(next).toBe(Date.parse("2026-12-15T07:00:00Z"));
  });
});

describe("sealing", () => {
  it("never shows or changes another agent's schedules", async () => {
    const w = world();
    const a = w.agent();
    const b = w.agent();
    await w.add(a.caller, { payload: "A's secret" });
    const seen = (await engine!.tool(b.caller, { op: "list", limit: 50 })) as {
      schedules: unknown[];
    };
    expect(seen.schedules).toEqual([]);
    expect(await engine!.tool(b.caller, { op: "cancel", id: 1 })).toEqual({
      cancelled: false,
    });
    const scheduleId = idOf(w, a.agentId, 1);
    for (const kind of ["get", "pause", "cancel", "runNow"] as const)
      expect(
        await engine!.ui({ kind, agentId: b.agentId, scheduleId }),
      ).not.toMatchObject({ item: expect.anything() });
    expect(
      await engine!.ui({ kind: "get", agentId: b.agentId, scheduleId }),
    ).toBeNull();
    expect(
      await engine!.ui({ kind: "cancel", agentId: b.agentId, scheduleId }),
    ).toBe(false);
    expect(
      (await engine!.ui({ kind: "list", agentId: b.agentId })) as unknown[],
    ).toEqual([]);
    expect(
      await engine!.ui({
        kind: "history",
        agentId: b.agentId,
        query: { search: "", outcomes: ["delivered", "skipped"], page: 0 },
      }),
    ).toEqual({ runs: [], total: 0 });
    // A's own still works.
    expect(
      await engine!.ui({ kind: "cancel", agentId: a.agentId, scheduleId }),
    ).toBe(true);
  });

  it("keeps an agent's tools to its chat's project", async () => {
    const w = world();
    const a = w.agent();
    const other = w.tasks({
      type: "project.create",
      agentId: a.agentId,
      projectId: randomUUID(),
      name: "Other",
    }) as { id: string };
    await w.add(a.caller, {});
    const elsewhere = { ...a.caller, projectId: other.id };
    expect(
      (
        (await engine!.tool(elsewhere, { op: "list", limit: 50 })) as {
          schedules: unknown[];
        }
      ).schedules,
    ).toEqual([]);
    expect(await engine!.tool(elsewhere, { op: "cancel", id: 1 })).toEqual({
      cancelled: false,
    });
  });

  it("refuses a chat of another project or agent from the tab", async () => {
    const w = world();
    const a = w.agent();
    const b = w.agent();
    const result = await engine!.ui({
      kind: "create",
      agentId: a.agentId,
      projectId: a.projectId,
      chatId: b.chatId,
      input: {
        action: "notify",
        payload: "Hi",
        importance: "important",
        when: { inMinutes: 5 },
      },
    });
    expect(result).toHaveProperty("error");
  });
});

describe("wake-ups", () => {
  const wake = {
    action: "wake" as const,
    payload: "Check the nightly run",
  };

  it("needs a verified user turn: a scheduled turn can't add one", async () => {
    const w = world();
    const a = w.agent();
    const result = await w.add(
      { ...a.caller, origin: "wake", runId: "x:1" },
      { ...wake },
    );
    expect(result.error).toMatch(/one-off|chain|scheduled/i);
    expect(w.runs()).toEqual([]);
    expect(
      db.prepare("SELECT count(*) AS n FROM schedule_items").get()!.n,
    ).toBe(0);
  });

  it("allows 10 active wake-ups per agent, a chain counting once", async () => {
    const w = world();
    const a = w.agent();
    await w.add(a.caller, { ...wake, chain: {}, when: { inMinutes: 5 } });
    for (let i = 0; i < 9; i++)
      expect(
        (await w.add(a.caller, { ...wake, when: { inMinutes: 30 + i } })).error,
      ).toBeUndefined();
    expect(
      (await w.add(a.caller, { ...wake, when: { inMinutes: 90 } })).error,
    ).toMatch(/10 active/);
    // Reminders have their own room.
    expect((await w.add(a.caller, {})).error).toBeUndefined();
    // Another agent is not affected.
    const b = w.agent();
    expect((await w.add(b.caller, { ...wake })).error).toBeUndefined();
  });

  it("starts at most 3 ordinary wake-ups an hour; the next waits for the oldest to age out", async () => {
    const w = world();
    const a = w.agent();
    for (let i = 0; i < 4; i++)
      await w.add(a.caller, { ...wake, when: { inMinutes: 10 + i } });
    for (let i = 0; i < 4; i++) {
      await w.run(t0 + (10 + i) * minute);
      for (const run of w.deliveries) w.finish(run.runId, a.agentId);
    }
    expect(w.deliveries).toHaveLength(3);
    const waiting = db
      .prepare(
        "SELECT retry_at, limited FROM schedule_runs WHERE state = 'pending'",
      )
      .get()!;
    expect(waiting).toMatchObject({
      limited: 1,
      retry_at: t0 + 10 * minute + hour,
    });
    expect(
      await engine!.ui({ kind: "limits", agentId: a.agentId }),
    ).toMatchObject({ wakeStarts: 3, wakeFreesAt: t0 + 10 * minute + hour });
    await w.run(t0 + 10 * minute + hour);
    expect(w.deliveries).toHaveLength(4);
    expect(w.deliveries[3]!.late).toBe(true);
  });

  it("waits while the agent is busy, then runs", async () => {
    const w = world();
    const a = w.agent();
    await w.add(a.caller, { ...wake });
    w.busy.add(a.agentId);
    await w.run(t0 + 10 * minute);
    expect(w.deliveries).toHaveLength(0);
    // The start limit is not used by a run that could not start.
    expect(
      await engine!.ui({ kind: "limits", agentId: a.agentId }),
    ).toMatchObject({ wakeStarts: 0 });
    w.busy.delete(a.agentId);
    // Before the retry time the run still waits...
    await w.run(t0 + 10 * minute + 30_000);
    expect(w.deliveries).toHaveLength(0);
    // ...unless the agent's turn ended (the kernel pokes with the agent).
    await engine!.poke(a.agentId);
    expect(w.deliveries).toHaveLength(1);
  });

  it("runs an open-ended repeat at most hourly and keeps only its latest waiting run", async () => {
    const w = world();
    const a = w.agent();
    await w.add(a.caller, {
      ...wake,
      when: { cron: "0 * * * *", timeZone: "UTC" },
    });
    w.busy.add(a.agentId);
    await w.run(Date.parse("2026-12-11T20:00:00Z"));
    await w.run(Date.parse("2026-12-11T21:00:00Z"));
    w.busy.delete(a.agentId);
    w.clock.now = Date.parse("2026-12-11T21:00:30Z");
    await engine!.poke(a.agentId);
    expect(w.deliveries.map((run) => run.plannedAt)).toEqual([
      Date.parse("2026-12-11T21:00:00Z"),
    ]);
    expect(w.runs()).toMatchObject([
      { state: "skipped", reason: "superseded" },
      { state: "started" },
    ]);
  });

  it("does not run a recovered start twice", async () => {
    const w = world();
    const a = w.agent();
    await w.add(a.caller, { ...wake });
    await w.run(t0 + 10 * minute);
    expect(w.deliveries).toHaveLength(1);
    // The scheduler process restarts; the turn is no longer running.
    w.live.clear();
    const restarted = new SchedulerEngine(
      {
        storage: w.storage,
        deliver: async () => {
          throw new Error("must not deliver");
        },
        live: async () => [],
        changed: () => {},
        now: () => w.clock.now,
      },
      { maxArmMs: 3_600_000 },
    );
    restarted.start();
    await restarted.idle();
    restarted.stop();
    expect(w.runs()).toMatchObject([
      { state: "failed", reason: "interrupted" },
    ]);
  });
});

describe("wake-up chains", () => {
  const chainInput = {
    action: "wake" as const,
    payload: "Watch PR #52",
    when: { inMinutes: 5 },
    chain: { maxHops: 3 },
  };

  async function started(w: ReturnType<typeof world>) {
    const a = w.agent();
    await w.add(a.caller, chainInput);
    await w.run(t0 + 5 * minute);
    const run = w.deliveries.at(-1)!;
    const caller: ToolCaller = {
      ...a.caller,
      origin: "wake",
      runId: run.runId,
      turnId: randomUUID(),
    };
    return { a, run, caller };
  }

  it("lets the running check add exactly one next check, 5 minutes or more away", async () => {
    const w = world();
    const { a, run, caller } = await started(w);
    expect(run.chain).toMatchObject({ hop: 1, maxHops: 3 });
    const tooSoon = await w.add(caller, {
      action: "wake",
      payload: "Again",
      when: { inMinutes: 2 },
    });
    expect(tooSoon.error).toMatch(/5 minutes/);
    const next = await w.add(caller, {
      action: "wake",
      payload: "Again",
      when: { inMinutes: 10 },
    });
    expect(next.error).toBeUndefined();
    const twice = await w.add(caller, {
      action: "wake",
      payload: "Again",
      when: { inMinutes: 20 },
    });
    expect(twice.error).toMatch(/already/);
    w.finish(run.runId, a.agentId);
    const chain = db
      .prepare("SELECT state, used_hops FROM schedule_chains")
      .get();
    expect(chain).toMatchObject({ state: "active", used_hops: 2 });
    // The chain lists as one item, at its newest check.
    const list = (await engine!.ui({ kind: "list", agentId: a.agentId })) as {
      chain: { hop: number };
    }[];
    expect(list).toHaveLength(1);
    expect(list[0]!.chain.hop).toBe(2);
  });

  it("ends silently when a check finishes without a next one", async () => {
    const w = world();
    const { a, run } = await started(w);
    w.finish(run.runId, a.agentId);
    expect(db.prepare("SELECT state FROM schedule_chains").get()!.state).toBe(
      "completed",
    );
    expect(w.runs().filter((r) => r.kind === "notice")).toEqual([]);
  });

  it("stops at the deadline with one notice", async () => {
    const w = world();
    const { caller } = await started(w);
    const late = await w.add(caller, {
      action: "wake",
      payload: "Again",
      when: { inMinutes: 5 * 60 },
    });
    expect(late.error).toMatch(/deadline/);
    expect(db.prepare("SELECT state FROM schedule_chains").get()!.state).toBe(
      "deadline",
    );
    expect(w.runs().filter((r) => r.kind === "notice")).toMatchObject([
      { state: "stopped", reason: "deadline" },
    ]);
  });

  it("stops when the checks run out", async () => {
    const w = world();
    const { a, run, caller } = await started(w);
    let current = { run, caller };
    for (let hop = 2; hop <= 3; hop++) {
      expect(
        (
          await w.add(current.caller, {
            action: "wake",
            payload: "Again",
            when: { inMinutes: 10 },
          })
        ).error,
      ).toBeUndefined();
      w.finish(current.run.runId, a.agentId);
      await w.run(w.clock.now + 10 * minute);
      const next = w.deliveries.at(-1)!;
      expect(next.chain?.hop).toBe(hop);
      current = { run: next, caller: { ...caller, runId: next.runId } };
    }
    const over = await w.add(current.caller, {
      action: "wake",
      payload: "Again",
      when: { inMinutes: 10 },
    });
    expect(over.error).toMatch(/all its checks/);
    expect(db.prepare("SELECT state FROM schedule_chains").get()!.state).toBe(
      "hops",
    );
  });

  it("can't be started from the tab or paused", async () => {
    const w = world();
    const { a } = await started(w);
    const scheduleId = idOf(w, a.agentId, 1);
    expect(
      await engine!.ui({ kind: "pause", agentId: a.agentId, scheduleId }),
    ).toHaveProperty("error");
    expect(
      await engine!.ui({ kind: "cancel", agentId: a.agentId, scheduleId }),
    ).toBe(true);
    expect(db.prepare("SELECT state FROM schedule_chains").get()!.state).toBe(
      "cancelled",
    );
  });
});

describe("tab actions", () => {
  it("pauses without moving the next run and resumes with one missed run", async () => {
    const w = world();
    const a = w.agent();
    await w.add(a.caller, {
      when: { cron: "0 9 * * *", timeZone: "Europe/Bucharest" },
    });
    const scheduleId = idOf(w, a.agentId, 1);
    expect(
      await engine!.ui({ kind: "pause", agentId: a.agentId, scheduleId }),
    ).toBe(true);
    await w.run(Date.parse("2026-12-13T12:00:00Z"));
    expect(w.deliveries).toHaveLength(0);
    expect(
      await engine!.ui({ kind: "resume", agentId: a.agentId, scheduleId }),
    ).toBe(true);
    await w.run();
    expect(w.deliveries).toHaveLength(1);
    expect(w.deliveries[0]!.plannedAt).toBe(Date.parse("2026-12-13T07:00:00Z"));
  });

  it("holds a project's schedules while it is archived", async () => {
    const w = world();
    const a = w.agent();
    const side = w.tasks({
      type: "project.create",
      agentId: a.agentId,
      projectId: randomUUID(),
      name: "Side",
    }) as { id: string };
    const chatId = randomUUID();
    w.runtimes({
      type: "runtime.chat.create",
      agentId: a.agentId,
      chatId,
      projectId: side.id,
      title: "Side chat",
      now: t0,
    });
    await w.add(
      { ...a.caller, projectId: side.id, chatId },
      { when: { inMinutes: 10 } },
    );
    db.prepare("UPDATE projects SET archived_at = ? WHERE id = ?").run(
      t0,
      side.id,
    );
    await w.run(t0 + 20 * minute);
    expect(w.deliveries).toHaveLength(0);
    const [item] = (await engine!.ui({ kind: "list", agentId: a.agentId })) as {
      paused: { reason: string };
    }[];
    expect(item!.paused.reason).toBe("project");
    db.prepare("UPDATE projects SET archived_at = NULL WHERE id = ?").run(
      side.id,
    );
    await w.run();
    expect(w.deliveries).toHaveLength(1);
  });

  it("runs now without moving the planned time", async () => {
    const w = world();
    const a = w.agent();
    await w.add(a.caller, {
      when: { cron: "0 9 * * *", timeZone: "Europe/Bucharest" },
    });
    const scheduleId = idOf(w, a.agentId, 1);
    const before = db.prepare("SELECT next_at FROM schedule_items").get()!
      .next_at;
    expect(
      await engine!.ui({ kind: "runNow", agentId: a.agentId, scheduleId }),
    ).toBe(true);
    await w.run();
    expect(w.deliveries).toHaveLength(1);
    expect(w.deliveries[0]!.kind).toBe("now");
    expect(
      db.prepare("SELECT next_at FROM schedule_items").get()!.next_at,
    ).toBe(before);
  });

  it("edits text and timing in one step, dropping the run queued for the old time", async () => {
    const w = world();
    const a = w.agent();
    await w.add(a.caller, { when: { inMinutes: 10 } });
    const scheduleId = idOf(w, a.agentId, 1);
    w.busy.add(a.agentId);
    const edited = await engine!.ui({
      kind: "edit",
      agentId: a.agentId,
      scheduleId,
      chatId: a.chatId,
      input: {
        action: "notify",
        payload: "Drink water",
        importance: "important",
        when: { inMinutes: 30 },
      },
    });
    expect(edited).toMatchObject({
      title: "Drink water",
      nextAt: t0 + 30 * minute,
    });
    const kind = await engine!.ui({
      kind: "edit",
      agentId: a.agentId,
      scheduleId,
      chatId: a.chatId,
      input: {
        action: "wake",
        payload: "x",
        importance: "important",
        when: { inMinutes: 30 },
      },
    });
    expect(kind).toHaveProperty("error");
  });

  it("creates wake-ups from the tab with the same limits", async () => {
    const w = world();
    const a = w.agent();
    const created = await engine!.ui({
      kind: "create",
      agentId: a.agentId,
      projectId: a.projectId,
      chatId: null,
      input: {
        action: "wake",
        payload: "Morning briefing: check my calendar",
        importance: "important",
        when: { cron: "0 9 * * 1-5", timeZone: "Europe/Bucharest" },
      },
    });
    expect(created).toMatchObject({
      createdBy: "user",
      chatId: null,
      title: "Morning briefing",
    });
    const tooOften = await engine!.ui({
      kind: "create",
      agentId: a.agentId,
      projectId: a.projectId,
      chatId: null,
      input: {
        action: "wake",
        payload: "x",
        importance: "important",
        when: { cron: "*/30 * * * *", timeZone: "UTC" },
      },
    });
    expect(tooOften).toHaveProperty("error");
  });
});

describe("history and chat", () => {
  it("filters before paging at 20, newest first", async () => {
    const w = world();
    const a = w.agent();
    await w.add(a.caller, {
      payload: "Stretch",
      when: { everyMinutes: 5 },
      until: new Date(t0 + 23 * hour).toISOString(),
    });
    await w.add(a.caller, {
      payload: "Water",
      importance: "droppable",
      expiryMinutes: 1,
      when: { inMinutes: 1 },
    });
    for (let i = 1; i <= 30; i++) await w.run(t0 + i * 5 * minute);
    const page = (query: object) =>
      engine!.ui({
        kind: "history",
        agentId: a.agentId,
        query: {
          search: "",
          outcomes: ["delivered", "skipped"],
          page: 0,
          ...query,
        },
      }) as Promise<{
        runs: { title: string; plannedAt: number }[];
        total: number;
      }>;
    const first = await page({});
    expect(first.total).toBe(31);
    expect(first.runs).toHaveLength(20);
    expect(first.runs[0]!.plannedAt).toBeGreaterThan(first.runs[19]!.plannedAt);
    expect((await page({ page: 1 })).runs).toHaveLength(11);
    expect((await page({ search: "water" })).total).toBe(1);
    expect((await page({ search: "asleep" })).total).toBe(1);
    expect((await page({ outcomes: ["skipped"] })).total).toBe(1);
  });

  it("adds one inbox item per firing, independently of chat unread and old reminder cards", async () => {
    const w = world();
    const a = w.agent();
    await w.add(a.caller, { when: { inMinutes: 1 }, payload: "An older card" });
    await w.run(t0 + minute);
    migrate(
      db,
      [
        agentRegistrySchema,
        projectsSchema,
        tasksSchema,
        runtimeSchema,
        scheduleSchema,
        notificationsSchema,
      ],
      join(root, "backups"),
    );
    const notifications = notificationRepository(db);
    const list = () =>
      notifications({ type: "notifications.inbox", request: { kind: "list" } });
    expect(list()).toMatchObject({ items: [] });

    await w.add(a.caller, {
      when: { inMinutes: 1 },
      payload: "New reminder: Bring the documents",
    });
    await w.run(t0 + 4 * minute);
    const run = w.deliveries.at(-1)!;
    const event = {
      type: "notifications.delivered",
      agentId: a.agentId,
      scheduleId: run.scheduleId,
      runId: run.runId,
    } as const;
    expect(notifications(event)).toMatchObject({
      source: {
        kind: "reminder",
        agentId: a.agentId,
        chatId: a.chatId,
        runId: run.runId,
      },
      title: "New reminder",
      preview: "New reminder: Bring the documents",
      late: true,
      read: false,
    });
    expect(notifications({ ...event, agentId: randomUUID() })).toBeNull();
    expect(
      w.runtimes({ type: "runtime.chat.unread", agentId: a.agentId }),
    ).toBe(0);
    expect(list()).toMatchObject({ items: [{ id: 1, read: false }] });
    expect(db.prepare("PRAGMA integrity_check").get()).toEqual({
      integrity_check: "ok",
    });
    expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
  });

  it("retains unread notices when a source agent is removed", async () => {
    const w = world();
    const { agentId, caller } = w.agent();
    const schemas = [
      agentRegistrySchema,
      projectsSchema,
      tasksSchema,
      runtimeSchema,
      scheduleSchema,
    ];
    const backups = join(root, "backups");
    migrate(
      db,
      [
        ...schemas,
        {
          ...notificationsSchema,
          migrations: notificationsSchema.migrations.slice(0, 1),
        },
      ],
      backups,
    );
    const notifications = notificationRepository(db);
    const list = () =>
      notifications({ type: "notifications.inbox", request: { kind: "list" } });
    const orphan = randomUUID();
    db.prepare(
      `INSERT INTO notifications_inbox (event_key, source, title, preview, at)
      VALUES (?, ?, '', '', ?)`,
    ).run(
      "orphan",
      JSON.stringify({
        kind: "delivery",
        agentId: orphan,
        scheduleId: randomUUID(),
      }),
      t0,
    );
    await w.add(caller, { when: { inMinutes: 1 } });
    await w.run(t0 + minute);
    notifications({
      type: "notifications.notice",
      notice: { kind: "update", version: "3.0.0" },
      at: t0,
    });
    migrate(db, [...schemas, notificationsSchema], backups);
    expect(list()).toMatchObject({
      items: [
        { source: { kind: "reminder", agentId } },
        { source: { kind: "update" } },
        { source: { kind: "delivery", agentId: orphan } },
      ],
    });
    const before = list();
    registryRepository(db)({ type: "registry.delete", agentId });
    expect(list()).toEqual(before);
    expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
  });

  it("keeps the saved mute and persists independent sound settings", () => {
    const schemas = [
      agentRegistrySchema,
      projectsSchema,
      tasksSchema,
      runtimeSchema,
      scheduleSchema,
    ];
    const backups = join(root, "backups");
    migrate(
      db,
      [
        ...schemas,
        {
          ...notificationsSchema,
          migrations: notificationsSchema.migrations.slice(0, 2),
        },
      ],
      backups,
    );
    db.exec("INSERT INTO notifications_settings VALUES (1, 1)");
    migrate(db, [...schemas, notificationsSchema], backups);

    const read = () =>
      notificationRepository(db)({
        type: "notifications.inbox",
        request: { kind: "sounds" },
      });
    expect(read()).toEqual({
      notificationSound: "wood-tap",
      notificationEnabled: false,
      messageSound: "message-chime",
      messageEnabled: true,
    });

    const notifications = notificationRepository(db);
    notifications({
      type: "notifications.inbox",
      request: {
        kind: "setSounds",
        settings: { notificationSound: "sea-glass" },
      },
    });
    notifications({
      type: "notifications.inbox",
      request: {
        kind: "setSounds",
        settings: { messageSound: "warm-bubble", messageEnabled: false },
      },
    });
    expect(read()).toEqual({
      notificationSound: "sea-glass",
      notificationEnabled: false,
      messageSound: "warm-bubble",
      messageEnabled: false,
    });
    expect(db.prepare("PRAGMA integrity_check").get()).toEqual({
      integrity_check: "ok",
    });
    expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
  });

  it("reads replies after a reminder visit without clearing older unread replies", () => {
    const w = world();
    const { agentId, chatId } = w.agent();
    function reply(repliedAt: number) {
      w.runtimes({
        type: "runtime.chat.record",
        agentId,
        chatId,
        turn: {
          turnId: randomUUID(),
          prompt: "Question",
          text: "Reply",
          sentAt: repliedAt - 1,
          repliedAt,
          activities: [],
        },
      });
    }
    const unread = () => w.runtimes({ type: "runtime.chat.unread", agentId });
    reply(t0 + 1);
    reply(t0 + 3);
    expect(unread()).toBe(2);
    const read = {
      type: "runtime.chat.read",
      agentId,
      chatId,
      now: t0 + 4,
    } as const;
    expect(w.runtimes({ ...read, after: t0 + 2 })).toBe(true);
    expect(unread()).toBe(1);
    expect(w.runtimes({ ...read, after: t0 + 2 })).toBe(false);
    expect(w.runtimes(read)).toBe(true);
    expect(unread()).toBe(0);
  });

  it("raises one delivery notice after three unavailable attempts and resets the incident on delivery", async () => {
    migrate(
      db,
      [
        agentRegistrySchema,
        projectsSchema,
        tasksSchema,
        runtimeSchema,
        scheduleSchema,
        notificationsSchema,
      ],
      join(root, "backups"),
    );
    const w = world();
    const a = w.agent();
    const at = t0 + minute;
    await w.add(a.caller, { when: { inMinutes: 1 } });
    const scheduleId = idOf(w, a.agentId, 1);
    w.repo({
      type: "schedule.advance",
      now: at,
      plans: [{ scheduleId, expected: at, plannedAt: at, nextAt: null }],
    });
    const [run] = w.runs() as { id: string }[];
    expect(
      w.repo({ type: "schedule.begin", runId: run!.id, now: at }),
    ).toHaveProperty("run");
    const notifications = notificationRepository(db);
    const failed = () =>
      notifications({
        type: "notifications.notice",
        at,
        notice: {
          kind: "delivery",
          agentId: a.agentId,
          scheduleId,
          runId: run!.id,
        },
      });
    expect(failed()).toBeNull();
    expect(failed()).toBeNull();
    expect(failed()).toMatchObject({
      source: { kind: "delivery", agentId: a.agentId, scheduleId },
      read: false,
    });
    expect(failed()).toBeNull();
    expect(
      w.repo({
        type: "schedule.deliver",
        agentId: a.agentId,
        runId: run!.id,
        chatId: a.chatId,
        turnId: null,
        newChat: false,
        fallback: null,
        now: at,
      }),
    ).toMatchObject({ ok: true });
    expect(
      db.prepare("SELECT count(*) AS total FROM notifications_attempts").get()
        ?.total,
    ).toBe(0);
    expect(
      notifications({ type: "notifications.inbox", request: { kind: "list" } }),
    ).toMatchObject({
      items: [
        { source: { kind: "reminder" } },
        { source: { kind: "delivery" } },
      ],
    });
  });

  it("deduplicates system notices and preserves arrivals outside the bulk-read snapshot", () => {
    migrate(
      db,
      [
        agentRegistrySchema,
        projectsSchema,
        tasksSchema,
        runtimeSchema,
        scheduleSchema,
        notificationsSchema,
      ],
      join(root, "backups"),
    );
    const notifications = notificationRepository(db);
    const update = (version: string, at: number) =>
      notifications({
        type: "notifications.notice",
        at,
        notice: { kind: "update", version },
      });
    expect(update("8.0.0", t0)).toMatchObject({ id: 1, read: false });
    expect(update("8.0.0", t0 + 1)).toBeNull();
    // Insertion order also protects an arrival whose clock timestamp is older.
    expect(update("8.0.1", t0 - 1)).toMatchObject({ read: false });
    notifications({
      type: "notifications.inbox",
      request: { kind: "readThrough", through: 1 },
    });
    expect(
      notificationRepository(db)({
        type: "notifications.inbox",
        request: { kind: "list" },
      }),
    ).toMatchObject({
      items: [{ id: 1, read: true }, { read: false }],
    });
  });

  it("shows reminder cards after the turn they followed, and the chip of the reply that set them", async () => {
    const w = world();
    const a = w.agent();
    const turnId = randomUUID();
    w.runtimes({
      type: "runtime.chat.record",
      agentId: a.agentId,
      chatId: a.chatId,
      turn: {
        turnId,
        prompt: "Remind me",
        text: "Set",
        sentAt: t0,
        repliedAt: t0,
        activities: [],
      },
    });
    await w.add({ ...a.caller, turnId }, { when: { inMinutes: 10 } });
    await w.run(t0 + 10 * minute);
    const marks = w.repo({
      type: "schedule.marks",
      agentId: a.agentId,
      chatId: a.chatId,
      turnIds: [turnId],
      head: true,
    }) as { kind: string; after?: string; seen?: boolean }[];
    expect(marks.map((mark) => mark.kind).sort()).toEqual(["reminder", "set"]);
    expect(marks.find((mark) => mark.kind === "reminder")).toMatchObject({
      after: turnId,
      seen: false,
    });
    expect(
      w.repo({ type: "schedule.notes", agentId: a.agentId, chatId: a.chatId }),
    ).toEqual([
      expect.stringMatching(/Reminder shown .*: Stand up and stretch/),
    ]);
    // Another agent asking for the same chat sees nothing.
    const b = w.agent();
    expect(
      w.repo({
        type: "schedule.marks",
        agentId: b.agentId,
        chatId: a.chatId,
        turnIds: [turnId],
        head: true,
      }),
    ).toEqual([]);
  });
});

describe("plan", () => {
  it("collapses catch-up for intervals and ends at until", () => {
    const anchor = t0;
    expect(
      plan(
        {
          scheduleId: randomUUID(),
          nextAt: anchor,
          timing: { type: "every", minutes: 5, anchor },
          until: anchor + hour,
        },
        anchor + 2 * hour,
      ),
    ).toMatchObject({ plannedAt: anchor + 55 * minute, nextAt: null });
  });
});

describe("review fixes", () => {
  it("re-checks a started wake-up at the last barrier: an expired run doesn't happen", async () => {
    const w = world();
    const a = w.agent();
    await w.add(a.caller, {
      action: "wake",
      payload: "Check it",
      importance: "droppable",
      expiryMinutes: 1,
      when: { inMinutes: 10 },
    });
    w.busy.add(a.agentId);
    w.clock.now = t0 + 10 * minute;
    db.prepare("UPDATE schedule_items SET next_at = ?").run(t0 + 10 * minute);
    w.repo({ type: "schedule.due", now: w.clock.now, limit: 10 });
    await w.run();
    const [run] = w.runs() as { id: string }[];
    // Claimed just before expiry; the agent took long to open.
    db.prepare(
      "UPDATE schedule_runs SET state = 'pending', retry_at = NULL WHERE id = ?",
    ).run(run!.id);
    expect(
      w.repo({ type: "schedule.begin", runId: run!.id, now: w.clock.now }),
    ).toHaveProperty("run");
    const delivered = w.repo({
      type: "schedule.deliver",
      agentId: a.agentId,
      runId: run!.id,
      chatId: a.chatId,
      turnId: randomUUID(),
      newChat: false,
      fallback: null,
      now: t0 + 12 * minute,
    });
    expect(delivered).toMatchObject({ ok: false });
    expect(w.runs()).toMatchObject([{ state: "skipped", reason: "expired" }]);
  });

  it("charges Run now to the ordinary budget and ends it with its repeat", async () => {
    const w = world();
    const a = w.agent();
    await w.add(a.caller, {
      action: "wake",
      payload: "Watch",
      when: { everyMinutes: 30 },
      until: new Date(t0 + 2 * hour).toISOString(),
    });
    const scheduleId = idOf(w, a.agentId, 1);
    db.prepare(
      `INSERT INTO schedule_runs (id, schedule_id, agent_id, kind, planned_at, state, started_at, ended_at, rate, created_at)
      VALUES (?, ?, ?, 'now', ?, 'finished', ?, ?, 'ordinary', ?)`,
    ).run(`${scheduleId}:x1`, scheduleId, a.agentId, t0, t0, t0, t0);
    for (const n of [2, 3])
      db.prepare(
        `INSERT INTO schedule_runs (id, schedule_id, agent_id, kind, planned_at, state, started_at, ended_at, rate, created_at)
        VALUES (?, ?, ?, 'now', ?, 'finished', ?, ?, 'ordinary', ?)`,
      ).run(`${scheduleId}:x${n}`, scheduleId, a.agentId, t0, t0, t0, t0);
    expect(
      await engine!.ui({ kind: "runNow", agentId: a.agentId, scheduleId }),
    ).toHaveProperty("error");
    db.prepare("DELETE FROM schedule_runs WHERE id LIKE ?").run(
      `${scheduleId}:x%`,
    );
    w.busy.add(a.agentId);
    expect(
      await engine!.ui({ kind: "runNow", agentId: a.agentId, scheduleId }),
    ).toBe(true);
    // The repeat ends while the agent is busy: the manual run ends with it.
    await w.run(t0 + 3 * hour);
    expect(w.runs().find((run) => run.kind === "now")).toMatchObject({
      state: "skipped",
      reason: "ended",
    });
  });

  it("keeps what a delivered reminder said after an edit", async () => {
    const w = world();
    const a = w.agent();
    await w.add(a.caller, {
      payload: "Stand up",
      when: { cron: "0 9 * * *", timeZone: "UTC" },
    });
    await w.run(Date.parse("2026-12-12T09:00:30Z"));
    const scheduleId = idOf(w, a.agentId, 1);
    await engine!.ui({
      kind: "edit",
      agentId: a.agentId,
      scheduleId,
      chatId: a.chatId,
      input: {
        action: "notify",
        payload: "Take medication",
        importance: "important",
        when: { cron: "0 9 * * *", timeZone: "UTC" },
      },
    });
    const marks = w.repo({
      type: "schedule.marks",
      agentId: a.agentId,
      chatId: a.chatId,
      turnIds: [],
      head: true,
    }) as { kind: string; text?: string }[];
    expect(marks.find((mark) => mark.kind === "reminder")?.text).toBe(
      "Stand up",
    );
  });
});

describe("the last barrier", () => {
  /** A due wake-up claimed by the scheduler, its agent still opening. */
  async function claimed(input: Partial<ScheduleInput>, at = 10 * minute) {
    const w = world();
    const a = w.agent();
    await w.add(a.caller, { action: "wake", payload: "Check it", ...input });
    w.busy.add(a.agentId);
    await w.run(t0 + at);
    const [run] = w.runs() as { id: string }[];
    db.prepare("UPDATE schedule_runs SET retry_at = NULL WHERE id = ?").run(
      run!.id,
    );
    expect(
      w.repo({ type: "schedule.begin", runId: run!.id, now: w.clock.now }),
    ).toHaveProperty("run");
    const deliver = (now: number) =>
      w.repo({
        type: "schedule.deliver",
        agentId: a.agentId,
        runId: run!.id,
        chatId: a.chatId,
        turnId: randomUUID(),
        newChat: false,
        fallback: null,
        now,
      });
    const starts = () =>
      w.repo({
        type: "schedule.limits",
        agentId: a.agentId,
        now: w.clock.now,
      }) as {
        wakeStarts: number;
        budgetStarts: number;
      };
    return { w, a, run: run!, deliver, starts };
  }

  it("lets a cancel win over a claimed one-shot, and refunds its start", async () => {
    const { w, a, deliver, starts } = await claimed({
      when: { inMinutes: 10 },
    });
    expect(starts().wakeStarts).toBe(1);
    const scheduleId = idOf(w, a.agentId, 1);
    expect(
      await engine!.ui({ kind: "cancel", agentId: a.agentId, scheduleId }),
    ).toBe(true);
    expect(deliver(w.clock.now)).toMatchObject({ ok: false });
    expect(w.runs()).toMatchObject([{ state: "cancelled" }]);
    expect(starts().wakeStarts).toBe(0);
  });

  it("stops a chain whose deadline passed while the agent opened", async () => {
    const { w, deliver, starts } = await claimed(
      {
        when: { inMinutes: 5 },
        chain: { deadline: new Date(t0 + 6 * minute).toISOString() },
      },
      5 * minute,
    );
    expect(deliver(t0 + 7 * minute)).toMatchObject({
      ok: false,
      events: [{ type: "schedule.chain.stopped", chatId: expect.any(String) }],
    });
    expect(db.prepare("SELECT state FROM schedule_chains").get()!.state).toBe(
      "deadline",
    );
    expect(
      w
        .runs()
        .map((run) => run.state)
        .sort(),
    ).toEqual(["cancelled", "stopped"]);
    expect(starts().budgetStarts).toBe(0);
  });

  it("refunds the start of a run rejected for expiry", async () => {
    const { deliver, starts } = await claimed({
      importance: "droppable",
      expiryMinutes: 1,
      when: { inMinutes: 10 },
    });
    expect(deliver(t0 + 12 * minute)).toMatchObject({ ok: false });
    expect(starts().wakeStarts).toBe(0);
  });
});
