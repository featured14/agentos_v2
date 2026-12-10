import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { accountRecord, runtimeId, selection } from "../shared/runtimes";
import {
  chatPage,
  historyCursor,
  historyHits,
  historyQuery,
  savedChatTurn,
  type HistoryHit,
} from "../shared/chat";
import { privateSpans, queryTerms, safeText } from "../memory/protocol";
import { transaction } from "../storage/migrations";

export const runtimeRequest = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("runtime.list") }),
  z.strictObject({
    type: z.literal("runtime.chat.get"),
    agentId: z.uuid(),
    binding: z.string().max(8192),
  }),
  z.strictObject({
    type: z.literal("runtime.chat.save"),
    agentId: z.uuid(),
    binding: z.string().max(8192),
    sessionId: z.uuid(),
    turn: savedChatTurn,
    retryId: z.uuid().optional(),
  }),
  z.strictObject({
    type: z.literal("runtime.chat.record"),
    agentId: z.uuid(),
    turn: savedChatTurn,
    retryId: z.uuid().optional(),
  }),
  z.strictObject({
    type: z.literal("runtime.chat.page"),
    agentId: z.uuid(),
    before: historyCursor.optional(),
    limit: z.number().int().min(1).max(200),
    /** Only turns with memory on, as the agent's own history tools see it. */
    remembered: z.literal(true).optional(),
  }),
  z.strictObject({
    type: z.literal("runtime.chat.turn"),
    agentId: z.uuid(),
    turnId: z.uuid(),
    remembered: z.literal(true).optional(),
  }),
  historyQuery.extend({
    type: z.literal("runtime.chat.search"),
    agentId: z.uuid(),
  }),
  z.strictObject({
    type: z.literal("runtime.chat.times"),
    agentId: z.uuid(),
    turnIds: z.array(z.uuid()).max(2000).optional(),
  }),
  z.strictObject({ type: z.literal("runtime.save"), account: accountRecord }),
  z.strictObject({ type: z.literal("runtime.delete"), id: z.uuid() }),
  z.strictObject({
    type: z.literal("runtime.default"),
    runtime: runtimeId,
    selection,
  }),
]);
export type RuntimeRequest = z.infer<typeof runtimeRequest>;
export const runtimeList = z.strictObject({
  accounts: z.array(accountRecord),
  defaults: z.partialRecord(runtimeId, selection),
});
export const chatSession = z.uuid().nullable();
/** When each turn was sent: [turn ID, sentAt] pairs. */
export const chatTimes = z.array(
  z.tuple([z.uuid(), z.number().int().nonnegative()]),
);
export const runtimeWrite = z.literal(true);
export const chatTurn = savedChatTurn.nullable();

const remembered = "json_extract(data, '$.noMemory') IS NULL";
const day = 86_400_000;

/**
 * The newest remembered messages that contain every query term, newest
 * first, with private spans and secrets redacted before matching (as the
 * agent sees them). Runs in the storage worker: only hits leave it.
 */
function searchTurns(
  db: DatabaseSync,
  {
    agentId,
    query,
    since,
    until,
    limit,
  }: z.infer<typeof historyQuery> & {
    agentId: string;
  },
) {
  const terms = queryTerms(safeText(query));
  if (!terms.length) return [];
  // SQL narrows the scan to turns that could match; the exact check below
  // runs on the redacted text. It must never drop a real hit, so only ASCII
  // terms are pushed down, never one found inside the markers redaction
  // inserts ("[private]", "[redacted]"; matching is by substring), and the
  // text is folded at least as far as JavaScript folds it to ASCII: SQLite's
  // lower() folds ASCII only, and the only other characters JavaScript
  // lowercases to ASCII are the Kelvin sign (to "k") and the dotted capital
  // I (to "i" and a combining dot).
  const pushed = terms.filter(
    (term) =>
      /^[a-z0-9]+$/.test(term) &&
      !"private".includes(term) &&
      !"redacted".includes(term),
  );
  const folded = `lower(replace(replace(json_extract(data, '$.prompt') || char(10) || json_extract(data, '$.text'), '\u212a', 'k'), '\u0130', 'i'))`;
  // Either message of a turn may fall in the date range; the turn's two
  // times are not assumed to be in order.
  const times = (pick: "max" | "min") =>
    `${pick}(json_extract(data, '$.sentAt'), json_extract(data, '$.repliedAt'))`;
  const filters = [
    "agent_id = ?",
    remembered,
    ...(since ? [`${times("max")} >= ?`] : []),
    ...(until ? [`${times("min")} < ?`] : []),
    ...pushed.map(() => `instr(${folded}, ?) > 0`),
  ];
  const rows = db
    .prepare(
      `SELECT data FROM runtime_chat_turns WHERE ${filters.join(" AND ")} ORDER BY rowid DESC`,
    )
    .iterate(
      agentId,
      ...(since ? [Date.parse(since)] : []),
      ...(until ? [Date.parse(until) + day] : []),
      ...pushed,
    );
  const hits: HistoryHit[] = [];
  for (const row of rows) {
    const turn = savedChatTurn.parse(JSON.parse(String(row.data)));
    const secrets = privateSpans(turn.prompt).map((span) => span.value);
    for (const role of ["user", "assistant"] as const) {
      const date = new Date(
        role === "user" ? turn.sentAt : turn.repliedAt,
      ).toISOString();
      if ((since && date < since) || (until && date.slice(0, 10) > until))
        continue;
      const content = safeText(
        role === "user" ? turn.prompt : turn.text,
        secrets,
      );
      const normalized = content.toLowerCase(),
        index = normalized.indexOf(terms[0]!);
      if (index < 0 || !terms.every((term) => normalized.includes(term)))
        continue;
      hits.push({
        source: "message:" + turn.turnId + ":" + role,
        kind: "message",
        date,
        snippet: content.slice(Math.max(0, index - 80), index + 240),
      });
      if (hits.length >= limit) return hits;
    }
  }
  return hits;
}

