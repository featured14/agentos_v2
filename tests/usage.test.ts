import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, vi } from "vitest";
import { tokenTotals, usageAccounts } from "../src/renderer/usage/accounts";
import type { Account, RuntimeState } from "../src/shared/runtimes";
import {
  localDay,
  quotaView,
  usageInterval,
  type Quota,
} from "../src/shared/usage";
import { claudeReadings, codexReadings } from "../src/usage/readings";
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

const configuredAccount: Account = {
  id: randomUUID(),
  runtime: "codex",
  label: "My Codex",
  identity: null,
  plan: null,
  status: "connected",
  checkedAt: new Date(now).toISOString(),
  models: [],
  modelError: false,
  isDefault: true,
};

it("lists connected account labels in personal-first order and filters totals by ID", () => {
  const personal = { ...configuredAccount, plan: "Plus", isDefault: false };
  const claude: Account = {
    ...configuredAccount,
    runtime: "claude",
    id: randomUUID(),
    label: "Writing",
  };
  const otherClaude = {
    ...claude,
    id: randomUUID(),
    label: "Research",
    plan: "max",
    isDefault: false,
  };
  const workClaude = {
    ...otherClaude,
    id: randomUUID(),
    label: "Studio",
    plan: "team",
  };
  const work = {
    ...personal,
    id: randomUUID(),
    label: "Team Tools",
    plan: "business",
    isDefault: true,
  };
  const signedOut = {
    ...work,
    id: randomUUID(),
    label: "Codex-SU",
    status: "needs-sign-in" as const,
  };
  const history = {
    readings: [],
    totals: [],
    days: [work, signedOut].map(({ id }) => ({
      account: id,
      day: localDay(Date.now()),
      input: 20,
      output: 10,
      cost: null,
    })),
    unlimitedAccounts: [work.id, signedOut.id],
    unlimitedReadAt: {},
    attempts: {},
  };
  expect(usageAccounts([])).toEqual([]);
  const configured = [
    work,
    signedOut,
    personal,
    otherClaude,
    workClaude,
    claude,
  ];
  const accounts = usageAccounts(configured, history);
  expect(accounts).toEqual([
    {
      id: claude.id,
      name: "Claude · Writing",
      source: "claude",
      unlimited: false,
    },
    {
      id: otherClaude.id,
      name: "Claude · Research",
      source: "claude",
      unlimited: false,
    },
    {
      id: personal.id,
      name: "Codex · My Codex",
      source: "codex",
      unlimited: false,
    },
    {
      id: work.id,
      name: "Codex · Team Tools",
      source: "codex",
      unlimited: true,
    },
    {
      id: workClaude.id,
      name: "Claude · Studio",
      source: "claude",
      unlimited: false,
    },
  ]);
  expect(tokenTotals(accounts, history)).toEqual({ today: 30, week: 30 });
});

