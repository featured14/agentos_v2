import { randomUUID } from "node:crypto";
import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { getPriority, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { expect, it, vi } from "vitest";
import { seatbeltAvailable } from "../src/core/seatbelt";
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
      await poller.quiesce(randomUUID());
    } finally {
      await poller.module.stop();
      await rm(root, { recursive: true, force: true });
    }
    expect(poller.pid()).toBeNull();
  },
);

it("reaps a stalled poller before releasing the account reservation", async () => {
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
    const pid = poller.pid()!;
    const abort = new AbortController();
    const work = poller
      .read(
        { accountId: randomUUID(), bin: "/fixture/codex", env: {} },
        abort.signal,
      )
      .catch(() => undefined);
    await vi.waitFor(() => expect(tick).toHaveBeenCalled());
    const start = performance.now();
    abort.abort();
    await work;
    expect(performance.now() - start).toBeLessThan(2500);
    expect(() => process.kill(pid, 0)).toThrow();
  } finally {
    await poller.module.stop();
    await rm(root, { recursive: true, force: true });
  }
});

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
    const account = join(root, "data/runtime-accounts/codex", accountId);
    const app = join(root, "app");
    const home = join(root, "home");
    const temp = join(root, "temp");
    const cli = join(root, "cli");
    for (const dir of [account, app, home, temp])
      await mkdir(dir, { recursive: true });
    await writeFile(join(account, "auth.json"), '{"fake":"fixture"}');
    await writeFile(join(root, "host-private"), "fake-private-fixture");
    // A shell fixture needs only system tools, just like the confined CLI's
    // system dependencies. It emits usable quota only if both denials hold.
    await writeFile(
      cli,
      `#!/bin/sh
used=25
/bin/cat '${join(root, "host-private")}' >/dev/null 2>&1 && used=99
(echo corrupt >'${join(account, "auth.json")}') 2>/dev/null && used=99
/bin/cat "$CODEX_HOME/auth.json" | /usr/bin/grep -q fixture || used=99
while IFS= read -r line; do
  case "$line" in
    *'"id":1'*) echo '{"id":1,"result":{}}' ;;
    *'"id":2'*) echo '{"id":2,"result":{"rateLimits":{"primary":{"usedPercent":'"$used"',"windowDurationMins":300,"resetsAt":${Math.floor(Date.now() / 1000) + 60}},"secondary":null}}}' ;;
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
      const result = await poller.read(
        {
          accountId,
          bin: cli,
          env: { HOME: account, CODEX_HOME: account, PATH: "/usr/bin:/bin" },
        },
        new AbortController().signal,
      );
      expect(result).toEqual([expect.objectContaining({ used: 0.25 })]);
    } finally {
      await poller.module.stop();
      await rm(root, { recursive: true, force: true });
    }
  },
);

it("reaps helpers that survived a completed quota reply before the next turn", async () => {
  const root = await mkdtemp(join(tmpdir(), "usage-helper-"));
  const entry = join(root, "helper.cjs");
  const pidFile = join(root, "helper.pid");
  await writeFile(
    entry,
    `process.on('message', f => {
    if(f.kind !== 'request') return;
    const reply = data => process.send({...f, kind:'reply', data});
    if(f.data.type === 'start') reply({type:'ready'});
    if(f.data.type === 'visible' || f.data.type === 'cancel') reply({type:'ok'});
    if(f.data.type === 'poll') {
      const child = require('node:child_process').spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore'});
      require('node:fs').writeFileSync(${JSON.stringify(pidFile)},String(child.pid));
      reply({type:'quota', result:[]});
    }
  });`,
  );
  const poller = loadUsage({
    entry,
    tick: () => {},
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
    const accountId = randomUUID();
    await poller.read(
      { accountId, bin: "/fixture/codex", env: {} },
      new AbortController().signal,
    );
    const helper = Number(await readFile(pidFile, "utf8"));
    expect(() => process.kill(helper, 0)).not.toThrow();
    await poller.quiesce(accountId);
    await vi.waitFor(() => expect(() => process.kill(helper, 0)).toThrow());
  } finally {
    await poller.module.stop();
    await rm(root, { recursive: true, force: true });
  }
});
