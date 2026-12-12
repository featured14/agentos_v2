import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, vi } from "vitest";
import type { Account, RuntimeState } from "../src/shared/runtimes";
import {
  localDay,
  quotaView,
  usageInterval,
  type Quota,
} from "../src/shared/usage";
import {
  claudeReadings,
  codexReadings,
  geminiReadings,
} from "../src/usage/readings";
import { usageRepository, usageSchema } from "../src/usage/storage";
import { usageService } from "../src/usage/service";

const now = Date.parse("2026-12-11T12:00:00Z");
const base: Quota = {
  window: "fiveHour",
  at: now - 100,
  used: 0.8,
  resets: now + 60_000,
  rejected: false,
};

describe("usage sources", () => {
  it("reads partial and rejected Claude windows without inventing weekly usage", () => {
    expect(
      claudeReadings(
        {
          rateLimitType: "five_hour",
          utilization: 0.8,
          resetsAt: base.resets! / 1000,
        },
        base.at,
      ),
    ).toEqual([base]);
    expect(
      claudeReadings(
        {
          status: "rejected",
          rateLimitType: "seven_day",
        },
        now,
      ),
    ).toEqual([
      { window: "sevenDay", at: now, used: 1, resets: null, rejected: true },
    ]);
    expect(
      claudeReadings({ rateLimitType: "unknown", utilization: 0 }, now),
    ).toEqual([]);
  });

  it("finds Codex's weekly window in either slot and ignores other quota pools", () => {
    const weekly = {
      usedPercent: 6,
      windowDurationMins: 10080,
      resetsAt: now / 1000 + 60,
    };
    expect(
      codexReadings(
        {
          rateLimitsByLimitId: { codex: { primary: weekly } },
          rateLimits: { limitId: "other", primary: weekly },
        },
        now,
      ),
    ).toEqual([
      {
        window: "sevenDay",
        at: now,
        used: 0.06,
        resets: now + 60_000,
        rejected: false,
      },
    ]);
    expect(
      codexReadings({ rateLimits: { limitId: "other", primary: weekly } }, now),
    ).toEqual([]);
  });

  it("extracts Gemini quota from the Gemini pool only", () => {
    const group = (name: string, remaining_fraction: number) => ({
      name,
      buckets: [{ window: "weekly", remaining_fraction }],
    });
    expect(
      geminiReadings(
        {
          status: "SUCCESS",
          command: {
            name: "usage",
            data: {
              groups: [group("Claude/GPT", 0), group("Gemini Models", 0.75)],
            },
          },
        },
        now,
      ),
    ).toEqual([
      {
        window: "sevenDay",
        used: 0.25,
        at: now,
        resets: null,
        rejected: false,
      },
    ]);
  });
});

it("displays remaining allowances and unlimited accounts", () => {
  expect(quotaView(base, false, now)).toMatchObject({
    text: "20%",
    severity: "warning",
  });
  expect(quotaView({ ...base, used: 0.95 }, false, now)).toMatchObject({
    text: "5%",
    severity: "danger",
  });
  expect(quotaView(undefined, true)).toMatchObject({ text: "∞", left: 100 });
});

it("keeps Codex quota reads and turns on the same account apart", async () => {
  const account: Account = {
    id: randomUUID(),
    runtime: "codex",
    label: "Personal",
    identity: null,
    plan: null,
    status: "connected",
    checkedAt: new Date(now).toISOString(),
    models: [],
    modelError: false,
    isDefault: true,
  };
  const other = { ...account, id: randomUUID(), label: "Work" };
  const state: RuntimeState = {
    accounts: [account],
    detection: { codex: { path: "/fixture/codex" }, claude: null },
    checking: [],
    defaults: {},
    login: null,
  };
  let finishRead!: (readings: Quota[]) => void;
  const first = new Promise<Quota[]>((resolve) => (finishRead = resolve));
  const readCodexUsage = vi.fn(async () => [base]).mockReturnValueOnce(first);
  const usage = usageService(
    {
      readCodexUsage,
      detect: vi.fn(),
      signIn: vi.fn(),
      check: vi.fn(),
      clear: vi.fn(),
    },
    {
      observeUsage: vi.fn(),
      usageHistory: vi.fn(async () => ({ readings: [], days: [], totals: [] })),
    },
    async () => state,
  );
  const clock = vi.spyOn(Date, "now").mockReturnValue(now);
  try {
    const poll = usage.read();
    await vi.waitFor(() => expect(readCodexUsage).toHaveBeenCalledOnce());
    let active = true;
    const ready = vi.fn();
    const turn = usage
      .beforeCodexTurn("agent", account.id, () => active)
      .then(ready);
    state.accounts.push(other);
    clock.mockReturnValue(now + usageInterval);
    await usage.read();
    expect(ready).not.toHaveBeenCalled();
    expect(readCodexUsage.mock.calls).toEqual([
      [account, "/fixture/codex"],
      [other, "/fixture/codex"],
    ]);

    finishRead([base]);
    await Promise.all([poll, turn]);
    expect(ready).toHaveBeenCalledOnce();
    await usage.read();
    expect(readCodexUsage).toHaveBeenCalledTimes(2);

    active = false;
    await usage.settled(account.id);
    expect(readCodexUsage).toHaveBeenCalledTimes(3);
    expect(readCodexUsage).toHaveBeenLastCalledWith(account, "/fixture/codex");
  } finally {
    clock.mockRestore();
  }
});

it("retains the newest five-minute sample per account/window, aggregates turns once and prunes old readings", () => {
  const db = new DatabaseSync(":memory:");
  try {
    for (const migration of usageSchema.migrations) db.exec(migration);
    const store = usageRepository(db);
    const account = randomUUID();
    const other = randomUUID();
    const latest = { ...base, at: now - 1, used: 0.9 };
    store.request({ type: "usage.observe", account, readings: [latest] });
    store.request({ type: "usage.observe", account, readings: [base] });
    store.request({
      type: "usage.observe",
      account,
      readings: [
        { ...base, at: now - usageInterval - 1 },
        { ...base, at: now - 15 * 24 * 60 * 60_000 },
      ],
    });
    store.request({ type: "usage.observe", account: other, readings: [base] });
    expect(store.request({ type: "usage.latest", account })).toEqual([latest]);
    const turn = randomUUID();
    store.saveTurn(account, turn, now, { input: 20, output: 10, cost: 0.02 });
    store.saveTurn(account, turn, now, { input: 200, output: 100, cost: null });
    store.saveTurn(other, randomUUID(), now, {
      input: 5,
      output: 1,
      cost: null,
    });
    const data = store.request({ type: "usage.history", now });
    expect(data).toMatchObject({
      days: expect.arrayContaining([
        { account, day: localDay(now), input: 20, output: 10, cost: 0.02 },
        { account: other, day: localDay(now), input: 5, output: 1, cost: null },
      ]),
      totals: expect.arrayContaining([
        { account, window: "fiveHour", input: 20, output: 10, cost: 0.02 },
      ]),
    });
    expect(data).toHaveProperty("readings.length", 3);
    expect(
      db.prepare("SELECT COUNT(*) AS count FROM usage_quota").get()?.count,
    ).toBe(3);
  } finally {
    db.close();
  }
});