it("maps the personal Claude and Codex and both SponsorUnited accounts once", () => {
  const personalCodex = {
    ...configuredAccount,
    label: "Personal",
    plan: "plus",
  };
  const personalClaude = {
    ...configuredAccount,
    id: randomUUID(),
    label: "Personal",
    runtime: "claude" as const,
  };
  const sponsorClaude = {
    ...personalClaude,
    id: randomUUID(),
    label: "SponsorUnited",
    isDefault: false,
  };
  const sponsorCodex = {
    ...personalCodex,
    id: randomUUID(),
    label: "SponsorUnited",
    plan: "business",
    isDefault: false,
  };
  const accounts = usageAccounts(
    [sponsorClaude, sponsorCodex, personalCodex, personalClaude],
    {
      readings: [],
      days: [],
      totals: [],
      unlimitedAccounts: [sponsorCodex.id],
      unlimitedReadAt: { [sponsorCodex.id]: now },
      attempts: {},
    },
  );
  expect(
    accounts.map(({ id, name, source, unlimited }) => [
      id,
      name,
      source,
      unlimited,
    ]),
  ).toEqual([
    [personalClaude.id, "Claude · Personal", "claude", false],
    [personalCodex.id, "Codex · Personal", "codex", false],
    [sponsorClaude.id, "Claude · SponsorUnited", "claude", false],
    [sponsorCodex.id, "Codex · SponsorUnited", "codex", true],
  ]);
});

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

  it("distinguishes an explicit Codex no-window response from missing quota", () => {
    expect(
      codexReadings({ rateLimits: { primary: null, secondary: null } }, now),
    ).toBe("unlimited");
    expect(codexReadings({ rateLimits: { primary: null } }, now)).toEqual([]);
    expect(
      codexReadings({ rateLimits: { primary: {}, secondary: null } }, now),
    ).toEqual([]);
    expect(
      codexReadings(
        { rateLimits: { limitId: "other", primary: null, secondary: null } },
        now,
      ),
    ).toEqual([]);
    expect(codexReadings(undefined, now)).toEqual([]);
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

it("polls only connected Codex accounts and keeps reads and turns on each account apart", async () => {
  const account = configuredAccount;
  const other = { ...account, id: randomUUID(), label: "Work" };
  const signedOut = {
    ...other,
    id: randomUUID(),
    status: "needs-sign-in" as const,
  };
  const state: RuntimeState = {
    accounts: [account, signedOut],
    detection: { codex: { path: "/fixture/codex" }, claude: null },
    checking: [],
    defaults: {},
    login: null,
  };
  const readCodexUsage = vi.fn(
    async (
      _account: Account,
      _bin: string,
      signal: AbortSignal,
    ): Promise<Quota[]> => {
      if (_account.id !== account.id || readCodexUsage.mock.calls.length > 1)
        return [base];
      return new Promise((_resolve, reject) =>
        signal.addEventListener("abort", () => reject(new Error("cancelled"))),
      );
    },
  );
  const usage = usageService(
    {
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
    { read: readCodexUsage },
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
    await turn;
    expect(ready).toHaveBeenCalledOnce();
    expect(readCodexUsage.mock.calls).toEqual([
      [account, "/fixture/codex", expect.any(AbortSignal)],
      [other, "/fixture/codex", expect.any(AbortSignal)],
    ]);

    await Promise.all([poll, turn]);
    expect(ready).toHaveBeenCalledOnce();
    await usage.read();
    expect(readCodexUsage).toHaveBeenCalledTimes(2);

    active = false;
    await usage.settled(account.id);
    expect(readCodexUsage).toHaveBeenCalledTimes(3);
    expect(readCodexUsage).toHaveBeenLastCalledWith(
      account,
      "/fixture/codex",
      expect.any(AbortSignal),
    );
  } finally {
    clock.mockRestore();
  }
});

it("records sanitized poll failures by account and clears them after a usable reading", async () => {
  const account = configuredAccount;
  const state: RuntimeState = {
    accounts: [account],
    detection: { codex: { path: "/fixture/codex" }, claude: null },
    checking: [],
    defaults: {},
    login: null,
  };
  const observeUsage = vi.fn();
  const usage = usageService(
    {
      readCodexUsage: vi
        .fn()
        .mockResolvedValueOnce("unlimited")
        .mockRejectedValueOnce(
          new Error("CLI output containing private details"),
        )
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([base]),
      detect: vi.fn(),
      signIn: vi.fn(),
      check: vi.fn(),
      clear: vi.fn(),
    },
    {
      observeUsage,
      usageHistory: vi.fn(async () => ({
        readings: [{ ...base, account: "gemini" }],
        days: [],
        totals: [],
      })),
    },
    async () => state,
  );
  const clock = vi.spyOn(Date, "now").mockReturnValue(now);
  try {
    await usage.tick();
    expect(await usage.read()).toEqual({
      readings: [],
      days: [],
      totals: [],
      unlimitedAccounts: [account.id],
      unlimitedReadAt: { [account.id]: now },
      attempts: { [account.id]: { at: now } },
    });
    clock.mockReturnValue(now + usageInterval);
    await usage.tick();
    expect(await usage.read()).toEqual(
      expect.objectContaining({
        unlimitedAccounts: [account.id],
        unlimitedReadAt: { [account.id]: now },
        attempts: {
          [account.id]: {
            at: now + usageInterval,
            error: "Codex quota request failed.",
          },
        },
      }),
    );
    clock.mockReturnValue(now + 2 * usageInterval);
    await usage.tick();
    expect(await usage.read()).toMatchObject({
      unlimitedAccounts: [account.id],
      attempts: {
        [account.id]: {
          at: now + 2 * usageInterval,
          error: "Codex returned no usable quota reading.",
        },
      },
    });
    expect(observeUsage).not.toHaveBeenCalled();
    clock.mockReturnValue(now + 3 * usageInterval);
    await usage.tick();
    expect(await usage.read()).toEqual(
      expect.objectContaining({
        unlimitedAccounts: [],
        unlimitedReadAt: {},
        attempts: {
          [account.id]: { at: now + 3 * usageInterval },
        },
      }),
    );
    expect(observeUsage).toHaveBeenCalledWith({
      account: account.id,
      readings: [base],
    });
  } finally {
    clock.mockRestore();
  }
});

it("keeps the newest Claude event attempt when turns finish out of order", async () => {
  const claude = { ...configuredAccount, runtime: "claude" as const };
  const usage = usageService(
    { detect: vi.fn(), signIn: vi.fn(), check: vi.fn(), clear: vi.fn() },
    {
      observeUsage: vi.fn(),
      usageHistory: vi.fn(async () => ({ readings: [], days: [], totals: [] })),
    },
    async () => ({
      accounts: [claude],
      detection: { codex: null, claude: null },
      checking: [],
      defaults: {},
      login: null,
    }),
  );
  usage.recordClaudeAttempt(claude.id, { at: now, hasReading: false });
  usage.recordClaudeAttempt(claude.id, { at: now - 1, hasReading: true });
  expect((await usage.read()).attempts).toEqual({
    [claude.id]: { at: now, error: "Claude reported no usable quota reading." },
  });
  usage.recordClaudeAttempt(claude.id, { at: now + 1, hasReading: true });
  expect((await usage.read()).attempts).toEqual({
    [claude.id]: { at: now + 1 },
  });
});

it("retains the newest five-minute sample per account/window, aggregates turns once and prunes old readings only on maintenance", () => {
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
    ).toBe(4);
    store.request({ type: "usage.prune", now });
    expect(
      db.prepare("SELECT COUNT(*) AS count FROM usage_quota").get()?.count,
    ).toBe(3);
  } finally {
    db.close();
  }
});

it("returns cached history during a stalled poll and publishes the completed reading", async () => {
  let finish!: (readings: Quota[]) => void;
  const read = vi.fn(
    () =>
      new Promise<Quota[]>((resolve) => {
        finish = resolve;
      }),
  );
  const changed = vi.fn();
  const observeUsage = vi.fn();
  const cached = {
    readings: [{ ...base, account: configuredAccount.id }],
    days: [],
    totals: [],
  };
  const usage = usageService(
    {} as never,
    { observeUsage, usageHistory: async () => cached },
    async () => ({
      accounts: [configuredAccount],
      checking: [],
      defaults: {},
      login: null,
      detection: { codex: { path: "/fixture/codex" }, claude: null },
    }),
    { read, changed },
  );
  expect((await usage.read()).readings).toEqual(cached.readings);
  expect(changed).not.toHaveBeenCalled();
  finish([base]);
  await vi.waitFor(() => expect(changed).toHaveBeenCalledOnce());
  expect(observeUsage).toHaveBeenCalledWith({
    account: configuredAccount.id,
    readings: [base],
  });
});

it("does not wait for quota storage after the CLI has stopped, and fails closed on cleanup failure", async () => {
  const save = new Promise<boolean>(() => {});
  const usage = usageService(
    {} as never,
    {
      observeUsage: () => save,
      usageHistory: async () => ({ readings: [], days: [], totals: [] }),
    },
    async () => ({
      accounts: [configuredAccount],
      checking: [],
      defaults: {},
      login: null,
      detection: { codex: { path: "/fixture/codex" }, claude: null },
    }),
    { read: async () => [base], quiesce: async () => {} },
  );
  await usage.read();
  await usage.beforeCodexTurn("agent", configuredAccount.id, () => true);
  const blocked = usageService(
    {} as never,
    {} as never,
    async () => ({}) as never,
    {
      quiesce: async () => {
        throw new Error("Cleanup failed");
      },
    },
  );
  await expect(
    blocked.beforeCodexTurn("agent", configuredAccount.id, () => true),
  ).rejects.toThrow("Cleanup failed");
});

it("backfills latest readings and hourly aggregates and keeps exact reset boundaries and unknown costs", () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(usageSchema.migrations[0]!);
    const account = randomUUID();
    const end = now + 17 * 60_000;
    db.prepare(
      "INSERT INTO usage_quota VALUES (?, 'fiveHour', ?, ?, 0.5, ?, 0)",
    ).run(account, Math.floor(now / usageInterval), now, end);
    const insert = db.prepare(
      "INSERT INTO usage_turns VALUES (?, ?, ?, ?, ?, ?)",
    );
    for (const [at, cost] of [
      [end - 18000000 - 1, 0.01],
      [end - 18000000, 0.01],
      [now - 3600000, null],
      [end - 1, 0.01],
      [end, 0.01],
    ] as const)
      insert.run(randomUUID(), account, at, 10, 2, cost);
    db.exec(usageSchema.migrations[1]!);
    const store = usageRepository(db);
    expect(store.request({ type: "usage.latest", account })).toHaveLength(1);
    const history = store.request({
      type: "usage.history",
      now: end + 100,
      accounts: [account],
    });
    expect(history).toHaveProperty("totals", [
      { account, window: "fiveHour", input: 30, output: 6, cost: null },
    ]);
    const id = randomUUID();
    store.saveTurn(account, id, now, { input: 10, output: 2, cost: 0.01 });
    store.saveTurn(account, id, now, { input: 100, output: 20, cost: 0.1 });
    expect(
      store.request({
        type: "usage.history",
        now: end + 100,
        accounts: [account],
      }),
    ).toHaveProperty("totals", [
      { account, window: "fiveHour", input: 40, output: 8, cost: null },
    ]);
  } finally {
    db.close();
  }
});

