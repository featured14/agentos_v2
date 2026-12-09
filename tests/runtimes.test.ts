import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, it, vi } from "vitest";
import { loadStorage } from "../src/storage/module";
import { loadRuntimes } from "../src/runtimes/module";
import { claudeCatalog, codexCatalog } from "../src/runtimes/models";
import {
  provider,
  type Checked,
  type Keychain,
  type RuntimeProvider,
} from "../src/runtimes/provider";
import { connectedAccounts, runtimeAction } from "../src/shared/runtimes";
import { avatars, avatarUpload, videoHeader } from "../src/main/avatars";

const connected: Checked = {
  identity: "fixture@example.test",
  plan: "Test",
  status: "connected",
  models: [
    {
      id: "fixture-model",
      label: "Live fixture",
      efforts: ["medium"],
      defaultEffort: "medium",
    },
  ],
};
const choice = { model: "fixture-model", effort: "medium" };

it("verifies and isolates multiple accounts, caches models, and never substitutes another binding", async () => {
  const dir = await mkdtemp(join(tmpdir(), "agentos-runtimes-"));
  const slots = new Set<string>();
  const keychain: Keychain = {
    read: vi.fn(async (id) => (slots.has(id) ? "fixture" : null)),
    write: vi.fn(async (id) => {
      slots.add(id);
    }),
    delete: vi.fn(async (id) => {
      slots.delete(id);
    }),
  };
  const check = vi.fn<RuntimeProvider["check"]>(async (account) =>
    (await keychain.read(account.id))
      ? connected
      : { status: "needs-sign-in", identity: null, plan: null },
  );
  const provider: RuntimeProvider = {
    detect: async () => ({ path: "/fixture/cli", version: "1.2.3" }),
    signIn: async (account, bin, flow) => {
      await keychain.write(account.id, "fixture");
      flow.verifying();
      return check(account, bin);
    },
    check,
    clear: async (account) => keychain.delete(account.id),
  };
  const storage = loadStorage(
    resolve("out/storage/worker.js"),
    join(dir, "test.db"),
  );
  const module = loadRuntimes(storage.runtimes, provider);
  try {
    await storage.start();
    await module.action({ type: "detect" });
    expect(connectedAccounts(await module.state())).toEqual([]);
    await module.action({ type: "add", runtime: "claude", label: "Work" });
    await vi.waitFor(async () =>
      expect((await module.state()).login).toBeNull(),
    );
    const [work] = connectedAccounts(await module.state());
    if (!work) throw new Error("Missing work account");
    const binding = { ...choice, runtime: work.runtime, accountId: work.id };
    expect(work).toMatchObject({
      label: "Work",
      isDefault: true,
      models: connected.models,
    });
    expect(await module.eligible(binding)).toBe(true);
    expect(await module.eligible({ ...binding, effort: "max" })).toBe(false);
    expect(await module.eligible({ ...binding, runtime: "codex" })).toBe(false);
    await module.action({ type: "add", runtime: "claude", label: "Personal" });
    await vi.waitFor(async () =>
      expect((await module.state()).login).toBeNull(),
    );
    const personal = connectedAccounts(await module.state()).find(
      (a) => a.id !== work.id,
    );
    if (!personal) throw new Error("Missing personal account");
    expect(slots.size).toBe(2);
    await module.action({ type: "default", id: personal.id });
    await module.action({
      type: "selection",
      runtime: "claude",
      selection: choice,
    });
    expect(await module.state()).toMatchObject({
      defaults: { claude: choice },
      accounts: [
        { id: work.id, isDefault: false },
        { id: personal.id, isDefault: true },
      ],
    });
    vi.mocked(check).mockResolvedValueOnce({
      status: "connected",
      identity: null,
      plan: null,
    });
    await module.action({ type: "refresh", id: work.id });
    expect((await module.state()).accounts[0]).toMatchObject({
      modelError: true,
      models: connected.models,
    });
    await module.action({ type: "sign-out", id: work.id });
    expect(keychain.delete).toHaveBeenCalledWith(work.id);
    expect(await module.eligible(binding)).toBe(false);
    expect(await module.withBinding(binding, async () => true)).toBeUndefined();
    expect(await module.eligible({ ...binding, accountId: personal.id })).toBe(
      true,
    );
    await module.action({ type: "remove", id: work.id });
    expect((await module.state()).accounts.map((a) => a.id)).toEqual([
      personal.id,
    ]);
    expect(slots).toEqual(new Set([personal.id]));
  } finally {
    await module.stop();
    await storage.stop();
    await rm(dir, { recursive: true, force: true });
  }
});