export function runtimeRepository(db: DatabaseSync) {
  function recordTurn({
    agentId,
    turn,
    retryId,
  }: Extract<
    RuntimeRequest,
    { type: "runtime.chat.record" | "runtime.chat.save" }
  >) {
    if (retryId) {
      const previous = db
        .prepare(
          "SELECT data FROM runtime_chat_turns WHERE agent_id = ? AND turn_id = ?",
        )
        .get(agentId, retryId);
      if (previous) {
        const failed = savedChatTurn.parse(JSON.parse(String(previous.data)));
        if (
          failed.state !== "failed" ||
          failed.prompt !== turn.prompt ||
          failed.noMemory !== turn.noMemory
        )
          throw new Error("Chat turn cannot be retried");
        db.prepare(
          "UPDATE runtime_chat_turns SET turn_id = ?, data = ? WHERE agent_id = ? AND turn_id = ?",
        ).run(
          turn.turnId,
          JSON.stringify({ ...turn, sentAt: failed.sentAt }),
          agentId,
          retryId,
        );
        return;
      }
    }
    db.prepare("INSERT INTO runtime_chat_turns VALUES (?, ?, ?)").run(
      turn.turnId,
      agentId,
      JSON.stringify(turn),
    );
  }
  return (req: RuntimeRequest) => {
    switch (req.type) {
      case "runtime.list":
        return runtimeList.parse({
          accounts: db
            .prepare(
              "SELECT data, is_default FROM runtime_accounts ORDER BY rowid",
            )
            .all()
            .map((row) => ({
              ...accountRecord.parse(JSON.parse(String(row.data))),
              isDefault: row.is_default === 1,
            })),
          defaults: Object.fromEntries(
            db
              .prepare("SELECT runtime, model, effort FROM runtime_defaults")
              .all()
              .map(({ runtime, model, effort }) => [
                runtime,
                { model, effort },
              ]),
          ),
        });
      case "runtime.chat.get":
        return chatSession.parse(
          db
            .prepare(
              "SELECT session_id FROM runtime_chat_sessions WHERE agent_id = ? AND binding = ?",
            )
            .get(req.agentId, req.binding)?.session_id ?? null,
        );
      case "runtime.chat.page": {
        // Newest first, one extra row to know whether an older page exists.
        const rows = db
          .prepare(
            `SELECT rowid, data FROM runtime_chat_turns
            WHERE agent_id = ? AND rowid < ? ${req.remembered ? "AND " + remembered : ""}
            ORDER BY rowid DESC LIMIT ?`,
          )
          .all(
            req.agentId,
            req.before ?? Number.MAX_SAFE_INTEGER,
            req.limit + 1,
          );
        const page = rows.slice(0, req.limit).reverse();
        return chatPage.parse({
          turns: page.map(({ data }) => JSON.parse(String(data))),
          before: rows.length > req.limit ? Number(page[0]!.rowid) : null,
        });
      }
      case "runtime.chat.turn": {
        const row = db
          .prepare(
            `SELECT data FROM runtime_chat_turns WHERE agent_id = ? AND turn_id = ? ${req.remembered ? "AND " + remembered : ""}`,
          )
          .get(req.agentId, req.turnId);
        return chatTurn.parse(row ? JSON.parse(String(row.data)) : null);
      }
      case "runtime.chat.search":
        return historyHits.parse(searchTurns(db, req));
      case "runtime.chat.times":
        return chatTimes.parse(
          (req.turnIds
            ? db
                .prepare(
                  "SELECT turn_id, json_extract(data, '$.sentAt') AS sent_at FROM runtime_chat_turns WHERE agent_id = ? AND turn_id IN (SELECT value FROM json_each(?)) ORDER BY rowid",
                )
                .all(req.agentId, JSON.stringify(req.turnIds))
            : db
                .prepare(
                  "SELECT turn_id, json_extract(data, '$.sentAt') AS sent_at FROM runtime_chat_turns WHERE agent_id = ? ORDER BY rowid",
                )
                .all(req.agentId)
          ).map(({ turn_id, sent_at }) => [turn_id, sent_at]),
        );
      case "runtime.chat.record":
        recordTurn(req);
        return true;
      case "runtime.chat.save":
        transaction(db, () => {
          db.prepare(
            `INSERT INTO runtime_chat_sessions VALUES (?, ?, ?)
            ON CONFLICT(agent_id) DO UPDATE SET binding = excluded.binding, session_id = excluded.session_id`,
          ).run(req.agentId, req.binding, req.sessionId);
          recordTurn(req);
        });
        return true;
      case "runtime.save":
        transaction(db, () => {
          const { id, runtime, isDefault } = req.account;
          if (isDefault)
            db.prepare(
              "UPDATE runtime_accounts SET is_default = 0 WHERE runtime = ?",
            ).run(runtime);
          db.prepare(
            `INSERT INTO runtime_accounts VALUES (?, ?, ?, ?)
            ON CONFLICT(id) DO UPDATE SET data = excluded.data, is_default = excluded.is_default`,
          ).run(id, runtime, Number(isDefault), JSON.stringify(req.account));
        });
        return true;
      case "runtime.delete":
        db.prepare("DELETE FROM runtime_accounts WHERE id = ?").run(req.id);
        return true;
      case "runtime.default":
        db.prepare(
          `INSERT INTO runtime_defaults VALUES (?, ?, ?)
          ON CONFLICT(runtime) DO UPDATE SET model = excluded.model, effort = excluded.effort`,
        ).run(req.runtime, req.selection.model, req.selection.effort);
        return true;
    }
  };
}
