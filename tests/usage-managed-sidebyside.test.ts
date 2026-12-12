import { build } from "esbuild";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, it, vi } from "vitest";
import { loadManagedRuntimes } from "../src/runtimes/managed/module";
import { loadUsage } from "../src/usage/module";

// Both supervised children run together in their own processes; killing one
// leaves the other running, and revoking a Codex account clears its copies.
it("runs the Usage poller and the managed-runtimes child side by side", async () => {
  const root = await mkdtemp(join(tmpdir(), "usage-managed-"));
  const entry = join(root, "managed.cjs");
  await build({
    entryPoints: [resolve("tests/fixtures/managed-runtime/host.ts")],
    outfile: entry,
    bundle: true,
    platform: "node",
    format: "cjs",
    logLevel: "silent",
  });
  await writeFile(join(root, "latest"), "1.0.0");
  const managed = loadManagedRuntimes({ entry, data: root });
  const poller = loadUsage({
    entry: resolve("out/usage/host.js"),
    tick: () => {},
    settings: {
      data: root,
      home: root,
      app: root,
      tempDir: root,
      executableDirs: [],
    },
  });
  const id = randomUUID();
  const other = randomUUID();
  const copies = join(root, "runtime-turns", "usage-poller");
  try {
    managed.start();
    poller.module.start();
    await vi.waitFor(() => expect(poller.module.health()).toBe("healthy"));
    await vi.waitFor(() =>
      expect(managed.status().claude).toMatchObject({ checking: false }),
    );
    const [mp, up] = [managed.pid(), poller.pid()];
    expect(mp).toBeTruthy();
    expect(up).toBeTruthy();
    expect(mp).not.toBe(up);
    expect(mp).not.toBe(process.pid);
    expect(() => process.kill(mp!, 0)).not.toThrow();
    expect(() => process.kill(up!, 0)).not.toThrow();

    // Killing the poller does not touch the managed child, and vice versa.
    process.kill(up!, "SIGKILL");
    await vi.waitFor(() => expect(poller.module.health()).toBe("degraded"));
    expect(managed.pid()).toBe(mp);
    expect(() => process.kill(mp!, 0)).not.toThrow();
    const restarted = await vi.waitFor(
      () => {
        expect(poller.module.health()).toBe("healthy");
        const pid = poller.pid();
        expect(pid).not.toBeNull();
        expect(pid).not.toBe(up);
        return pid;
      },
      { timeout: 15_000 },
    );
    process.kill(mp!, "SIGKILL");
    await vi.waitFor(() =>
      expect(managed.status().claude.checkError).toBeTruthy(),
    );
    expect(poller.pid()).toBe(restarted);
    expect(poller.module.health()).toBe("healthy");
    await vi.waitFor(
      () => {
        const pid = managed.pid();
        expect(pid).not.toBeNull();
        expect(pid).not.toBe(mp);
      },
      { timeout: 15_000 },
    );

    // Removing one account clears only its copies.
    for (const account of [id, other]) {
      await mkdir(join(copies, account, "attempt"), { recursive: true });
      await writeFile(join(copies, account, "attempt", "auth.json"), "{}");
    }
    await poller.revoke(id);
    await expect(readdir(join(copies, id))).rejects.toMatchObject({
      code: "ENOENT",
    });
    expect(await readdir(join(copies, other))).toEqual(["attempt"]);
  } finally {
    await poller.module.stop();
    await managed.stop();
    await rm(root, { recursive: true, force: true });
  }
}, 60_000);