it("cancels a pending login and cleans only its pending profile", async () => {
  const dir = await mkdtemp(join(tmpdir(), "agentos-cancel-"));
  const storage = loadStorage(
    resolve("out/storage/worker.js"),
    join(dir, "test.db"),
  );
  const clear = vi.fn(async () => undefined);
  const started = vi.fn();
  const module = loadRuntimes(storage.runtimes, {
    detect: async () => ({ path: "/fixture/cli", version: "1.2.3" }),
    signIn: (profile, _bin, { signal }) =>
      new Promise((_resolve, reject) => {
        started(profile);
        signal.addEventListener("abort", () => reject(new Error("Canceled")), {
          once: true,
        });
      }),
    check: async () => connected,
    clear,
  });
  try {
    await storage.start();
    await module.action({ type: "detect" });
    await module.action({ type: "add", runtime: "codex", label: "Work" });
    await vi.waitFor(async () =>
      expect((await module.state()).login?.phase).toBe("signing-in"),
    );
    await module.action({ type: "cancel" });
    await vi.waitFor(async () =>
      expect((await module.state()).login).toBeNull(),
    );
    expect((await module.state()).accounts).toEqual([]);
    expect(clear).toHaveBeenCalledWith(started.mock.calls[0]?.[0]);
  } finally {
    await module.stop();
    await storage.stop();
    await rm(dir, { recursive: true, force: true });
  }
});

it("parses live model names and efforts and filters hidden Codex models", () => {
  expect(
    claudeCatalog({
      type: "control_response",
      response: {
        subtype: "success",
        request_id: "models",
        response: {
          account: { email: "a@example.test" },
          models: [
            {
              value: "fresh",
              displayName: "Fresh",
              supportedEffortLevels: ["medium", "max"],
            },
          ],
        },
      },
    }),
  ).toMatchObject({
    identity: "a@example.test",
    models: [
      { id: "fresh", efforts: ["medium", "max"], defaultEffort: "medium" },
    ],
  });
  const visible = {
    model: "fixture",
    displayName: "Fixture",
    isDefault: true,
    hidden: false,
    supportedReasoningEfforts: [{ reasoningEffort: "xhigh" }],
    defaultReasoningEffort: "xhigh",
  };
  expect(
    codexCatalog({
      nextCursor: "next",
      data: [visible, { ...visible, hidden: true }],
    }),
  ).toEqual({
    nextCursor: "next",
    models: [
      {
        id: "fixture",
        label: "Fixture",
        efforts: ["xhigh"],
        defaultEffort: "xhigh",
        isDefault: true,
      },
    ],
  });
  expect(() =>
    codexCatalog({
      data: [{ ...visible, model: "../fixture" }],
      nextCursor: null,
    }),
  ).toThrow();
});

it("rejects untrusted credential, path and malformed action inputs", () => {
  for (const payload of [
    { type: "add", runtime: "claude", label: "OK", token: "fixture" },
    { type: "add", runtime: "grok", label: "OK" },
    { type: "add", runtime: "claude", label: " " },
    { type: "remove", id: "../../.codex" },
    { type: "code", code: "fixture" },
    { type: "detect", path: "/fixture" },
  ])
    expect(runtimeAction.safeParse(payload).success).toBe(false);
  expect(
    avatarUpload.safeParse({ ext: "mp4", state: "listening", path: "/fixture" })
      .success,
  ).toBe(false);
});