it("bounds charts by each window's horizon and count while preserving stale latest and account grouping", () => {
  const db = new DatabaseSync(":memory:");
  try {
    for (const migration of usageSchema.migrations) db.exec(migration);
    const store = usageRepository(db);
    const account = randomUUID(),
      other = randomUUID();
    const insert = db.prepare(
      "INSERT INTO usage_quota VALUES (?, ?, ?, ?, ?, ?, ?)",
    );
    db.exec("BEGIN");
    for (let at = now - 14 * 86400000; at <= now; at += usageInterval)
      for (const window of ["fiveHour", "sevenDay"])
        insert.run(
          account,
          window,
          Math.floor(at / usageInterval),
          at,
          0.5,
          now + 60000,
          0,
        );
    insert.run(other, "sevenDay", 1, now - 15 * 86400000, 0.2, null, 0);
    db.exec("COMMIT");
    const result = store.request({
      type: "usage.history",
      now,
      accounts: [account],
    });
    if (typeof result !== "object" || Array.isArray(result))
      throw new Error("Invalid history");
    for (const window of ["fiveHour", "sevenDay"]) {
      const points = result.readings.filter((r) => r.window === window);
      expect(points.length).toBeLessThanOrEqual(300);
      expect(
        points.every(
          (r) => r.at >= now - (window === "fiveHour" ? 1 : 7) * 86400000,
        ),
      ).toBe(true);
      expect(points.at(-1)?.at).toBe(now);
    }
    expect(result.readings.every((r) => r.account === account)).toBe(true);
    store.request({ type: "usage.prune", now });
    const stale = store.request({
      type: "usage.history",
      now,
      accounts: [other],
    });
    expect(stale).toHaveProperty("readings", [
      expect.objectContaining({ account: other, used: 0.2 }),
    ]);
  } finally {
    db.close();
  }
});

