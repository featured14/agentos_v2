import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, it, vi } from "vitest";
import { loadStorage } from "../src/storage/module";
import { loadRuntimes } from "../src/runtimes/module";
import { claudeCatalog, codexCatalog } from "../src/runtimes/models";
import {
  provider,
  type Checked,
  type RuntimeProvider,
} from "../src/runtimes/provider";
import { encryptedCredentials } from "../src/runtimes/credentials";
import { searchPaths } from "../src/main/runtime-checks";
import { connectedAccounts, runtimeAction } from "../src/shared/runtimes";
import {
  avatars,
  avatarUpload,
  cleanAvatarDrafts,
  videoHeader,
} from "../src/main/avatars";

const fixtureEnvCheck = `
function envMatches(expected) {
  return Object.keys(expected).length === Object.keys(process.env).filter(key => key !== "__CF_USER_TEXT_ENCODING").length &&
    Object.entries(expected).every(([key, value]) => process.env[key] === value);
}
`;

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

it("keeps the previous CLI detections visible until a successful rescan", async () => {
  const detect = vi.fn<RuntimeProvider["detect"]>(async (id) => ({
    path: `/fixture/${id}`,
    version: "1.2.3",
  }));
  const runtimes = loadRuntimes(
    { list: async () => ({ accounts: [], defaults: {} }), write: vi.fn() },
    { detect, signIn: vi.fn(), check: vi.fn(), clear: vi.fn() },
  );
  await runtimes.action({ type: "detect" });
  const initial = (await runtimes.state()).detection;
  expect(initial).toMatchObject({
    claude: { version: "1.2.3" },
    codex: { version: "1.2.3" },
  });

  let failScan!: () => void;
  const codex = new Promise<null>((_resolve, reject) => {
    failScan = () => reject(new Error("Fixture scan failure"));
  });
  const claude = { path: "/fixture/claude", version: "1.2.4" };
  detect.mockResolvedValueOnce(claude).mockReturnValueOnce(codex);
  const scan = runtimes.action({ type: "detect" });
  expect((await runtimes.state()).detection).toEqual(initial);
  failScan();
  await expect(scan).rejects.toThrow("Fixture scan failure");
  expect((await runtimes.state()).detection).toEqual(initial);

  detect.mockResolvedValueOnce(claude).mockResolvedValueOnce(null);
  await runtimes.action({ type: "detect" });
  expect((await runtimes.state()).detection).toEqual({ claude, codex: null });
});

