import { randomUUID } from "node:crypto";
import {
  mkdir,
  mkdtemp,
  readdir,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, it, vi } from "vitest";
import { seatbeltAvailable } from "../src/core/seatbelt";
import type { Account, RuntimeState } from "../src/shared/runtimes";
import type { Quota } from "../src/shared/usage";
import { loadUsage } from "../src/usage/module";
import { usageService } from "../src/usage/service";

const confined =
  process.env.AGENTOS_REQUIRE_SEATBELT === "1" || (await seatbeltAvailable());

// The real poller child and the real sandbox launcher with a fixture CLI: a
// killed poller is reported as an outage next to the saved readings, never
// delays a Codex turn, restarts, and no credential copy outlives a poll.
it.skipIf(!confined)(
  "reports a killed poller, keeps saved readings, never delays a turn and leaves no credential copies",
  async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), "usage-outage-")));
    const tempRoot = await realpath(
      await mkdtemp(join(tmpdir(), "usage-outage-temp-")),
    );
    const id = randomUUID();
    const data = join(root, "data");
    const account = join(data, "runtime-accounts/codex", id);
    const copies = join(data, "runtime-turns/usage-poller");
    for (const dir of [account, join(root, "app"), join(root, "home")])
      await mkdir(dir, { recursive: true });
    await writeFile(join(account, "auth.json"), '{"fake":"fixture"}');
    const cli = join(root, "cli");
    await writeFile(
      cli,
      `#!/bin/sh
while IFS= read -r line; do
  case "$line" in
    *'"id":1'*) echo '{"id":1,"result":{}}' ;;
    *'"id":2'*) echo '{"id":2,"result":{"rateLimits":{"primary":{"usedPercent":40,"windowDurationMins":300,"resetsAt":'$(( $(date +%s) + 600 ))'},"secondary":null}}}' ;;
  esac
done
`,
      { mode: 0o700 },
    );
    const saved: Quota[] = [];
    const accounts = [
      { id, runtime: "codex", status: "connected", label: "Fixture" },
    ] as Account[];
    const state = async () =>
      ({
        accounts,
        checking: [],
        detection: { codex: { path: cli, version: "1" } },
        defaults: {},
        login: null,
      }) as unknown as RuntimeState;
    const poller = loadUsage({
      entry: resolve("out/usage/host.js"),
      tick: () => {},
      settings: {
        data,
        home: join(root, "home"),
        app: join(root, "app"),
        tempDir: join(tempRoot, "temp"),
        executableDirs: [],
      },
    });
    await mkdir(join(tempRoot, "temp"), { recursive: true });
    const service = usageService(
      {} as never,
      {
        observeUsage: async ({ readings }: { readings: Quota[] }) => {
          saved.splice(0, saved.length, ...readings);
        },
        usageHistory: async () => ({
          readings: saved.map((reading) => ({ ...reading, account: id })),
          totals: [],
          days: [],
        }),
      } as never,
      state,
      {
        read: (_account, bin, signal) =>
          poller.read(
            {
              accountId: id,
              bin,
              env: {
                HOME: account,
                CODEX_HOME: account,
                PATH: "/usr/bin:/bin",
              },
            },
            signal,
          ),
        quiesce: poller.quiesce,
        revoke: poller.revoke,
        pollerDegraded: () => poller.module.health() === "degraded",
      },
    );
    try {
      poller.module.start();
      await vi.waitFor(() => expect(poller.module.health()).toBe("healthy"));
      await service.tick();
      await vi.waitFor(() => expect(saved).toHaveLength(1));
      expect(saved[0]).toMatchObject({ used: 0.4 });
      // No auth.json copy remains after the poll.
      await vi.waitFor(async () => {
        const left = await readdir(join(copies, id)).catch(() => []);
        expect(left).toEqual([]);
      });
      const healthy = await service.read();
      expect(healthy.pollerDegraded).toBeUndefined();
      expect(healthy.readings).toHaveLength(1);

      // Kill the poller hard.
      const pid = poller.pid()!;
      const started = Date.now();
      process.kill(pid, "SIGKILL");
      await vi.waitFor(() => expect(poller.module.health()).toBe("degraded"));
      const outage = await service.read();
      expect(outage.pollerDegraded).toBe(true);
      expect(outage.readings).toHaveLength(1);
      // A Codex turn starting during the outage does not wait for the poller.
      const turn = Date.now();
      await service.beforeCodexTurn("agent", id, () => true);
      expect(Date.now() - turn).toBeLessThan(1500);
      // The supervisor brings it back and reading resumes.
      await vi.waitFor(() => expect(poller.module.health()).toBe("healthy"), {
        timeout: 15_000,
      });
      expect(poller.pid()).not.toBe(pid);
      expect(Date.now() - started).toBeLessThan(15_000);
      expect((await service.read()).pollerDegraded).toBeUndefined();

      // Removing the account leaves nothing of it behind.
      await mkdir(join(copies, id, "leftover"), { recursive: true });
      await writeFile(join(copies, id, "leftover", "auth.json"), "{}");
      await service.revokeAccount(id);
      await expect(readdir(join(copies, id))).rejects.toMatchObject({
        code: "ENOENT",
      });
      expect((await service.read()).attempts[id]).toBeUndefined();
    } finally {
      await poller.module.stop();
      await rm(root, { recursive: true, force: true });
      await rm(tempRoot, { recursive: true, force: true });
    }
  },
  60_000,
);