it("matches local calendar-day SQL across DST and fractional-hour timezones", () => {
  const previous = process.env.TZ;
  try {
    for (const timezone of ["Europe/Bucharest", "Asia/Kathmandu"]) {
      process.env.TZ = timezone;
      const at = Date.parse("2026-03-30T12:00:00Z");
      const db = new DatabaseSync(":memory:");
      try {
        for (const migration of usageSchema.migrations) db.exec(migration);
        const store = usageRepository(db);
        const account = randomUUID();
        for (let time = at - 8 * 86400000; time < at; time += 17 * 60000)
          store.saveTurn(account, randomUUID(), time, {
            input: 10,
            output: 2,
            cost: 0.01,
          });
        const start = new Date(at);
        start.setHours(0, 0, 0, 0);
        start.setDate(start.getDate() - 6);
        const reference = db
          .prepare(
            `SELECT account, date(at / 1000, 'unixepoch', 'localtime') AS day,
          SUM(input) AS input, SUM(output) AS output, SUM(cost) AS cost
          FROM usage_turns WHERE at >= ? GROUP BY account, day ORDER BY day`,
          )
          .all(start.getTime());
        const history = store.request({
          type: "usage.history",
          now: at,
          accounts: [account],
        });
        if (typeof history !== "object" || Array.isArray(history))
          throw new Error("Invalid history");
        expect(
          history.days.map((row) => [
            row.account,
            row.day,
            row.input,
            row.output,
          ]),
        ).toEqual(
          reference.map((row) => [row.account, row.day, row.input, row.output]),
        );
        for (const [i, row] of history.days.entries())
          expect(row.cost).toBeCloseTo(Number(reference[i]?.cost), 8);
      } finally {
        db.close();
      }
    }
  } finally {
    if (previous === undefined) delete process.env.TZ;
    else process.env.TZ = previous;
  }
});
