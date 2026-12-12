import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import {
  geminiUsageId,
  quota,
  turnUsage,
  usageHistory,
  usageInterval,
} from "../shared/usage";
import { transaction, type Schema } from "../storage/migrations";

const account = z.union([z.uuid(), z.literal(geminiUsageId)]);
export const usageObservation = z.strictObject({
  account,
  readings: z.array(quota).max(2),
});
export const usageRequest = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("usage.latest"), account }),
  usageObservation.extend({ type: z.literal("usage.observe") }),
  z.strictObject({
    type: z.literal("usage.history"),
    now: z.number().int().positive(),
  }),
]);
export type UsageRequest = z.infer<typeof usageRequest>;

export const usageSchema: Schema = {
  id: "usage",
  dependencies: [],
  tablePrefix: "usage_",
  migrations: [
    `
    CREATE TABLE usage_quota (
      account TEXT NOT NULL, window TEXT NOT NULL, bucket INTEGER NOT NULL,
      at INTEGER NOT NULL, used REAL NOT NULL, resets INTEGER, rejected INTEGER NOT NULL,
      PRIMARY KEY (account, window, bucket)
    ) STRICT;
    CREATE TABLE usage_turns (
      turn TEXT PRIMARY KEY NOT NULL, account TEXT NOT NULL, at INTEGER NOT NULL,
      input INTEGER NOT NULL, output INTEGER NOT NULL, cost REAL
    ) STRICT;
    CREATE INDEX usage_turns_at ON usage_turns (at);
  `,
  ],
};

export function usageRepository(db: DatabaseSync) {
  function observe({ account, readings }: z.infer<typeof usageObservation>) {
    const insert = db.prepare(`
      INSERT INTO usage_quota (account, window, bucket, at, used, resets, rejected)
      VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (account, window, bucket) DO UPDATE SET
        at = excluded.at, used = excluded.used, resets = excluded.resets, rejected = excluded.rejected
      WHERE excluded.at >= usage_quota.at
    `);
    for (const value of readings)
      insert.run(
        account,
        value.window,
        Math.floor(value.at / usageInterval),
        value.at,
        value.used,
        value.resets,
        Number(value.rejected),
      );
  }
  return {
    saveTurn(
      account: string,
      turn: string,
      at: number,
      totals: z.infer<typeof turnUsage>,
    ) {
      db.prepare(
        `
        INSERT INTO usage_turns (turn, account, at, input, output, cost) VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT (turn) DO NOTHING
      `,
      ).run(turn, account, at, totals.input, totals.output, totals.cost);
    },
    observe,
    request(request: UsageRequest) {
      if (request.type === "usage.observe") {
        transaction(db, () => observe(request));
        return true;
      }
      if (request.type === "usage.latest")
        return z.array(quota).parse(
          db
            .prepare(
              `
          SELECT window, at, used, resets, rejected FROM (
            SELECT *, ROW_NUMBER() OVER (PARTITION BY window ORDER BY at DESC) AS rank
            FROM usage_quota WHERE account = ?
          ) WHERE rank = 1
        `,
            )
            .all(request.account)
            .map((row) => ({ ...row, rejected: row.rejected === 1 })),
        );
      const cutoff = request.now - 14 * 24 * 60 * 60_000;
      db.prepare("DELETE FROM usage_quota WHERE at < ?").run(cutoff);
      const start = new Date(request.now);
      start.setHours(0, 0, 0, 0);
      start.setDate(start.getDate() - 6);
      return usageHistory.parse({
        totals: db
          .prepare(
            `
          WITH latest AS (
            SELECT account, window, at, resets,
              ROW_NUMBER() OVER (PARTITION BY account, window ORDER BY at DESC) AS rank
            FROM usage_quota
          )
          SELECT latest.account, latest.window, SUM(t.input) AS input, SUM(t.output) AS output,
            CASE WHEN COUNT(t.cost) = COUNT(*) THEN SUM(t.cost) END AS cost
          FROM latest JOIN usage_turns AS t ON t.account = latest.account
            AND t.at >= COALESCE(latest.resets, latest.at) -
              CASE latest.window WHEN 'fiveHour' THEN 18000000 ELSE 604800000 END
            AND (latest.resets IS NULL OR t.at < latest.resets)
          WHERE latest.rank = 1
          GROUP BY latest.account, latest.window
        `,
          )
          .all(),
        readings: db
          .prepare(
            `
          SELECT account, window, at, used, resets, rejected FROM usage_quota ORDER BY at
        `,
          )
          .all()
          .map((row) => ({ ...row, rejected: row.rejected === 1 })),
        days: db
          .prepare(
            `
          SELECT account, date(at / 1000, 'unixepoch', 'localtime') AS day,
            SUM(input) AS input, SUM(output) AS output,
            CASE WHEN COUNT(cost) = COUNT(*) THEN SUM(cost) END AS cost
          FROM usage_turns WHERE at >= ? GROUP BY account, day ORDER BY day
        `,
          )
          .all(start.getTime()),
      });
    },
  };
}
