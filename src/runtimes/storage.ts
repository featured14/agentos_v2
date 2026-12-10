import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { accountRecord, runtimeId, selection } from "../shared/runtimes";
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
export const runtimeWrite = z.literal(true);

export function runtimeRepository(db: DatabaseSync) {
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
      case "runtime.chat.save":
        db.prepare(
          `INSERT INTO runtime_chat_sessions VALUES (?, ?, ?)
          ON CONFLICT(agent_id) DO UPDATE SET binding = excluded.binding, session_id = excluded.session_id`,
        ).run(req.agentId, req.binding, req.sessionId);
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
