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
    geminiAvailable: false,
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
  expect(
    usageAccounts(configured, { ...history, geminiAvailable: true }),
  ).toEqual([
    ...accounts.slice(0, 3),
    { id: "gemini", name: "Gemini", source: "gemini", unlimited: false },
    ...accounts.slice(3),
  ]);
  expect(
    usageAccounts([personal, { ...workClaude, isDefault: true }], {
      ...history,
      geminiAvailable: true,
    }).map(({ id }) => id),
  ).toEqual([personal.id, "gemini", workClaude.id]);
});

it("maps the personal Claude and Codex, Gemini, and both SponsorUnited accounts once", () => {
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
      geminiAvailable: true,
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
    ["gemini", "Gemini", "gemini", false],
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
  const account = configuredAccount;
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
      readGeminiUsage: vi
        .fn()
        .mockResolvedValueOnce([base])
        .mockRejectedValueOnce(new Error("Unexpected CLI output"))
        .mockResolvedValueOnce(undefined)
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
    expect(await usage.read()).toMatchObject({
      unlimitedAccounts: [account.id],
      unlimitedReadAt: { [account.id]: now },
      attempts: { [account.id]: { at: now }, gemini: { at: now } },
      geminiAvailable: true,
    });
    expect(observeUsage.mock.calls).toEqual([
      [{ account: "gemini", readings: [base] }],
    ]);
    clock.mockReturnValue(now + usageInterval);
    expect(await usage.read()).toEqual(
      expect.objectContaining({
        unlimitedAccounts: [account.id],
        unlimitedReadAt: { [account.id]: now },
        attempts: {
          [account.id]: {
            at: now + usageInterval,
            error: "Codex quota request failed.",
          },
          gemini: {
            at: now + usageInterval,
            error: "Gemini CLI quota request failed.",
          },
        },
        geminiAvailable: true,
        readings: [{ ...base, account: "gemini" }],
      }),
    );
    clock.mockReturnValue(now + 2 * usageInterval);
    expect(await usage.read()).toMatchObject({
      unlimitedAccounts: [account.id],
      attempts: {
        [account.id]: {
          at: now + 2 * usageInterval,
          error: "Codex returned no usable quota reading.",
        },
        gemini: {
          at: now + 2 * usageInterval,
          error: "Gemini CLI was not found.",
        },
      },
      geminiAvailable: true,
    });
    expect(observeUsage).toHaveBeenCalledOnce();
    clock.mockReturnValue(now + 3 * usageInterval);
    expect(await usage.read()).toEqual(
      expect.objectContaining({
        unlimitedAccounts: [],
        unlimitedReadAt: {},
        attempts: {
          [account.id]: { at: now + 3 * usageInterval },
          gemini: { at: now + 3 * usageInterval },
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
