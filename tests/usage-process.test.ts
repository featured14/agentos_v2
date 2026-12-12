import { randomUUID } from "node:crypto";
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { getPriority, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { expect, it, vi } from "vitest";
import { groupMembers } from "../src/core/group-members";
import { seatbeltAvailable } from "../src/core/seatbelt";
import { loadRuntimes } from "../src/runtimes/module";
import type { Account } from "../src/shared/runtimes";
import { readCodexUsage } from "../src/usage/codex";
import { loadUsage } from "../src/usage/module";
import { pollTarget, pollReply } from "../src/usage/protocol";
import { usageReader } from "../src/usage/target";

it.each([
  { inheritedNice: undefined, scenario: "native priority" },
  { inheritedNice: 15, scenario: "inherited nice 15" },
])(
  "starts the Usage host, ticks and shuts down at $scenario",
  async ({ inheritedNice }) => {
    const root = await mkdtemp(join(tmpdir(), "usage-host-"));
    const builtHost = resolve("out/usage/host.js");
    let entry = builtHost;
    if (inheritedNice !== undefined) {
      // Sandboxed runners cannot change niceness. Emulate an already-niced
      // child and the OS denial of a priority increase before loading the host.
      entry = join(root, "niced-host.cjs");
      await writeFile(
        entry,
        `const os = require("node:os");
os.getPriority = () => ${inheritedNice};
os.setPriority = () => { throw new Error("setpriority: Operation not permitted"); };
require(${JSON.stringify(builtHost)});`,
      );
    }
    const leftovers = join(root, "runtime-turns", "usage-poller", randomUUID());
    await mkdir(leftovers, { recursive: true });
    await writeFile(join(leftovers, "auth.json"), "{}");
    const tick = vi.fn();
    const poller = loadUsage({
      entry,
      tick,
      settings: {
        data: root,
        home: root,
        app: root,
        tempDir: root,
        executableDirs: [],
      },
    });
    try {
      poller.module.start();
      await vi.waitFor(() => expect(poller.module.health()).toBe("healthy"));
      await vi.waitFor(() =>
        expect(tick).toHaveBeenCalledWith({
          type: "tick",
          poll: true,
          prune: true,
        }),
      );
      if (inheritedNice === undefined)
        expect(getPriority(poller.pid()!)).toBe(Math.max(10, getPriority(0)));
      await expect(
        readFile(join(leftovers, "auth.json")),
      ).rejects.toMatchObject({
        code: "ENOENT",
      });
      await poller.quiesce(randomUUID());
    } finally {
      await poller.module.stop();
      await rm(root, { recursive: true, force: true });
    }
    expect(poller.pid()).toBeNull();
  },
);

it.each([false, true])(
  "contains a stalled poller and recovers (first reap fails: %s)",
  async (denyKill) => {
    const root = await mkdtemp(join(tmpdir(), "usage-cancel-"));
    const entry = join(root, "stalled.cjs");
    // The fake process stops responding after accepting its poll. No credentials
    // or real runtime is involved; the supervisor's group cleanup is real.
    await writeFile(
      entry,
      `process.on('message', f => {
    if (f.data.type === 'start') process.send({...f, kind:'reply', data:{type:'ready'}});
    if (f.data.type === 'poll') { process.send({version:1,kind:'event',data:{type:'tick',poll:true,prune:false}}); while(true) {} }
  });`,
    );
    const tick = vi.fn();
    const changed = vi.fn();
    const poller = loadUsage({
      entry,
      tick,
      changed,
      settings: {
        data: root,
        home: root,
        app: root,
        tempDir: root,
        executableDirs: [],
      },
    });
    try {
      poller.module.start();
      await vi.waitFor(() => expect(poller.module.health()).toBe("healthy"));
      const pid = poller.pid()!;
      const accountId = randomUUID();
      const abort = new AbortController();
      const work = poller
        .read({ accountId, bin: "/fixture/codex", env: {} }, abort.signal)
        .catch(() => undefined);
      await vi.waitFor(() => expect(tick).toHaveBeenCalled());
      const kill = process.kill.bind(process);
      let refuseSignals = denyKill;
      const spy = vi
        .spyOn(process, "kill")
        .mockImplementation((target, signal) => {
          if (refuseSignals && target === -pid && signal !== 0)
            throw Object.assign(new Error("Fixture signal failure"), {
              code: "EPERM",
            });
          return kill(target, signal);
        });
      try {
        abort.abort();
        if (denyKill) {
          await expect(poller.quiesce(accountId)).rejects.toThrow();
          expect(poller.module.health()).toBe("degraded");
          expect(changed).toHaveBeenCalledTimes(2);
          await expect(poller.quiesce(accountId)).rejects.toThrow();
          await expect(poller.quiesce(randomUUID())).resolves.toBeUndefined();
          refuseSignals = false;
        }
        await work;
        await vi.waitFor(() => expect(poller.module.health()).toBe("healthy"), {
          timeout: 2500,
        });
        expect(poller.pid()).not.toBe(pid);
        expect(() => process.kill(pid, 0)).toThrow();
        await expect(poller.quiesce(accountId)).resolves.toBeUndefined();
      } finally {
        spy.mockRestore();
      }
    } finally {
      await poller.module.stop();
      await rm(root, { recursive: true, force: true });
    }
  },
);

it("parses the app-server quota call in the poller and cancellation closes its CLI", async () => {
  const root = await mkdtemp(join(tmpdir(), "usage-cli-"));
  const cli = join(root, "cli.cjs");
  await writeFile(
    cli,
    `const rl = require('node:readline').createInterface({input:process.stdin});
    rl.on('line', line => {
      const m = JSON.parse(line);
      if (m.id === 1) console.log(JSON.stringify({id:1,result:{}}));
      if (m.id === 2) console.log(JSON.stringify({id:2,result:{rateLimits:{primary:{usedPercent:25,windowDurationMins:300,resetsAt:Math.floor(Date.now()/1000)+60},secondary:null}}}));
    });`,
  );
  try {
    const result = await readCodexUsage(
      process.execPath,
      { cwd: root, env: {} },
      () => ({ bin: process.execPath, args: [cli] }),
    );
    expect(result).toEqual([
      expect.objectContaining({
        window: "fiveHour",
        used: 0.25,
        rejected: false,
      }),
    ]);
    const abort = new AbortController();
    const stalled = readCodexUsage(
      process.execPath,
      { cwd: root, env: {}, signal: abort.signal },
      () => ({
        bin: process.execPath,
        args: ["-e", "setInterval(()=>{},1000)"],
      }),
    );
    await delay(50);
    abort.abort();
    await expect(stalled).rejects.toThrow();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("scopes targets to one account and prevents late credential preparation from spawning", async () => {
  const account = { id: randomUUID(), runtime: "codex" } as never;
  const read = vi.fn();
  let finish!: (env: NodeJS.ProcessEnv) => void;
  const environment = new Promise<NodeJS.ProcessEnv>((resolve) => {
    finish = resolve;
  });
  const reader = usageReader({
    provider: { chatEnvironment: () => environment } as never,
    poller: { read },
    allowed: () => true,
  });
  const abort = new AbortController();
  const work = reader(account, "/fixture/codex", abort.signal);
  abort.abort();
  await expect(work).rejects.toThrow();
  finish({ HOME: "/fake", CODEX_HOME: "/fake", SECRET_FIXTURE: "fake" });
  await environment;
  expect(read).not.toHaveBeenCalled();
  expect(() =>
    pollTarget.parse({
      accountId: randomUUID(),
      bin: "/fixture/codex",
      env: { SECRET_FIXTURE: "fake" },
    }),
  ).toThrow();
  expect(() =>
    pollReply.parse({
      type: "quota",
      result: [
        { window: "fiveHour", used: 9, at: 1, resets: null, rejected: false },
      ],
    }),
  ).toThrow();
});

const confined =
  process.env.AGENTOS_REQUIRE_SEATBELT === "1" || (await seatbeltAvailable());
it.skipIf(!confined)(
  "confines the actual poll CLI to its copied account home",
  async () => {
    const root = await realpath(
      await mkdtemp(join(tmpdir(), "usage-seatbelt-")),
    );
    const accountId = randomUUID();
    const otherId = randomUUID();
    const otherAccount = join(root, "data/runtime-accounts/codex", otherId);
    const account = join(root, "data/runtime-accounts/codex", accountId);
    const app = join(root, "app");
    const home = join(root, "home");
    // The host temp folder's parent is write-protected, so it must not contain
    // the data folder (as in production, where the OS temp dir is elsewhere).
    const tempRoot = await realpath(
      await mkdtemp(join(tmpdir(), "usage-seatbelt-temp-")),
    );
    const temp = join(tempRoot, "temp");
    const cli = join(root, "cli");
    const otherState = join(root, "data/runtime-turns/usage-poller", otherId);
    const pollState = join(root, "data/runtime-turns/usage-poller", accountId);
    for (const dir of [account, otherAccount, app, home, temp])
      await mkdir(dir, { recursive: true });
    const auth = (day: number) =>
      JSON.stringify({
        last_refresh: `2026-01-0${day}T00:00:00Z`,
        tokens: {
          access_token: "fixture-access",
          id_token: "fixture-id",
          refresh_token: `fixture-refresh-${day}`,
        },
      });
    await writeFile(join(account, "auth.json"), auth(1));
    await writeFile(join(otherAccount, "auth.json"), auth(1));
    await writeFile(join(root, "host-private"), "fake-private-fixture");
    // A shell fixture needs only system tools, just like the confined CLI's
    // system dependencies. It emits usable quota only if both denials hold.
    await writeFile(
      cli,
      `#!/bin/sh
used=25
/bin/sleep 600 </dev/null >/dev/null 2>&1 &
helper=$!
/bin/cat '${join(root, "host-private")}' >/dev/null 2>&1 && used=99
(echo corrupt >'${join(account, "auth.json")}') 2>/dev/null && used=99
/bin/cat "$CODEX_HOME/auth.json" | /usr/bin/grep -q fixture || used=99
printf '%s' '${auth(2)}' > "$CODEX_HOME/auth.json"
echo "$helper" > "$CODEX_HOME/helper.pid"
while IFS= read -r line; do
  case "$line" in
    *'"id":1'*) echo '{"id":1,"result":{}}' ;;
    *'"id":2'*) while [ ! -f "$CODEX_HOME/finish-poll" ]; do /bin/sleep 0.02; done; echo '{"id":2,"result":{"rateLimits":{"primary":{"usedPercent":'"$used"',"windowDurationMins":300,"resetsAt":${Math.floor(Date.now() / 1000) + 60}},"secondary":null}}}' ;;
  esac
done
`,
      { mode: 0o700 },
    );
    const poller = loadUsage({
      entry: resolve("out/usage/host.js"),
      tick: () => {},
      settings: {
        data: join(root, "data"),
        home,
        app,
        tempDir: temp,
        executableDirs: [],
      },
    });
    try {
      poller.module.start();
      await vi.waitFor(() => expect(poller.module.health()).toBe("healthy"));
      const worker = poller.pid()!;
      const firstAbort = new AbortController();
      const first = poller
        .read(
          {
            accountId,
            bin: cli,
            env: { HOME: account, CODEX_HOME: account, PATH: "/usr/bin:/bin" },
          },
          firstAbort.signal,
        )
        .catch((error: unknown) => error);
      const second = poller.read(
        {
          accountId: otherId,
          bin: cli,
          env: {
            HOME: otherAccount,
            CODEX_HOME: otherAccount,
            PATH: "/usr/bin:/bin",
          },
        },
        new AbortController().signal,
      );
      void second.catch(() => undefined);
      async function stateFor(path: string) {
        const [attempt] = await readdir(path);
        if (!attempt) throw new Error("Missing poll attempt");
        const state = join(path, attempt);
        const pid = Number(await readFile(join(state, "helper.pid"), "utf8"));
        expect(pid).toBeGreaterThan(1);
        return { state, pid };
      }
      const firstState = await vi.waitFor(() => stateFor(pollState));
      const secondState = await vi.waitFor(() => stateFor(otherState));
      firstAbort.abort();
      // The turn's launch gate waits on this same cancellation acknowledgement.
      await poller.quiesce(accountId);
      expect(await readFile(join(account, "auth.json"), "utf8")).toBe(auth(2));
      expect(await first).toBeInstanceOf(Error);
      await expect(readdir(pollState)).rejects.toMatchObject({
        code: "ENOENT",
      });
      expect((await groupMembers(worker)).map(({ pid }) => pid)).not.toContain(
        firstState.pid,
      );
      expect(poller.pid()).toBe(worker);
      expect(() => process.kill(secondState.pid, 0)).not.toThrow();
      await writeFile(join(secondState.state, "finish-poll"), "");
      expect(await second).toEqual([expect.objectContaining({ used: 0.25 })]);
      expect(await readFile(join(otherAccount, "auth.json"), "utf8")).toBe(
        auth(2),
      );
      await expect(readdir(otherState)).rejects.toMatchObject({
        code: "ENOENT",
      });
      expect((await groupMembers(worker)).map(({ pid }) => pid)).not.toContain(
        secondState.pid,
      );
      await poller.quiesce(otherId);
      expect(poller.pid()).toBe(worker);
    } finally {
      await poller.module.stop();
      await rm(root, { recursive: true, force: true });
      await rm(tempRoot, { recursive: true, force: true });
    }
  },
);

it.each(["sign-out", "remove", "recheck"] as const)(
  "drains the poll before Codex account %s",
  async (type) => {
    const root = await mkdtemp(join(tmpdir(), "usage-revoke-"));
    const id = randomUUID();
    const copied = join(root, "runtime-turns", "usage-poller", id);
    const sibling = join(root, "runtime-turns", "usage-poller", randomUUID());
    const poller = loadUsage({
      entry: "/unused",
      tick: () => {},
      settings: {
        data: root,
        home: root,
        app: root,
        tempDir: root,
        executableDirs: [],
      },
    });
    const accounts = [
      { id, runtime: "codex", status: "connected" },
    ] as Account[];
    const write = vi.fn(async () => true as const);
    const clear = vi.fn(async () => {});
    const check = vi.fn(async () => ({
      status: "connected" as const,
      identity: null,
      plan: null,
    }));
    const quiesce = vi.fn(async () => {});
    const runtimes = loadRuntimes(
      { list: async () => ({ accounts, defaults: {} }), write },
      {
        clear,
        check,
        signIn: vi.fn(),
        detect: async () => ({ path: "/fixture/codex", version: "1.0.0" }),
      },
      poller.revoke,
      quiesce,
    );
    try {
      for (const path of [copied, sibling]) {
        await mkdir(path, { recursive: true });
        await writeFile(join(path, "auth.json"), "{}");
      }
      await runtimes.action({ type, id });
      expect(quiesce).toHaveBeenCalledWith(id);
      if (type === "recheck") {
        expect(quiesce).toHaveBeenCalledBefore(check);
        expect(await readFile(join(copied, "auth.json"), "utf8")).toBe("{}");
      } else {
        expect(quiesce).toHaveBeenCalledBefore(clear);
        expect(clear).toHaveBeenCalledWith(accounts[0]);
        await expect(readdir(copied)).rejects.toMatchObject({ code: "ENOENT" });
      }
      expect(await readFile(join(sibling, "auth.json"), "utf8")).toBe("{}");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);
