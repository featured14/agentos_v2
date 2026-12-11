import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import {
  historyPageSize,
  runNotes,
  scheduleItem,
  scheduleLimits,
  scheduleMark,
  scheduleRun,
  scheduleTitle,
  timing as timingSchema,
  type RunReason,
  type ScheduleItem,
  type ScheduleMark,
  type ScheduleRun,
} from "../shared/schedule";
import type { Timing } from "../shared/schedule-time";
import { transaction } from "../storage/migrations";
import { TaskRuleError } from "../tasks/storage";
import type {
  DueRun,
  ScheduleDefinition,
  ScheduleEvent,
  ScheduleStorageRequest,
} from "./storage";

type Row = Record<string, SQLInputValue>;
type Request<T extends ScheduleStorageRequest["type"]> = Extract<
  ScheduleStorageRequest,
  { type: T }
>;

const hour = 3_600_000;
const minute = 60_000;

const selectItems = `SELECT s.*, p.name AS project_name, p.archived_at AS project_archived,
  c.title AS chat_title, ch.deadline AS chain_deadline, ch.max_hops AS chain_max,
  ch.used_hops AS chain_used, ch.state AS chain_state
  FROM schedule_items AS s
  JOIN projects AS p ON p.id = s.project_id AND p.agent_id = s.agent_id
  LEFT JOIN runtime_chats AS c ON c.id = s.chat_id AND c.agent_id = s.agent_id
  LEFT JOIN schedule_chains AS ch ON ch.id = s.chain_id`;

/** A run that has not happened: waiting, or claimed by the scheduler but
 *  not yet shown or handed to the agent (a cancel or stop still wins). */
const unstarted = `(state = 'pending' OR (state = 'started' AND turn_id IS NULL))`;
const unstartedRun = unstarted.replace(/state|turn_id/g, (name) => `r.${name}`);

/** Schedules that may run now: active, not paused, in an active project,
 *  and (for chain checks) in an active chain. */
const eligible = `s.paused_at IS NULL AND p.archived_at IS NULL
  AND (s.chain_id IS NULL OR ch.state = 'active')`;

/** Wake-ups that count toward the agent's ten active ones: each active
 *  chain once, other wake-ups while active or with a run still to start. */
const activeWakesSql = `(SELECT count(*) FROM schedule_items AS w
    WHERE w.agent_id = ?1 AND w.action = 'wake' AND w.chain_id IS NULL
      AND (w.state = 'active' OR EXISTS (SELECT 1 FROM schedule_runs AS r
        WHERE r.schedule_id = w.id AND r.state IN ('pending', 'started'))))
  + (SELECT count(*) FROM schedule_chains WHERE agent_id = ?1 AND state = 'active')`;