it("checks clip signatures and stores each validated state under a managed agent directory", async () => {
  const dir = await mkdtemp(join(tmpdir(), "agentos-avatars-"));
  const manager = avatars(dir);
  const bytes = new TextEncoder().encode("0000ftypisom0000");
  try {
    expect(videoHeader("webm", Buffer.from(bytes))).toBe(false);
    const id = await manager.stage({
      state: "listening",
      ext: "mp4",
      bytes: bytes.buffer,
    });
    expect(() => manager.resolve({ idle: id })).toThrow();
    const media = manager.resolve({ listening: id });
    expect(media.refs).toEqual({ listening: "mp4" });
    await media.save("fixture");
    expect(await readFile(join(dir, "avatars/fixture/listening.mp4"))).toEqual(
      Buffer.from(bytes),
    );
    await manager.discard(id);
    expect(() => manager.resolve({ listening: id })).toThrow();
  } finally {
    await manager.stop();
    await rm(dir, { recursive: true, force: true });
  }
});

it("runs Codex sign-in and paginated model listing in the selected isolated home", async () => {
  const dir = await mkdtemp(join(tmpdir(), "agentos-codex-provider-"));
  const id = "32fb52ef-0cbc-4c62-9aa9-ce52787cdfea";
  const expectedHome = join(dir, "runtime-accounts", "codex", id);
  const bin = join(dir, "fixture");
  const keychain = { read: vi.fn(), write: vi.fn(), delete: vi.fn() };
  try {
    await writeFile(
      bin,
      `#!${process.execPath}
const readline = require("node:readline");
const fs = require("node:fs");
const home = ${JSON.stringify(expectedHome)};
if (process.cwd() !== fs.realpathSync(home) || process.env.HOME !== home || process.env.CODEX_HOME !== home) process.exit(1);
if (process.env.OPENAI_API_KEY || !process.argv.includes('cli_auth_credentials_store="file"')) process.exit(2);
if (process.argv.includes("login")) {
  fs.writeFileSync("fixture-sign-in", "present");
  process.exit(0);
}
if (!fs.existsSync("fixture-sign-in")) process.exit(3);
readline.createInterface({input:process.stdin}).on("line", line => {
  const {id, method, params} = JSON.parse(line);
  if (!id) return;
  let result;
  if (method === "initialize") result = {};
  if (method === "account/read" && params.refreshToken)
    result = {account:{type:"chatgpt", email:"fixture@example.test", planType:"plus"}};
  if (method === "model/list") {
    const model = params.cursor ? "second" : "first";
    result = {nextCursor:params.cursor ? null : "later", data:[{
      model, displayName:model, hidden:false, isDefault:!!params.cursor,
      supportedReasoningEfforts:[{reasoningEffort:"high"}], defaultReasoningEffort:"high",
    }]};
  }
  process.stdout.write(JSON.stringify({id, result}) + "\\n");
});
`,
      { mode: 0o700 },
    );
    const runtime = provider(dir, dir, keychain);
    const profile = { id, runtime: "codex" as const };
    const result = await runtime.signIn(profile, bin, {
      signal: new AbortController().signal,
      waitForCode: vi.fn(),
      verifying: vi.fn(),
    });
    expect(result).toMatchObject({
      status: "connected",
      identity: "fixture@example.test",
      plan: "plus",
      models: [{ id: "second" }, { id: "first" }],
    });
    await runtime.clear(profile);
    await expect(
      readFile(join(expectedHome, "fixture-sign-in")),
    ).rejects.toMatchObject({ code: "ENOENT" });
    expect(keychain.read).not.toHaveBeenCalled();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
