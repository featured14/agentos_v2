import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { accountRecord, runtimeId, selection } from "../shared/runtimes";
import { chatHistory, savedChatTurn } from "../shared/chat";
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
    type: z.literal("runtime.chat.history"),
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
      case "runtime.chat.history":
        return chatHistory.parse(
          db
            .prepare(
              "SELECT data FROM runtime_chat_turns WHERE agent_id = ? ORDER BY rowid",
            )
            .all(req.agentId)
            .map(({ data }) => JSON.parse(String(data))),
        );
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
