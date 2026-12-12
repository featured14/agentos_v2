import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import {
  quota,
  turnUsage,
  usageHistory,
  usageInterval,
  windows,
  localDay,
} from "../shared/usage";
import { transaction, type Schema } from "../storage/migrations";

const account = z.uuid();
export const usageObservation = z.strictObject({
  account,
  readings: z.array(quota).max(2),
});
export const usageRequest = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("usage.latest"), account }),
  usageObservation.extend({ type: z.literal("usage.observe") }),
  z.strictObject({
    type: z.literal("usage.history"),
    now: z.number().int().positive().max(8_640_000_000_000_000),
    accounts: z.array(account).max(64).optional(),
  }),
  z.strictObject({
    type: z.literal("usage.prune"),
    now: z.number().int().positive().max(8_640_000_000_000_000),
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
    `
    CREATE INDEX usage_turns_account_at ON usage_turns(account, at);
    CREATE INDEX usage_quota_at ON usage_quota(at);
    CREATE TABLE usage_latest (
      account TEXT NOT NULL, window TEXT NOT NULL, at INTEGER NOT NULL,
      used REAL NOT NULL, resets INTEGER, rejected INTEGER NOT NULL,
      PRIMARY KEY (account, window)
    ) STRICT;
    INSERT INTO usage_latest
      SELECT account, window, at, used, resets, rejected FROM (
        SELECT *, ROW_NUMBER() OVER (PARTITION BY account, window ORDER BY at DESC) AS rank
        FROM usage_quota
      ) WHERE rank = 1;
    CREATE TRIGGER usage_quota_insert AFTER INSERT ON usage_quota BEGIN
      INSERT INTO usage_latest VALUES (NEW.account, NEW.window, NEW.at, NEW.used, NEW.resets, NEW.rejected)
      ON CONFLICT(account, window) DO UPDATE SET
        at = excluded.at, used = excluded.used, resets = excluded.resets, rejected = excluded.rejected
      WHERE excluded.at >= usage_latest.at;
    END;
    CREATE TRIGGER usage_quota_update AFTER UPDATE ON usage_quota BEGIN
      INSERT INTO usage_latest VALUES (NEW.account, NEW.window, NEW.at, NEW.used, NEW.resets, NEW.rejected)
      ON CONFLICT(account, window) DO UPDATE SET
        at = excluded.at, used = excluded.used, resets = excluded.resets, rejected = excluded.rejected
      WHERE excluded.at >= usage_latest.at;
    END;
    CREATE TABLE usage_hours (
      account TEXT NOT NULL, hour INTEGER NOT NULL,
      input INTEGER NOT NULL, output INTEGER NOT NULL, cost REAL NOT NULL,
      unknown INTEGER NOT NULL, PRIMARY KEY (account, hour)
    ) STRICT;
    CREATE INDEX usage_hours_hour ON usage_hours(hour);
    INSERT INTO usage_hours
      SELECT account, (at / 3600000) * 3600000, SUM(input), SUM(output),
        SUM(COALESCE(cost, 0)), SUM(cost IS NULL)
      FROM usage_turns GROUP BY account, (at / 3600000);
    CREATE TRIGGER usage_turn_insert AFTER INSERT ON usage_turns BEGIN
      INSERT INTO usage_hours VALUES (
        NEW.account, (NEW.at / 3600000) * 3600000,
        NEW.input, NEW.output, COALESCE(NEW.cost, 0), NEW.cost IS NULL
      ) ON CONFLICT(account, hour) DO UPDATE SET
        input = input + excluded.input, output = output + excluded.output,
        cost = cost + excluded.cost, unknown = unknown + excluded.unknown;
    END;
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
    for (const value of readings) {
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
  }
  // Whole UTC hours are incremental; only the two partial boundary hours
  // consult turns. Local midnight and provider resets need not align to UTC.
  const sum = db.prepare(`
    SELECT SUM(input) AS input, SUM(output) AS output,
      CASE WHEN SUM(unknown) = 0 THEN SUM(cost) END AS cost
    FROM (
      SELECT input, output, cost, unknown FROM usage_hours
        WHERE account = ? AND hour >= ? AND hour < ?
      UNION ALL
      SELECT input, output, COALESCE(cost, 0), cost IS NULL FROM usage_turns
        WHERE account = ? AND at >= ? AND at < ?
      UNION ALL
      SELECT input, output, COALESCE(cost, 0), cost IS NULL FROM usage_turns
        WHERE account = ? AND at >= ? AND at < ?
    )
  `);
  function totals(account: string, start: number, end: number) {
    const first = Math.ceil(start / 3600000) * 3600000;
    const last = Math.max(first, Math.floor(end / 3600000) * 3600000);
    const row = sum.get(
      account,
      first,
      last,
      account,
      start,
      Math.min(first, end),
      account,
      last,
      end,
    );
    return row?.input === null ? undefined : row;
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
              "SELECT window, at, used, resets, rejected FROM usage_latest WHERE account = ? ORDER BY window",
            )
            .all(request.account)
            .map((row) => ({ ...row, rejected: row.rejected === 1 })),
        );
      if (request.type === "usage.prune") {
        // Bounded batches outside reads; subsequent maintenance ticks finish
        // a large backlog without monopolising the storage writer.
        db.prepare(
          `DELETE FROM usage_quota WHERE rowid IN
          (SELECT rowid FROM usage_quota WHERE at < ? LIMIT 2000)`,
        ).run(request.now - 14 * 86400000);
        return true;
      }
      const accounts =
        request.accounts ??
        db
          .prepare(
            `
        SELECT account FROM usage_latest UNION SELECT account FROM usage_hours
        WHERE hour >= ? LIMIT 64
      `,
          )
          .all(request.now - 7 * 86400000)
          .map((row) => String(row.account));
      const readings = [];
      const totalRows = [];
      const days = [];
      const series = db.prepare(`
        SELECT window, at, used, resets, rejected FROM (
          SELECT window, at, used, resets, rejected,
            ROW_NUMBER() OVER (PARTITION BY CAST(at / ? AS INTEGER) ORDER BY at DESC) AS rank
          FROM usage_quota WHERE account = ? AND window = ? AND bucket >= ? AND bucket <= ?
            AND at >= ? AND at <= ?
        ) WHERE rank = 1 ORDER BY at LIMIT 299
      `);
      for (const account of accounts) {
        const latest = db
          .prepare(
            "SELECT window, at, used, resets, rejected FROM usage_latest WHERE account = ?",
          )
          .all(account);
        for (const window of windows) {
          const range = (window === "fiveHour" ? 1 : 7) * 86400000;
          // Align to fixed slots; at most 299 chart samples plus a latest
          // reading (including stale latest values outside the chart horizon).
          const width = Math.ceil(range / 298 / usageInterval) * usageInterval;
          const points = series.all(
            width,
            account,
            window,
            Math.floor((request.now - range) / usageInterval),
            Math.floor(request.now / usageInterval),
            request.now - range,
            request.now,
          );
          const current = latest.find((row) => row.window === window);
          if (current && !points.some((row) => row.at === current.at))
            points.push(current);
          readings.push(
            ...points.map((row) => ({
              ...row,
              account,
              rejected: row.rejected === 1,
            })),
          );
          if (current) {
            const end = Number(current.resets ?? current.at);
            const value = totals(
              account,
              end - (window === "fiveHour" ? 18000000 : 604800000),
              current.resets === null ? request.now + 1 : end,
            );
            if (value) totalRows.push({ account, window, ...value });
          }
        }
        for (let day = 6; day >= 0; day--) {
          const start = new Date(request.now);
          start.setHours(0, 0, 0, 0);
          start.setDate(start.getDate() - day);
          const end = new Date(start);
          end.setDate(end.getDate() + 1);
          const value = totals(
            account,
            start.getTime(),
            Math.min(end.getTime(), request.now + 1),
          );
          if (value)
            days.push({ account, day: localDay(start.getTime()), ...value });
        }
      }
      const history = usageHistory.parse({ readings, totals: totalRows, days });
      history.readings.sort((a, b) => a.at - b.at);
      return history;
    },
  };
}