it("verifies and isolates multiple accounts, caches models, and never substitutes another binding", async () => {
  const dir = await mkdtemp(join(tmpdir(), "agentos-runtimes-"));
  const slots = new Set<string>();
  const clear = vi.fn(async ({ id }: { id: string }) => {
    slots.delete(id);
  });
  const check = vi.fn<RuntimeProvider["check"]>(async (account) =>
    slots.has(account.id)
      ? connected
      : { status: "needs-sign-in", identity: null, plan: null },
  );
  const provider: RuntimeProvider = {
    detect: async () => ({ path: "/fixture/cli", version: "1.2.3" }),
    signIn: async (account, bin, flow) => {
      slots.add(account.id);
      flow.verifying();
      return check(account, bin);
    },
    check,
    clear,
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
    const rename = runtimeAction.parse({
      type: "rename",
      id: work.id,
      label: "  SponsorUnited  ",
    });
    await module.action(rename);
    expect(await storage.runtimes.list()).toMatchObject({
      accounts: [{ ...work, label: "SponsorUnited" }],
    });
    expect(await module.eligible(binding)).toBe(true);
    expect(slots.has(work.id)).toBe(true);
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
    expect(check).toHaveBeenCalledTimes(2);
    check.mockResolvedValueOnce({
      status: "connected",
      identity: null,
      plan: null,
    });
    await module.action({ type: "refresh", id: work.id });
    expect((await module.state()).accounts[0]).toMatchObject({
      identity: connected.identity,
      plan: connected.plan,
      modelError: true,
      models: connected.models,
    });
    check.mockResolvedValueOnce({ ...connected, identity: null, plan: "max" });
    await module.action({ type: "refresh", id: work.id });
    expect((await module.state()).accounts[0]).toMatchObject({
      identity: connected.identity,
      plan: "max",
    });
    await module.action({ type: "sign-out", id: work.id });
    await expect(module.action(rename)).rejects.toThrow(
      "Connect the account before renaming it.",
    );
    expect(clear).toHaveBeenCalledWith(
      expect.objectContaining({ id: work.id }),
    );
    expect(await module.eligible(binding)).toBe(false);
    expect(await module.withBinding(binding, async () => true)).toBeUndefined();
    expect(await module.eligible({ ...binding, accountId: personal.id })).toBe(
      true,
    );
    check.mockResolvedValueOnce({
      ...connected,
      identity: "different@example.test",
    });
    await module.action({ type: "reconnect", id: work.id });
    await vi.waitFor(async () =>
      expect((await module.state()).login?.phase).toBe("error"),
    );
    expect((await module.state()).accounts[0]).toMatchObject({
      status: "needs-sign-in",
      identity: connected.identity,
    });
    expect(slots.has(work.id)).toBe(false);
    await module.action({ type: "reconnect", id: work.id });
    await vi.waitFor(async () =>
      expect((await module.state()).login).toBeNull(),
    );
    expect((await module.state()).accounts[0]).toMatchObject(connected);
    await module.action({ type: "sign-out", id: work.id });
    check.mockResolvedValueOnce({
      ...connected,
      identity: null,
      plan: null,
    });
    await module.action({ type: "reconnect", id: work.id });
    await vi.waitFor(async () =>
      expect((await module.state()).login).toBeNull(),
    );
    expect((await module.state()).accounts[0]).toMatchObject({
      status: "connected",
      identity: null,
      plan: null,
    });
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
    { type: "rename", id: "../../.codex", label: "Personal" },
    { type: "rename", id: "00000000-0000-4000-8000-000000000001", label: " " },
    {
      type: "rename",
      id: "00000000-0000-4000-8000-000000000001",
      label: "a".repeat(81),
    },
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
    await media.discardStaged();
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
  const credentials = {
    requireEncryption: vi.fn().mockResolvedValue(undefined),
    read: vi.fn(),
    write: vi.fn(),
  };
  try {
    await writeFile(
      bin,
      `#!${process.execPath}
const readline = require("node:readline");
const fs = require("node:fs");
${fixtureEnvCheck}
const home = ${JSON.stringify(expectedHome)};
if (process.cwd() !== fs.realpathSync(home) || process.env.HOME !== home || process.env.CODEX_HOME !== home) process.exit(1);
if (!envMatches({PATH: ${JSON.stringify(searchPaths().join(":"))}, LANG:"en_US.UTF-8", HOME:home, TMPDIR:home, CODEX_HOME:home}) || !process.argv.includes('cli_auth_credentials_store="file"')) process.exit(2);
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
    const runtime = provider(dir, dir, credentials);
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
    expect(credentials.read).not.toHaveBeenCalled();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

it("removes abandoned draft directories without deleting saved avatars", async () => {
  const dir = await mkdtemp(join(tmpdir(), "agentos-avatar-cleanup-"));
  try {
    const leftover = join(dir, "avatar-draft-fixture");
    const saved = join(dir, "avatars");
    await mkdir(leftover);
    await mkdir(saved);
    await cleanAvatarDrafts(dir);
    await expect(stat(leftover)).rejects.toMatchObject({ code: "ENOENT" });
    expect((await stat(saved)).isDirectory()).toBe(true);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

it("ignores errors while scanning for abandoned avatar drafts", async () => {
  const dir = await mkdtemp(join(tmpdir(), "agentos-avatar-cleanup-"));
  try {
    const file = join(dir, "not-a-directory");
    await writeFile(file, "");
    await expect(cleanAvatarDrafts(file)).resolves.toBeUndefined();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

it.skipIf(process.platform !== "darwin")(
  "atomically replaces a credential when decryption requests re-encryption",
  async () => {
    const dir = await mkdtemp(join(tmpdir(), "agentos-rotate-"));
    const path = join(dir, "token.enc");
    const previous = Buffer.from("old ciphertext");
    const rotated = Buffer.from("new ciphertext");
    const storage = {
      isAsyncEncryptionAvailable: vi.fn().mockResolvedValue(true),
      encryptStringAsync: vi.fn().mockResolvedValue(rotated),
      decryptStringAsync: vi.fn().mockResolvedValue({
        result: "fixture",
        shouldReEncrypt: true,
      }),
    };
    try {
      await writeFile(path, previous);
      const before = await stat(path);
      await expect(encryptedCredentials(storage).read(dir)).resolves.toBe(
        "fixture",
      );
      expect(storage.decryptStringAsync).toHaveBeenCalledWith(previous);
      expect(storage.encryptStringAsync).toHaveBeenCalledWith("fixture");
      expect(await readFile(path)).toEqual(rotated);
      const after = await stat(path);
      expect(after.ino).not.toBe(before.ino);
      expect(after.mode & 0o777).toBe(0o600);
      expect(await readdir(dir)).toEqual(["token.enc"]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  },
);

it("fails clearly before launching Claude when credential encryption is unavailable", async () => {
  const dir = await mkdtemp(join(tmpdir(), "agentos-no-encryption-"));
  const storage = {
    isAsyncEncryptionAvailable: vi.fn().mockResolvedValue(false),
    encryptStringAsync: vi.fn(),
    decryptStringAsync: vi.fn(),
  };
  try {
    await expect(
      provider(dir, dir, encryptedCredentials(storage)).signIn(
        { id: "fixture", runtime: "claude" },
        "/not-a-runtime",
        {
          signal: new AbortController().signal,
          waitForCode: vi.fn(),
          verifying: vi.fn(),
        },
      ),
    ).rejects.toThrow("Claude credential encryption is unavailable");
    expect(storage.encryptStringAsync).not.toHaveBeenCalled();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

it.skipIf(process.platform !== "darwin")(
  "captures a Claude token via the built PTY and browser-code prompt, then persists, verifies and lists its models",
  async () => {
    const dir = await mkdtemp(join(tmpdir(), "agentos-claude-provider-"));
    const profile = { id: "fixture", runtime: "claude" as const };
    const home = join(dir, "runtime-accounts", "claude", profile.id);
    const bin = join(dir, "claude");
    const dialog = join(dir, "dialog");
    const blob = Buffer.from("mock encrypted bytes");
    const token = ["sk", "ant", "oat01", "z".repeat(44)].join("-");
    const storage = {
      isAsyncEncryptionAvailable: vi.fn().mockResolvedValue(true),
      encryptStringAsync: vi.fn().mockResolvedValue(blob),
      decryptStringAsync: vi
        .fn()
        .mockResolvedValue({ result: token, shouldReEncrypt: false }),
    };
    const fixture = `#!${process.execPath}
${fixtureEnvCheck}
const fs = require("node:fs");
const home = ${JSON.stringify(home)};
if (process.cwd() !== fs.realpathSync(home)) process.exit(1);
const base = {PATH:${JSON.stringify(searchPaths().join(":"))}, LANG:"en_US.UTF-8", HOME:home, TMPDIR:home,
  CLAUDE_CONFIG_DIR:home, DISABLE_AUTOUPDATER:"1", DISABLE_TELEMETRY:"1"};
const token = ${JSON.stringify(token)};
const emit = message => process.stdout.write(JSON.stringify(message) + "\\n");
`;
    const fetchProfile = vi.fn<typeof fetch>();
    vi.stubGlobal("fetch", fetchProfile);
    try {
      await writeFile(
        dialog,
        fixture +
          `
if (!envMatches(base) || process.argv[2] !== "-e" || !process.argv[3].includes("with hidden answer")) process.exit(2);
console.log("browser-fixture-code");
`,
        { mode: 0o700 },
      );
      await writeFile(
        bin,
        fixture +
          `
const args = process.argv.slice(2);
if (args[0] === "setup-token") {
  if (!envMatches({...base, TERM:"xterm-256color"}) || !process.stdout.isTTY) process.exit(3);
  console.log("sk-ant-oat01-short\\nStore this token securely\\nPaste code here");
  const readline = require("node:readline");
  readline.createInterface({input:process.stdin}).once("line", line => {
    if (line !== "browser-fixture-code") process.exit(4);
    console.log("\\x1b[32m" + token + "\\x1b[0m\\nStore this token securely");
  });
} else {
  if (!envMatches({...base, CLAUDE_CODE_OAUTH_TOKEN:token})) process.exit(5);
  if (!args.includes("--print")) {
    process.exit(5);
  } else if (args.includes("--input-format")) {
    const query = JSON.parse(fs.readFileSync(0, "utf8"));
    if (query.request?.subtype !== "initialize") process.exit(6);
    emit({type:"control_response", response:{subtype:"success", request_id:"models", response:{
      models:[{value:"live-fixture", displayName:"Live fixture", supportedEffortLevels:["medium","high"]}]
    }}});
  } else {
    if (!args.includes("--max-turns")) process.exit(7);
    emit({type:"result", subtype:"success", is_error:false});
  }
}
`,
        { mode: 0o700 },
      );

      const runtime = provider(
        dir,
        resolve("out/core"),
        encryptedCredentials(storage),
        dialog,
      );
      const waitForCode = vi.fn((submit: () => Promise<void>) => {
        void submit();
      });
      const verifying = vi.fn();
      const oauthProfile = {
        account: { uuid: "fixture-account", email: "fixture@example.test" },
        organization: { uuid: "fixture-org", organization_type: "claude_max" },
      };
      fetchProfile.mockImplementation(async () => Response.json(oauthProfile));
      const result = await runtime.signIn(profile, bin, {
        signal: AbortSignal.timeout(4000),
        waitForCode,
        verifying,
      });
      expect(waitForCode).toHaveBeenCalledTimes(1);
      expect(verifying).toHaveBeenCalledTimes(1);
      expect(storage.encryptStringAsync).toHaveBeenCalledWith(token);
      expect(storage.decryptStringAsync).toHaveBeenCalledWith(blob);
      const credential = join(home, "token.enc");
      expect(await readFile(credential)).toEqual(blob);
      expect((await stat(credential)).mode & 0o777).toBe(0o600);
      expect(result).toMatchObject({
        status: "connected",
        identity: "fixture@example.test",
        plan: "max",
        models: [{ id: "live-fixture", efforts: ["medium", "high"] }],
      });
      expect(fetchProfile).toHaveBeenCalledExactlyOnceWith(
        "https://api.anthropic.com/api/oauth/profile",
        expect.objectContaining({
          method: "GET",
          headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json",
            "Cache-Control": "no-cache",
          },
          redirect: "error",
          signal: expect.any(AbortSignal),
        }),
      );
      expect(await runtime.check(profile, bin)).toEqual(result);

      const email = "local@internal";
      fetchProfile.mockResolvedValueOnce(
        Response.json({ ...oauthProfile, account: { email } }),
      );
      expect(await runtime.check(profile, bin)).toEqual({
        ...result,
        identity: email,
      });

      const noProfile = { ...result, identity: null, plan: null };
      for (const response of [
        new Response(null, { status: 401 }),
        new Response("not JSON"),
        Response.json({ ...oauthProfile, account: { email: [] } }),
        Response.json({ ...oauthProfile, account: { email: "" } }),
        Response.json({ ...oauthProfile, account: { email: "a".repeat(321) } }),
        Response.json({ ...oauthProfile, padding: "x".repeat(64 * 1024) }),
      ]) {
        fetchProfile.mockResolvedValueOnce(response);
        expect(await runtime.check(profile, bin)).toEqual(noProfile);
      }

      const timeout = new AbortController();
      const timeoutSignal = vi
        .spyOn(AbortSignal, "timeout")
        .mockReturnValueOnce(timeout.signal);
      try {
        fetchProfile.mockImplementationOnce(async (_url, init) => {
          timeout.abort(new DOMException("Timed out", "TimeoutError"));
          init?.signal?.throwIfAborted();
          throw new Error("Expected the request signal to abort");
        });
        expect(await runtime.check(profile, bin)).toEqual(noProfile);
        expect(timeoutSignal).toHaveBeenCalledWith(10_000);
        expect(fetchProfile.mock.lastCall?.[1]?.signal?.reason).toMatchObject({
          name: "TimeoutError",
        });
      } finally {
        timeoutSignal.mockRestore();
      }
      await runtime.clear(profile);
      await expect(stat(credential)).rejects.toMatchObject({ code: "ENOENT" });
      expect(await runtime.check(profile, bin)).toMatchObject({
        status: "needs-sign-in",
      });
    } finally {
      vi.unstubAllGlobals();
      await rm(dir, { recursive: true, force: true });
    }
  },
);