const readTiming = (value: unknown): Timing | null => {
  try {
    const parsed = timingSchema.safeParse(JSON.parse(String(value)));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
};

const num = (value: unknown) =>
  value === null || value === undefined ? null : Number(value);
const like = (text: string) =>
  "%" + text.toLowerCase().replace(/[\\%_]/g, (c) => "\\" + c) + "%";

export function scheduleRepository(db: DatabaseSync) {
  const rule = (message: string): never => {
    throw new TaskRuleError(message);
  };

  function readItem(row: Row): ScheduleItem {
    const value = readTiming(row.timing);
    const damaged = value === null;
    const running = db
      .prepare(
        `SELECT id, chat_id FROM schedule_runs
        WHERE schedule_id = ? AND state = 'started' AND kind != 'notice'
        ORDER BY started_at DESC LIMIT 1`,
      )
      .get(row.id as string);
    const waiting = db
      .prepare(
        `SELECT id, planned_at, retry_at, limited FROM schedule_runs
        WHERE schedule_id = ? AND state = 'pending' ORDER BY planned_at LIMIT 1`,
      )
      .get(row.id as string);
    const projectArchived = num(row.project_archived);
    return scheduleItem.parse({
      id: row.id,
      number: row.number,
      action: row.action,
      importance: row.importance,
      expiryMinutes: num(row.expiry_minutes),
      payload: damaged ? null : row.payload,
      title: damaged
        ? "Schedule details can't be read"
        : scheduleTitle(String(row.payload)),
      timing: value,
      until: num(row.repeat_until),
      state: row.state,
      paused:
        row.paused_at !== null
          ? { at: row.paused_at, reason: "user" }
          : projectArchived !== null
            ? { at: projectArchived, reason: "project" }
            : null,
      nextAt: row.state === "active" ? num(row.next_at) : null,
      createdAt: row.created_at,
      createdBy: row.created_by,
      originChatId: row.origin_chat_id ?? null,
      projectId: row.project_id,
      projectName: row.project_name,
      chatId: row.chat_id ?? null,
      chatTitle: row.chat_title ?? null,
      chain:
        row.chain_id === null
          ? null
          : {
              id: row.chain_id,
              hop: row.chain_hop,
              maxHops: row.chain_max,
              usedHops: row.chain_used,
              deadline: row.chain_deadline,
              state: row.chain_state,
            },
      damaged,
      running: running
        ? { runId: running.id, chatId: running.chat_id ?? null }
        : null,
      waiting: waiting
        ? {
            runId: waiting.id,
            plannedAt: waiting.planned_at,
            retryAt: num(waiting.retry_at),
            limit: waiting.limited === 1,
          }
        : null,
      cancelledAt: num(row.cancelled_at),
    });
  }

  const item = (agentId: string, scheduleId: string) => {
    const row = db
      .prepare(`${selectItems} WHERE s.id = ? AND s.agent_id = ?`)
      .get(scheduleId, agentId);
    return row ? readItem(row) : null;
  };

  /** One of the agent's schedules, limited to a project when given. */
  function own(agentId: string, scheduleId: string, projectId?: string) {
    const found = item(agentId, scheduleId);
    if (!found || (projectId && found.projectId !== projectId))
      rule("Schedule not found.");
    return found!;
  }

  const runSelect = `SELECT r.*, coalesce(r.payload, s.payload) AS payload, s.action, s.number, s.timing, s.project_id,
    p.name AS project_name, s.chain_hop, ch.max_hops AS chain_max
    FROM schedule_runs AS r
    JOIN schedule_items AS s ON s.id = r.schedule_id
    JOIN projects AS p ON p.id = s.project_id
    LEFT JOIN schedule_chains AS ch ON ch.id = s.chain_id`;

  function readRun(row: Row): ScheduleRun {
    const damaged = readTiming(row.timing) === null;
    return scheduleRun.parse({
      id: row.id,
      scheduleId: row.schedule_id,
      number: row.number,
      action: row.action,
      title: damaged
        ? "Schedule details can't be read"
        : scheduleTitle(String(row.payload)),
      projectId: row.project_id,
      projectName: row.project_name,
      chain:
        row.chain_hop === null
          ? null
          : { hop: row.chain_hop, maxHops: row.chain_max },
      kind: row.kind === "now" ? "now" : "planned",
      plannedAt: row.planned_at,
      startedAt: num(row.started_at),
      endedAt: num(row.ended_at),
      outcome: row.state === "started" ? "running" : row.state,
      reason: row.reason ?? null,
      late: row.late === 1,
      chatId: row.chat_id ?? null,
      turnId: row.turn_id ?? null,
      fallback: row.fallback ?? null,
      damaged,
    });
  }

  /** The chat a notice about a schedule goes to, with its position. */
  function noticeTarget(scheduleId: string) {
    const row = db
      .prepare(
        `SELECT s.chat_id, (SELECT max(t.rowid) FROM runtime_chat_turns AS t
          WHERE t.chat_id = s.chat_id) AS after_row
        FROM schedule_items AS s
        JOIN runtime_chats AS c ON c.id = s.chat_id AND c.agent_id = s.agent_id
        WHERE s.id = ?`,
      )
      .get(scheduleId);
    return {
      chatId: (row?.chat_id as string | undefined) ?? null,
      afterRow: num(row?.after_row ?? null),
    };
  }

  function event(
    type: ScheduleEvent["type"],
    runId: string,
    now: number,
  ): ScheduleEvent | undefined {
    const row = db
      .prepare(
        "SELECT agent_id, schedule_id, chat_id FROM schedule_runs WHERE id = ?",
      )
      .get(runId);
    if (!row) return undefined;
    return {
      type,
      agentId: String(row.agent_id),
      scheduleId: String(row.schedule_id),
      runId,
      chatId: (row.chat_id as string | null) ?? null,
      at: now,
    };
  }

  /** Ends a pending run without starting it; notices go to its chat. */
  function endPending(
    runId: string,
    scheduleId: string,
    state: "skipped" | "cancelled",
    reason: RunReason,
    now: number,
  ) {
    const target = noticeTarget(scheduleId);
    return (
      Number(
        db
          .prepare(
            `UPDATE schedule_runs SET state = ?, reason = ?, ended_at = ?,
              chat_id = coalesce(chat_id, ?), after_row = coalesce(after_row, ?),
              started_at = NULL, rate = NULL
            WHERE id = ? AND ${unstarted}`,
          )
          .run(state, reason, now, target.chatId, target.afterRow, runId)
          .changes,
      ) > 0
    );
  }

  /** Stops a chain once, with one notice in its chat. */
  function stopChain(
    chainId: string,
    state: "deadline" | "hops",
    now: number,
  ): ScheduleEvent | undefined {
    const changed = db
      .prepare(
        `UPDATE schedule_chains SET state = ?, ended_at = ?
        WHERE id = ? AND state = 'active'`,
      )
      .run(state, now, chainId).changes;
    if (!Number(changed)) return undefined;
    const last = db
      .prepare(
        `SELECT id, agent_id FROM schedule_items WHERE chain_id = ?
        ORDER BY chain_hop DESC LIMIT 1`,
      )
      .get(chainId)!;
    const lastId = String(last.id);
    for (const run of db
      .prepare(
        `SELECT r.id, r.schedule_id FROM schedule_runs AS r
        JOIN schedule_items AS s ON s.id = r.schedule_id
        WHERE s.chain_id = ? AND ${unstartedRun}`,
      )
      .all(chainId))
      endPending(
        String(run.id),
        String(run.schedule_id),
        "cancelled",
        state,
        now,
      );
    db.prepare(
      `UPDATE schedule_items SET state = 'completed', next_at = NULL, updated_at = ?
      WHERE chain_id = ? AND state = 'active'`,
    ).run(now, chainId);
    const target = noticeTarget(lastId);
    const noticeId = `${lastId}:stop`;
    db.prepare(
      `INSERT OR IGNORE INTO schedule_runs (id, schedule_id, agent_id, kind,
        planned_at, state, reason, ended_at, chat_id, after_row, created_at)
      VALUES (?, ?, ?, 'notice', ?, 'stopped', ?, ?, ?, ?, ?)`,
    ).run(
      noticeId,
      lastId,
      String(last.agent_id),
      now,
      state,
      now,
      target.chatId,
      target.afterRow,
      now,
    );
    return event("schedule.chain.stopped", noticeId, now);
  }

  function startsInHour(agentId: string, rate: string, now: number) {
    const row = db
      .prepare(
        `SELECT count(*) AS n, min(started_at) AS oldest FROM schedule_runs
        WHERE agent_id = ? AND rate = ? AND started_at > ?`,
      )
      .get(agentId, rate, now - hour)!;
    return { count: Number(row.n), oldest: num(row.oldest) };
  }
  const rateLimit = (rate: string) =>
    rate === "budget"
      ? scheduleLimits.budgetStartsPerHour
      : scheduleLimits.wakeStartsPerHour;

  function checkChat(
    agentId: string,
    projectId: string,
    chatId: string | null,
  ) {
    if (chatId === null) return;
    const chat = db
      .prepare(
        "SELECT project_id FROM runtime_chats WHERE id = ? AND agent_id = ?",
      )
      .get(chatId, agentId);
    if (!chat || chat.project_id !== projectId)
      rule("Choose a chat of this schedule's project.");
  }

  function definitionValues(definition: ScheduleDefinition) {
    return [
      definition.importance,
      definition.expiryMinutes,
      definition.payload,
      JSON.stringify(definition.timing),
      definition.until,
      definition.rate,
      definition.nextAt,
    ] as const;
  }

  function insertItem(
    values: {
      id: string;
      agentId: string;
      projectId: string;
      chatId: string | null;
      authority: string | null;
      chainId: string | null;
      chainHop: number | null;
      createdBy: string;
      originChatId: string | null;
      originTurnId: string | null;
      now: number;
    },
    definition: ScheduleDefinition,
  ) {
    const number =
      Number(
        db
          .prepare(
            "SELECT coalesce(max(number), 0) AS n FROM schedule_items WHERE agent_id = ?",
          )
          .get(values.agentId)!.n,
      ) + 1;
    db.prepare(
      `INSERT INTO schedule_items (id, agent_id, number, project_id, chat_id,
        action, importance, expiry_minutes, payload, timing, repeat_until, rate,
        next_at, authority, chain_id, chain_hop, state, created_by,
        origin_chat_id, origin_turn_id, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?, ?, ?)`,
    ).run(
      values.id,
      values.agentId,
      number,
      values.projectId,
      values.chatId,
      definition.action,
      ...definitionValues(definition),
      values.authority,
      values.chainId,
      values.chainHop,
      values.createdBy,
      values.originChatId,
      values.originTurnId,
      values.now,
      values.now,
    );
  }

  function create(request: Request<"schedule.create">) {
    const { agentId, projectId, definition } = request;
    return transaction(db, () => {
      const project = db
        .prepare(
          "SELECT archived_at FROM projects WHERE id = ? AND agent_id = ?",
        )
        .get(projectId, agentId);
      if (!project || project.archived_at !== null)
        rule("Choose an active project of this agent.");
      if (definition.action === "notify" && request.chatId === null)
        rule("Choose the chat a reminder shows in.");
      checkChat(agentId, projectId, request.chatId);
      if (definition.action === "wake") {
        if (request.authority === null)
          rule("A wake-up needs your own request.");
        const active = Number(
          db.prepare(`SELECT ${activeWakesSql} AS n`).get(agentId)!.n,
        );
        if (active >= scheduleLimits.activeWakes)
          rule(
            "This agent already has 10 active wake-ups, the most allowed. Cancel one first.",
          );
      }
      if (request.chain)
        db.prepare(
          `INSERT INTO schedule_chains (id, agent_id, deadline, max_hops,
            used_hops, state, created_at) VALUES (?, ?, ?, ?, 1, 'active', ?)`,
        ).run(
          request.chain.chainId,
          agentId,
          request.chain.deadline,
          request.chain.maxHops,
          request.now,
        );
      insertItem(
        {
          id: request.scheduleId,
          agentId,
          projectId,
          chatId: request.chatId,
          authority: request.authority,
          chainId: request.chain?.chainId ?? null,
          chainHop: request.chain ? 1 : null,
          createdBy: request.createdBy,
          originChatId: request.originChatId,
          originTurnId: request.originTurnId,
          now: request.now,
        },
        definition,
      );
      return item(agentId, request.scheduleId)!;
    });
  }

  function continueChain(request: Request<"schedule.continue">) {
    const { agentId, now, definition } = request;
    return transaction(db, () => {
      const parent = db
        .prepare(
          `SELECT s.* FROM schedule_runs AS r
          JOIN schedule_items AS s ON s.id = r.schedule_id
          WHERE r.id = ? AND r.agent_id = ? AND r.state = 'started'`,
        )
        .get(request.runId, agentId);
      if (
        !parent ||
        parent.id !== request.scheduleId ||
        parent.chain_id === null
      )
        return rule("Only a running chain check can schedule the next one.");
      const chain = db
        .prepare(
          "SELECT * FROM schedule_chains WHERE id = ? AND state = 'active'",
        )
        .get(String(parent.chain_id));
      if (!chain) return rule("This chain has ended.");
      const hop = Number(parent.chain_hop) + 1;
      if (
        db
          .prepare(
            "SELECT 1 FROM schedule_items WHERE chain_id = ? AND chain_hop >= ?",
          )
          .get(String(chain.id), hop)
      )
        return rule("This check already scheduled the next one.");
      if (definition.timing.type !== "once")
        return rule("The next check is a one-off wake-up (inMinutes or at).");
      if (definition.nextAt < now + scheduleLimits.shortGapMs)
        return rule("The next check must be at least 5 minutes from now.");
      const chainId = String(chain.id);
      if (definition.nextAt >= Number(chain.deadline)) {
        const stopped = stopChain(chainId, "deadline", now);
        return { stopped: "deadline" as const, event: stopped! };
      }
      if (Number(chain.used_hops) >= Number(chain.max_hops)) {
        const stopped = stopChain(chainId, "hops", now);
        return { stopped: "hops" as const, event: stopped! };
      }
      db.prepare(
        "UPDATE schedule_chains SET used_hops = used_hops + 1 WHERE id = ?",
      ).run(chainId);
      const id = crypto.randomUUID();
      insertItem(
        {
          id,
          agentId,
          projectId: String(parent.project_id),
          chatId: (parent.chat_id as string | null) ?? null,
          authority: "chain",
          chainId,
          chainHop: hop,
          createdBy: "agent",
          originChatId: (parent.origin_chat_id as string | null) ?? null,
          originTurnId: request.originTurnId,
          now,
        },
        { ...definition, rate: "budget" },
      );
      return item(agentId, id)!;
    });
  }

  function list(request: Request<"schedule.list">) {
    const where = ["s.agent_id = ?"];
    const values: SQLInputValue[] = [request.agentId];
    if (request.projectId) {
      where.push("s.project_id = ?");
      values.push(request.projectId);
    }
    if (request.beforeNumber) {
      where.push("s.number < ?");
      values.push(request.beforeNumber);
    }
    const upcoming = `(s.state = 'active' OR EXISTS (SELECT 1 FROM schedule_runs AS r
      WHERE r.schedule_id = s.id AND r.state IN ('pending', 'started')))`;
    if (request.state === "upcoming") where.push(upcoming);
    else if (request.state) {
      where.push("s.state = ?");
      values.push(request.state);
    }
    // A chain shows as its newest check.
    where.push(`(s.chain_id IS NULL OR s.chain_hop =
      (SELECT max(o.chain_hop) FROM schedule_items AS o WHERE o.chain_id = s.chain_id))`);
    const rows = db
      .prepare(
        `${selectItems} WHERE ${where.join(" AND ")} ORDER BY s.number DESC LIMIT ?`,
      )
      .all(...values, request.limit);
    return rows.map(readItem);
  }

  function get(request: Request<"schedule.get">) {
    const row = request.scheduleId
      ? db
          .prepare(`${selectItems} WHERE s.id = ? AND s.agent_id = ?`)
          .get(request.scheduleId, request.agentId)
      : db
          .prepare(`${selectItems} WHERE s.number = ? AND s.agent_id = ?`)
          .get(request.number ?? 0, request.agentId);
    if (!row || (request.projectId && row.project_id !== request.projectId))
      return null;
    // A chain's runs are every check's.
    const runs = db
      .prepare(
        `${runSelect} WHERE r.agent_id = ? AND (r.schedule_id = ? OR
          (s.chain_id IS NOT NULL AND s.chain_id = ?)) AND r.state != 'pending'
        ORDER BY r.planned_at DESC, r.rowid DESC LIMIT 8`,
      )
      .all(
        request.agentId,
        String(row.id),
        (row.chain_id as string | null) ?? "",
      );
    return { item: readItem(row), runs: runs.map(readRun) };
  }

  /** A schedule the user may pause, resume, edit or run now. */
  function plain(found: ScheduleItem, verb: string) {
    if (found.chain)
      rule(`A chain can't be ${verb}. Cancel it to stop every check.`);
    if (found.damaged) rule("This schedule can't be read. You can cancel it.");
    if (found.state === "cancelled") rule("This schedule was cancelled.");
    return found;
  }

  function edit(request: Request<"schedule.edit">) {
    const { agentId, definition, now } = request;
    return transaction(db, () => {
      const found = plain(
        own(agentId, request.scheduleId, request.projectId),
        "edited",
      );
      if (found.state !== "active" && !found.waiting)
        rule("This schedule has finished.");
      if (definition.action !== found.action)
        rule("A schedule keeps its kind. Create a new one instead.");
      if (definition.action === "notify" && request.chatId === null)
        rule("Choose the chat a reminder shows in.");
      checkChat(agentId, found.projectId, request.chatId);
      db.prepare(
        `UPDATE schedule_items SET importance = ?, expiry_minutes = ?, payload = ?,
          timing = ?, repeat_until = ?, rate = ?, next_at = ?, chat_id = ?,
          state = 'active', updated_at = ?
        WHERE id = ? AND agent_id = ?`,
      ).run(
        ...definitionValues(definition),
        request.chatId,
        now,
        found.id,
        agentId,
      );
      for (const run of db
        .prepare(
          "SELECT id FROM schedule_runs WHERE schedule_id = ? AND state = 'pending'",
        )
        .all(found.id))
        endPending(String(run.id), found.id, "cancelled", "edited", now);
      return item(agentId, found.id)!;
    });
  }

  function pause(request: Request<"schedule.pause" | "schedule.resume">) {
    return transaction(db, () => {
      const found = plain(
        own(request.agentId, request.scheduleId, request.projectId),
        "paused",
      );
      const pausing = request.type === "schedule.pause";
      if (pausing && found.state !== "active" && !found.waiting)
        rule("This schedule has finished.");
      return (
        Number(
          db
            .prepare(
              `UPDATE schedule_items SET paused_at = ?, updated_at = ?
              WHERE id = ? AND agent_id = ? AND paused_at IS ${pausing ? "" : "NOT "}NULL`,
            )
            .run(
              pausing ? request.now : null,
              request.now,
              found.id,
              request.agentId,
            ).changes,
        ) > 0
      );
    });
  }

  function cancel(request: Request<"schedule.cancel">) {
    const { agentId, now } = request;
    return transaction(db, () => {
      const found = item(agentId, request.scheduleId);
      if (
        !found ||
        (request.projectId && found.projectId !== request.projectId)
      )
        return false;
      if (found.chain) {
        const chain = found.chain.id;
        const changed = db
          .prepare(
            `UPDATE schedule_chains SET state = 'cancelled', ended_at = ?
            WHERE id = ? AND state = 'active'`,
          )
          .run(now, chain).changes;
        if (!Number(changed)) return false;
        for (const run of db
          .prepare(
            `SELECT r.id, r.schedule_id FROM schedule_runs AS r
            JOIN schedule_items AS s ON s.id = r.schedule_id
            WHERE s.chain_id = ? AND ${unstartedRun}`,
          )
          .all(chain))
          endPending(
            String(run.id),
            String(run.schedule_id),
            "cancelled",
            "cancelled",
            now,
          );
        db.prepare(
          `UPDATE schedule_items SET state = 'cancelled', cancelled_at = ?,
            paused_at = NULL, next_at = NULL, updated_at = ?
          WHERE chain_id = ? AND state != 'cancelled'`,
        ).run(now, now, chain);
        return true;
      }
      let pending = 0;
      for (const run of db
        .prepare(
          `SELECT id FROM schedule_runs WHERE schedule_id = ? AND ${unstarted}`,
        )
        .all(found.id))
        if (endPending(String(run.id), found.id, "cancelled", "cancelled", now))
          pending++;
      if (found.state !== "active" && !pending) return false;
      db.prepare(
        `UPDATE schedule_items SET state = 'cancelled', cancelled_at = ?,
          paused_at = NULL, next_at = NULL, updated_at = ?
        WHERE id = ? AND agent_id = ?`,
      ).run(now, now, found.id, agentId);
      return true;
    });
  }

  function runNow(request: Request<"schedule.runNow">) {
    const { agentId, now } = request;
    return transaction(db, () => {
      const found = plain(
        own(agentId, request.scheduleId, request.projectId),
        "run early",
      );
      if (found.state !== "active") rule("This schedule has finished.");
      if (found.paused)
        rule(
          found.paused.reason === "project"
            ? "Restore the project first to run it."
            : "Resume it first to run it.",
        );
      if (found.running) rule("It is running now.");
      if (found.until !== null && found.until <= now)
        rule("Its repeat has ended.");
      // A manual start counts as an ordinary wake-up start.
      if (
        found.action === "wake" &&
        startsInHour(agentId, "ordinary", now).count >=
          scheduleLimits.wakeStartsPerHour
      )
        rule("This hour's wake-up starts are used. Try again later.");
      db.prepare(
        `INSERT OR IGNORE INTO schedule_runs (id, schedule_id, agent_id, kind,
          planned_at, expires_at, state, created_at)
        VALUES (?, ?, ?, 'now', ?, ?, 'pending', ?)`,
      ).run(`${found.id}:now:${now}`, found.id, agentId, now, found.until, now);
      return true;
    });
  }

  function history(request: Request<"schedule.history">) {
    const { query } = request;
    const where = ["r.agent_id = ?"];
    const values: SQLInputValue[] = [request.agentId];
    const states = query.outcomes.map((o) => (o === "running" ? "started" : o));
    where.push(`r.state IN (SELECT value FROM json_each(?))`);
    values.push(JSON.stringify(states));
    if (query.action) {
      where.push("s.action = ?");
      values.push(query.action);
    }
    if (query.projectId) {
      where.push("s.project_id = ?");
      values.push(query.projectId);
    }
    if (query.since !== undefined) {
      where.push("r.planned_at >= ?");
      values.push(query.since);
    }
    const search = query.search.trim().toLowerCase();
    if (search) {
      const reasons = Object.entries(runNotes)
        .filter(([, note]) => note.toLowerCase().includes(search))
        .map(([reason]) => reason);
      where.push(
        `(lower(coalesce(r.payload, s.payload)) LIKE ? ESCAPE '\\' OR r.reason IN (SELECT value FROM json_each(?)))`,
      );
      values.push(like(search), JSON.stringify(reasons));
    }
    const filter = where.join(" AND ");
    const total = Number(
      db
        .prepare(
          `SELECT count(*) AS n FROM schedule_runs AS r
          JOIN schedule_items AS s ON s.id = r.schedule_id WHERE ${filter}`,
        )
        .get(...values)!.n,
    );
    const runs = db
      .prepare(
        `${runSelect} WHERE ${filter}
        ORDER BY r.planned_at DESC, r.rowid DESC LIMIT ? OFFSET ?`,
      )
      .all(...values, historyPageSize, query.page * historyPageSize);
    return { runs: runs.map(readRun), total };
  }

  function limits(request: Request<"schedule.limits">) {
    const { agentId, now } = request;
    const active = Number(
      db.prepare(`SELECT ${activeWakesSql} AS n`).get(agentId)!.n,
    );
    const ordinary = startsInHour(agentId, "ordinary", now);
    const budget = startsInHour(agentId, "budget", now);
    const frees = (
      used: { count: number; oldest: number | null },
      limit: number,
    ) =>
      used.count >= limit && used.oldest !== null ? used.oldest + hour : null;
    return {
      activeWakes: active,
      wakeStarts: ordinary.count,
      budgetStarts: budget.count,
      wakeFreesAt: frees(ordinary, scheduleLimits.wakeStartsPerHour),
      budgetFreesAt: frees(budget, scheduleLimits.budgetStartsPerHour),
    };
  }

  function marks(request: Request<"schedule.marks">): ScheduleMark[] {
    const ids = JSON.stringify(request.turnIds);
    const rows = db
      .prepare(
        `SELECT r.*, coalesce(r.payload, s.payload) AS payload, s.timing, s.action, s.chain_hop, ch.max_hops AS chain_max,
          t.turn_id AS after_turn, c.read_at
        FROM schedule_runs AS r
        JOIN schedule_items AS s ON s.id = r.schedule_id
        JOIN runtime_chats AS c ON c.id = r.chat_id AND c.agent_id = r.agent_id
        LEFT JOIN schedule_chains AS ch ON ch.id = s.chain_id
        LEFT JOIN runtime_chat_turns AS t ON t.rowid = r.after_row AND t.chat_id = r.chat_id
        WHERE r.agent_id = ? AND r.chat_id = ? AND r.state != 'pending' AND (
          r.turn_id IN (SELECT value FROM json_each(?))
          OR t.turn_id IN (SELECT value FROM json_each(?))
          OR (? AND t.turn_id IS NULL))
        ORDER BY coalesce(r.ended_at, r.started_at, r.planned_at), r.rowid`,
      )
      .all(request.agentId, request.chatId, ids, ids, request.head ? 1 : 0);
    const found: ScheduleMark[] = [];
    for (const row of rows) {
      const damaged = readTiming(row.timing) === null;
      const title = damaged
        ? "Schedule details can't be read"
        : scheduleTitle(String(row.payload));
      const after = (row.after_turn as string | null) ?? null;
      const base = {
        id: String(row.id),
        scheduleId: String(row.schedule_id),
        title,
      };
      if (row.action === "notify" && row.state === "delivered")
        found.push({
          ...base,
          kind: "reminder",
          text: damaged ? null : String(row.payload),
          at: Number(row.ended_at),
          plannedAt: Number(row.planned_at),
          late: row.late === 1,
          after,
          seen:
            row.read_at !== null && Number(row.read_at) >= Number(row.ended_at),
        });
      if (row.action === "wake" && row.turn_id !== null)
        found.push({
          ...base,
          kind: "wake",
          at: Number(row.started_at ?? row.planned_at),
          plannedAt: Number(row.planned_at),
          late: row.late === 1,
          turnId: String(row.turn_id),
          chain:
            row.chain_hop === null
              ? null
              : { hop: Number(row.chain_hop), maxHops: Number(row.chain_max) },
          newChat: row.new_chat === 1,
          fallback: (row.fallback as "chat-missing" | null) ?? null,
        });
      const notice =
        row.state === "skipped"
          ? "skipped"
          : row.state === "stopped"
            ? "chain-stopped"
            : row.state === "failed" && row.action === "wake"
              ? "failed"
              : null;
      if (notice)
        found.push({
          ...base,
          kind: "notice",
          at: Number(row.ended_at ?? row.planned_at),
          after: (row.turn_id as string | null) ?? after,
          notice,
          reason: (row.reason as RunReason | null) ?? null,
          action: row.action as "notify" | "wake",
        });
    }
    for (const row of db
      .prepare(
        `SELECT s.* FROM schedule_items AS s
        WHERE s.agent_id = ? AND s.origin_turn_id IN (SELECT value FROM json_each(?))
        ORDER BY s.created_at`,
      )
      .all(request.agentId, ids)) {
      const value = readTiming(row.timing);
      found.push({
        kind: "set",
        id: `set:${String(row.id)}`,
        scheduleId: String(row.id),
        title: value ? scheduleTitle(String(row.payload)) : "Schedule",
        turnId: String(row.origin_turn_id),
        action: row.action as "notify" | "wake",
        chain: row.chain_id !== null,
        timing: value,
        until: num(row.repeat_until),
        nextAt: num(row.next_at),
        state: row.state as "active" | "completed" | "cancelled",
      });
    }
    return found.map((mark) => scheduleMark.parse(mark));
  }

  function notes(request: Request<"schedule.notes">) {
    return db
      .prepare(
        `SELECT r.ended_at, coalesce(r.payload, s.payload) AS payload FROM schedule_runs AS r
        JOIN schedule_items AS s ON s.id = r.schedule_id
        WHERE r.agent_id = ? AND r.chat_id = ? AND r.state = 'delivered'
          AND s.action = 'notify'
          AND coalesce(r.after_row, 0) = coalesce((SELECT max(t.rowid)
            FROM runtime_chat_turns AS t WHERE t.chat_id = r.chat_id), 0)
        ORDER BY r.ended_at DESC LIMIT 5`,
      )
      .all(request.agentId, request.chatId)
      .reverse()
      .map(
        (row) =>
          `Reminder shown ${new Date(Number(row.ended_at)).toISOString()}: ${scheduleTitle(String(row.payload))}`,
      );
  }

  function due(request: Request<"schedule.due">) {
    const rows = db
      .prepare(
        `SELECT s.id, s.next_at, s.timing, s.repeat_until, s.created_at
        FROM schedule_items AS s
        JOIN projects AS p ON p.id = s.project_id AND p.agent_id = s.agent_id
        LEFT JOIN schedule_chains AS ch ON ch.id = s.chain_id
        WHERE s.state = 'active' AND s.next_at IS NOT NULL AND s.next_at <= ?
          AND ${eligible}
        ORDER BY s.next_at, s.id LIMIT ?`,
      )
      .all(request.now, request.limit);
    return rows.flatMap((row) => {
      const value = readTiming(row.timing);
      // A damaged schedule never runs: it stops being due, untouched otherwise.
      if (!value) {
        db.prepare("UPDATE schedule_items SET next_at = NULL WHERE id = ?").run(
          String(row.id),
        );
        return [];
      }
      return [
        {
          scheduleId: String(row.id),
          nextAt: Number(row.next_at),
          timing: value,
          until: num(row.repeat_until),
          createdAt: Number(row.created_at),
        },
      ];
    });
  }

  function advance(request: Request<"schedule.advance">) {
    const { now } = request;
    return transaction(db, () => {
      const events: ScheduleEvent[] = [];
      for (const plan of request.plans) {
        const row = db
          .prepare(
            `SELECT * FROM schedule_items WHERE id = ? AND state = 'active'
              AND next_at = ? AND paused_at IS NULL`,
          )
          .get(plan.scheduleId, plan.expected);
        if (!row) continue;
        db.prepare(
          `UPDATE schedule_items SET next_at = ?, updated_at = ?,
            state = CASE WHEN ? IS NULL THEN 'completed' ELSE state END
          WHERE id = ?`,
        ).run(plan.nextAt, now, plan.nextAt, plan.scheduleId);
        if (plan.plannedAt === null) continue;
        const expiry = num(row.expiry_minutes);
        const until = num(row.repeat_until);
        let expires = expiry === null ? null : plan.plannedAt + expiry * minute;
        if (until !== null) expires = Math.min(expires ?? until, until);
        const runId = `${plan.scheduleId}:${plan.plannedAt}`;
        const inserted = db
          .prepare(
            `INSERT OR IGNORE INTO schedule_runs (id, schedule_id, agent_id, kind,
              planned_at, expires_at, state, created_at)
            VALUES (?, ?, ?, 'planned', ?, ?, 'pending', ?)`,
          )
          .run(
            runId,
            plan.scheduleId,
            String(row.agent_id),
            plan.plannedAt,
            expires,
            now,
          );
        if (!Number(inserted.changes)) continue;
        if (expires !== null && expires <= now) {
          endPending(
            runId,
            plan.scheduleId,
            "skipped",
            until !== null && expires === until ? "ended" : "expired",
            now,
          );
          const skipped = event("schedule.run.skipped", runId, now);
          if (skipped) events.push(skipped);
          continue;
        }
        // A repeating wake-up keeps only its latest run waiting.
        if (row.action === "wake")
          for (const old of db
            .prepare(
              `SELECT id FROM schedule_runs WHERE schedule_id = ? AND state = 'pending'
                AND kind = 'planned' AND planned_at < ?`,
            )
            .all(plan.scheduleId, plan.plannedAt))
            endPending(
              String(old.id),
              plan.scheduleId,
              "skipped",
              "superseded",
              now,
            );
      }
      return { events };
    });
  }

  function expire(request: Request<"schedule.expire">) {
    const { now } = request;
    return transaction(db, () => {
      const events: ScheduleEvent[] = [];
      for (const run of db
        .prepare(
          `SELECT r.id, r.schedule_id, r.expires_at, s.repeat_until FROM schedule_runs AS r
          JOIN schedule_items AS s ON s.id = r.schedule_id
          WHERE r.state = 'pending' AND r.expires_at IS NOT NULL AND r.expires_at <= ?
          LIMIT 500`,
        )
        .all(now)) {
        const ended =
          run.repeat_until !== null &&
          Number(run.expires_at) === Number(run.repeat_until);
        if (
          endPending(
            String(run.id),
            String(run.schedule_id),
            "skipped",
            ended ? "ended" : "expired",
            now,
          )
        ) {
          const skipped = event("schedule.run.skipped", String(run.id), now);
          if (skipped) events.push(skipped);
        }
      }
      // A bounded repeat whose end passed while paused finishes.
      db.prepare(
        `UPDATE schedule_items SET state = 'completed', next_at = NULL,
          paused_at = NULL, updated_at = ?
        WHERE state = 'active' AND repeat_until IS NOT NULL AND repeat_until <= ?`,
      ).run(now, now);
      for (const chain of db
        .prepare(
          "SELECT id FROM schedule_chains WHERE state = 'active' AND deadline <= ?",
        )
        .all(now)) {
        const stopped = stopChain(String(chain.id), "deadline", now);
        if (stopped) events.push(stopped);
      }
      return { events };
    });
  }

  function pending(request: Request<"schedule.pending">) {
    return db
      .prepare(
        `SELECT r.id FROM schedule_runs AS r
        JOIN schedule_items AS s ON s.id = r.schedule_id
        JOIN projects AS p ON p.id = s.project_id AND p.agent_id = s.agent_id
        LEFT JOIN schedule_chains AS ch ON ch.id = s.chain_id
        WHERE r.state = 'pending' AND (r.retry_at IS NULL OR r.retry_at <= ?)
          AND r.planned_at <= ? AND ${eligible}
        ORDER BY r.planned_at, r.rowid LIMIT ?`,
      )
      .all(request.now, request.now, request.limit)
      .map((row) => String(row.id));
  }

  function begin(request: Request<"schedule.begin">) {
    const { now } = request;
    return transaction(db, () => {
      const row = db
        .prepare(
          `SELECT r.*, s.payload, s.timing, s.action, s.rate AS schedule_rate,
            s.project_id, s.chat_id AS schedule_chat, s.repeat_until, s.chain_id,
            s.chain_hop, ch.max_hops, ch.deadline, s.paused_at, p.archived_at,
            ch.state AS chain_state, s.state AS schedule_state
          FROM schedule_runs AS r
          JOIN schedule_items AS s ON s.id = r.schedule_id
          JOIN projects AS p ON p.id = s.project_id
          LEFT JOIN schedule_chains AS ch ON ch.id = s.chain_id
          WHERE r.id = ? AND r.state = 'pending'`,
        )
        .get(request.runId);
      if (
        !row ||
        row.schedule_state === "cancelled" ||
        row.paused_at !== null ||
        row.archived_at !== null ||
        (row.chain_id !== null && row.chain_state !== "active")
      )
        return null;
      const runId = String(row.id);
      const scheduleId = String(row.schedule_id);
      const agentId = String(row.agent_id);
      const value = readTiming(row.timing);
      const skip = (reason: RunReason) => {
        endPending(runId, scheduleId, "skipped", reason, now);
        const skipped = event("schedule.run.skipped", runId, now);
        return { skipped: { events: skipped ? [skipped] : [] } };
      };
      if (!value) {
        db.prepare(
          `UPDATE schedule_runs SET state = 'failed', reason = 'unavailable', ended_at = ?
          WHERE id = ?`,
        ).run(now, runId);
        return null;
      }
      if (row.expires_at !== null && Number(row.expires_at) <= now)
        return skip(
          row.repeat_until !== null &&
            Number(row.expires_at) === Number(row.repeat_until)
            ? "ended"
            : "expired",
        );
      if (row.retry_at !== null && Number(row.retry_at) > now)
        return { blocked: Number(row.retry_at) };
      const wake = row.action === "wake";
      const rate = row.kind === "now" ? "ordinary" : String(row.schedule_rate);
      if (
        wake &&
        row.kind === "planned" &&
        row.repeat_until === null &&
        value.type !== "once"
      ) {
        // Wake-ups that repeat with no end start at most hourly.
        const last = db
          .prepare(
            `SELECT max(planned_at) AS at FROM schedule_runs
            WHERE schedule_id = ? AND kind = 'planned' AND started_at IS NOT NULL
              AND id != ?`,
          )
          .get(scheduleId, runId)!.at;
        if (
          last !== null &&
          Number(row.planned_at) - Number(last) < scheduleLimits.openWakeGapMs
        )
          return skip("too-close");
      }
      if (wake) {
        const used = startsInHour(agentId, rate, now);
        if (used.count >= rateLimit(rate)) {
          const retryAt = (used.oldest ?? now) + hour;
          db.prepare(
            "UPDATE schedule_runs SET retry_at = ?, limited = 1 WHERE id = ?",
          ).run(retryAt, runId);
          return { blocked: retryAt };
        }
      }
      const late = now - Number(row.planned_at) >= scheduleLimits.lateMs;
      // What it said when it ran: later edits don't rewrite past cards.
      db.prepare(
        `UPDATE schedule_runs SET state = 'started', started_at = ?, late = ?,
          rate = ?, retry_at = NULL, limited = 0, payload = ? WHERE id = ?`,
      ).run(now, late ? 1 : 0, wake ? rate : null, String(row.payload), runId);
      const run: DueRun = {
        runId,
        agentId,
        scheduleId,
        action: wake ? "wake" : "notify",
        kind: row.kind === "now" ? "now" : "planned",
        plannedAt: Number(row.planned_at),
        late,
        payload: String(row.payload),
        title: scheduleTitle(String(row.payload)),
        projectId: String(row.project_id),
        chatId: (row.schedule_chat as string | null) ?? null,
        chain:
          row.chain_id === null
            ? null
            : {
                id: String(row.chain_id),
                hop: Number(row.chain_hop),
                maxHops: Number(row.max_hops),
                deadline: Number(row.deadline),
              },
      };
      return { run };
    });
  }

  function release(request: Request<"schedule.release">) {
    return (
      Number(
        db
          .prepare(
            `UPDATE schedule_runs SET state = 'pending', started_at = NULL, late = 0,
              rate = NULL, retry_at = ? WHERE id = ? AND state = 'started'
              AND turn_id IS NULL`,
          )
          .run(request.retryAt, request.runId).changes,
      ) > 0
    );
  }

  function deliver(request: Request<"schedule.deliver">) {
    const { agentId, runId, chatId, now } = request;
    const refused = { ok: false, events: [] as ScheduleEvent[] };
    return transaction(db, () => {
      const run = db
        .prepare(
          `SELECT r.schedule_id, r.expires_at, s.action, s.state AS schedule_state,
            s.paused_at, s.repeat_until, p.archived_at, s.chain_id,
            ch.state AS chain_state, ch.deadline AS chain_deadline
          FROM schedule_runs AS r
          JOIN schedule_items AS s ON s.id = r.schedule_id
          JOIN projects AS p ON p.id = s.project_id
          LEFT JOIN schedule_chains AS ch ON ch.id = s.chain_id
          WHERE r.id = ? AND r.agent_id = ? AND r.state = 'started'
            AND r.turn_id IS NULL`,
        )
        .get(runId, agentId);
      if (!run) return refused;
      // The last barrier before the card or the turn: a run whose schedule
      // was cancelled, paused or archived, or whose expiry passed while the
      // agent was being opened, does not happen.
      const scheduleId = String(run.schedule_id);
      // A chain whose deadline passed while the agent was being opened stops
      // here, with its notice (this run is cancelled with it).
      if (
        run.chain_id !== null &&
        run.chain_state === "active" &&
        Number(run.chain_deadline) <= now
      ) {
        const stopped = stopChain(String(run.chain_id), "deadline", now);
        return { ok: false, events: stopped ? [stopped] : [] };
      }
      const stopped =
        run.schedule_state === "cancelled" ||
        (run.chain_id !== null && run.chain_state !== "active");
      const expired = run.expires_at !== null && Number(run.expires_at) <= now;
      if (stopped || expired) {
        const target = noticeTarget(scheduleId);
        db.prepare(
          `UPDATE schedule_runs SET state = ?, reason = ?, ended_at = ?,
            chat_id = coalesce(chat_id, ?), after_row = coalesce(after_row, ?),
            started_at = NULL, rate = NULL
          WHERE id = ?`,
        ).run(
          stopped ? "cancelled" : "skipped",
          stopped
            ? "cancelled"
            : run.repeat_until !== null &&
                Number(run.expires_at) === Number(run.repeat_until)
              ? "ended"
              : "expired",
          now,
          target.chatId,
          target.afterRow,
          runId,
        );
        return refused;
      }
      if (run.paused_at !== null || run.archived_at !== null) return refused;
      const chat = db
        .prepare("SELECT 1 FROM runtime_chats WHERE id = ? AND agent_id = ?")
        .get(chatId, agentId);
      if (!chat) return refused;
      const afterRow = num(
        db
          .prepare(
            "SELECT max(rowid) AS row FROM runtime_chat_turns WHERE chat_id = ?",
          )
          .get(chatId)!.row,
      );
      const reminder = run.action === "notify";
      db.prepare(
        `UPDATE schedule_runs SET chat_id = ?, turn_id = ?, after_row = ?,
          new_chat = ?, fallback = ?, state = ?, ended_at = ?
        WHERE id = ?`,
      ).run(
        chatId,
        request.turnId,
        afterRow,
        request.newChat ? 1 : 0,
        request.fallback,
        reminder ? "delivered" : "started",
        reminder ? now : null,
        runId,
      );
      // The schedule follows a chat that had to be replaced.
      if (request.fallback)
        db.prepare(
          "UPDATE schedule_items SET chat_id = ?, updated_at = ? WHERE id = ? AND chat_id IS NOT NULL",
        ).run(chatId, now, String(run.schedule_id));
      return { ok: true, events: [] };
    });
  }

  /** Ends a wake-up run and settles its chain. */
  function settle(
    runId: string,
    outcome: "finished" | "quiet" | "failed",
    reason: RunReason | null,
    now: number,
  ) {
    const run = db
      .prepare(
        `SELECT r.schedule_id, s.chain_id, s.chain_hop FROM schedule_runs AS r
        JOIN schedule_items AS s ON s.id = r.schedule_id
        WHERE r.id = ? AND r.state = 'started'`,
      )
      .get(runId);
    if (!run) return [];
    db.prepare(
      "UPDATE schedule_runs SET state = ?, reason = ?, ended_at = ? WHERE id = ?",
    ).run(outcome, reason, now, runId);
    if (run.chain_id !== null) {
      const successor = db
        .prepare(
          "SELECT 1 FROM schedule_items WHERE chain_id = ? AND chain_hop > ?",
        )
        .get(String(run.chain_id), Number(run.chain_hop));
      // A check that failed, or finished without a next one, ends the chain.
      if (outcome === "failed" || !successor)
        db.prepare(
          `UPDATE schedule_chains SET state = ?, ended_at = ?
          WHERE id = ? AND state = 'active'`,
        ).run(
          outcome === "failed" ? "failed" : "completed",
          now,
          String(run.chain_id),
        );
    }
    const failed =
      outcome === "failed" && event("schedule.run.failed", runId, now);
    return failed ? [failed] : [];
  }

  function finish(request: Request<"schedule.finish">) {
    return transaction(db, () => {
      const owned = db
        .prepare("SELECT 1 FROM schedule_runs WHERE id = ? AND agent_id = ?")
        .get(request.runId, request.agentId);
      return {
        events: owned
          ? settle(request.runId, request.outcome, request.reason, request.now)
          : [],
      };
    });
  }

  function recover(request: Request<"schedule.recover">) {
    return transaction(db, () => {
      const live = new Set(request.live);
      const events: ScheduleEvent[] = [];
      for (const run of db
        .prepare("SELECT id FROM schedule_runs WHERE state = 'started'")
        .all()) {
        const id = String(run.id);
        if (!live.has(id))
          events.push(...settle(id, "failed", "interrupted", request.now));
      }
      return { events };
    });
  }

  function nextWake() {
    const row = db
      .prepare(
        `SELECT min(at) AS at FROM (
          SELECT min(s.next_at) AS at FROM schedule_items AS s
          JOIN projects AS p ON p.id = s.project_id AND p.agent_id = s.agent_id
          LEFT JOIN schedule_chains AS ch ON ch.id = s.chain_id
          WHERE s.state = 'active' AND s.next_at IS NOT NULL AND ${eligible}
          UNION ALL
          SELECT min(max(coalesce(r.retry_at, r.planned_at), r.planned_at)) FROM schedule_runs AS r
          JOIN schedule_items AS s ON s.id = r.schedule_id
          JOIN projects AS p ON p.id = s.project_id AND p.agent_id = s.agent_id
          LEFT JOIN schedule_chains AS ch ON ch.id = s.chain_id
          WHERE r.state = 'pending' AND ${eligible}
          UNION ALL
          SELECT min(expires_at) FROM schedule_runs
          WHERE state = 'pending' AND expires_at IS NOT NULL
          UNION ALL
          SELECT min(repeat_until) FROM schedule_items
          WHERE state = 'active' AND repeat_until IS NOT NULL
          UNION ALL
          SELECT min(deadline) FROM schedule_chains WHERE state = 'active')`,
      )
      .get()!;
    return num(row.at);
  }

  function running(request: Request<"schedule.running">) {
    const found = item(request.agentId, request.scheduleId);
    if (!found || (request.projectId && found.projectId !== request.projectId))
      return null;
    const row = db
      .prepare(
        `SELECT r.id, r.chat_id, r.turn_id FROM schedule_runs AS r
        JOIN schedule_items AS s ON s.id = r.schedule_id
        WHERE r.agent_id = ? AND r.state = 'started' AND s.action = 'wake'
          AND (s.id = ? OR (s.chain_id IS NOT NULL AND s.chain_id = ?))
        ORDER BY r.started_at DESC LIMIT 1`,
      )
      .get(request.agentId, found.id, found.chain?.id ?? "");
    return row
      ? {
          runId: String(row.id),
          chatId: (row.chat_id as string | null) ?? null,
          turnId: (row.turn_id as string | null) ?? null,
        }
      : null;
  }

  function handle(request: ScheduleStorageRequest): unknown {
    switch (request.type) {
      case "schedule.create":
        return create(request);
      case "schedule.continue":
        return continueChain(request);
      case "schedule.list":
        return list(request);
      case "schedule.get":
        return get(request);
      case "schedule.edit":
        return edit(request);
      case "schedule.pause":
      case "schedule.resume":
        return pause(request);
      case "schedule.cancel":
        return cancel(request);
      case "schedule.runNow":
        return runNow(request);
      case "schedule.history":
        return history(request);
      case "schedule.limits":
        return limits(request);
      case "schedule.marks":
        return marks(request);
      case "schedule.notes":
        return notes(request);
      case "schedule.due":
        return due(request);
      case "schedule.advance":
        return advance(request);
      case "schedule.expire":
        return expire(request);
      case "schedule.pending":
        return pending(request);
      case "schedule.begin":
        return begin(request);
      case "schedule.release":
        return release(request);
      case "schedule.deliver":
        return deliver(request);
      case "schedule.finish":
        return finish(request);
      case "schedule.unblock":
        return Number(
          db
            .prepare(
              `UPDATE schedule_runs SET retry_at = NULL
              WHERE agent_id = ? AND state = 'pending' AND limited = 0
                AND retry_at IS NOT NULL`,
            )
            .run(request.agentId).changes,
        );
      case "schedule.nextWake":
        return nextWake();
      case "schedule.recover":
        return recover(request);
      case "schedule.isWake":
        return !!db
          .prepare(
            "SELECT 1 FROM schedule_runs WHERE agent_id = ? AND turn_id = ?",
          )
          .get(request.agentId, request.turnId);
      case "schedule.running":
        return running(request);
    }
  }

  return (request: ScheduleStorageRequest) => {
    try {
      return handle(request);
    } catch (error) {
      if (error instanceof TaskRuleError) return { error: error.message };
      throw error;
    }
  };
}
