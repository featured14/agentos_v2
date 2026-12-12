import { build } from "esbuild";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { getPriority, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { loadManagedRuntimes } from "../src/runtimes/managed/module";
import { fixtureBinary } from "./fixtures/managed-runtime/releases";

let data: string;
let service: ReturnType<typeof loadManagedRuntimes> | undefined;
afterEach(async () => {
  await service?.stop();
  if (data) await rm(data, { force: true, recursive: true });
});

it("contains updater failure, retains verified leases across restart and resumes updates", async () => {
  data = await mkdtemp(join(tmpdir(), "managed-process-"));
  const entry = join(data, "host.cjs");
  await build({
    entryPoints: [resolve("tests/fixtures/managed-runtime/host.ts")],
    outfile: entry,
    bundle: true,
    platform: "node",
    format: "cjs",
    logLevel: "silent",
  });
  await writeFile(join(data, "latest"), "1.0.0");
  service = loadManagedRuntimes({ entry, data });
  service.start();
  await vi.waitFor(
    () =>
      expect(service!.status().claude).toMatchObject({
        current: { version: "1.0.0" },
        checking: false,
      }),
    { timeout: 5000 },
  );
  expect(getPriority(service.pid()!)).toBeGreaterThanOrEqual(10);
  const held = service.resolve("claude")!;
  for (const version of ["1.1.0", "1.2.0"]) {
    await writeFile(join(data, "latest"), version);
    service.action({ type: "check-updates", runtime: "claude" });
    await vi.waitFor(() =>
      expect(service!.status().claude.update?.phase).toBe("ready"),
    );
    service.action({ type: "apply-update", runtime: "claude" });
    await vi.waitFor(() =>
      expect(service!.status().claude.current?.version).toBe(version),
    );
  }
  const originalPid = service.pid()!;
  const detections: (string | undefined)[] = [];
  service.onChanged(() => {
    detections.push(service!.status().claude.current?.version);
  });
  process.kill(originalPid, "SIGKILL");
  await vi.waitFor(() =>
    expect(service!.status().claude.checkError).toContain(
      "updates unavailable",
    ),
  );
  const duringRestart = service.resolve("claude")!;
  expect(duringRestart.version).toBe("1.2.0");
  await vi.waitFor(() => expect(service!.pid()).not.toBe(originalPid));
  await vi.waitFor(
    () => {
      expect(service!.pid()).toBeTypeOf("number");
      expect(service!.status().claude).toMatchObject({
        current: { version: "1.2.0" },
        checking: false,
      });
      expect(service!.status().claude.checkError).toBeUndefined();
    },
    { timeout: 5000 },
  );
  expect(detections).toEqual(detections.map(() => "1.2.0"));
  expect(await readFile(held.path)).toEqual(Buffer.from(fixtureBinary));
  expect(service.status().claude.activeTurns).toBe(2);
  held.release();
  held.release();
  expect(service.status().claude.activeTurns).toBe(1);
  duringRestart.release();
  const pinned = service.resolve("claude")!;
  await chmod(pinned.path, 0o700);
  await writeFile(pinned.path, "damaged while leased");
  service.action({ type: "check-updates", runtime: "claude" });
  await vi.waitFor(() =>
    expect(service!.status().claude).toMatchObject({
      current: { version: "1.1.0" },
      checking: false,
    }),
  );
  expect(await readFile(pinned.path, "utf8")).toBe("damaged while leased");
  pinned.release();
  await vi.waitFor(
    () =>
      expect(service!.status().claude).toMatchObject({
        current: { version: "1.2.0" },
        checking: false,
      }),
    { timeout: 5000 },
  );
  expect(await readFile(pinned.path)).toEqual(Buffer.from(fixtureBinary));
}, 15_000);

it.skipIf(process.platform !== "darwin")(
  "runs the production updater server, network bridge and startup detection with isolated releases",
  async () => {
    data = await mkdtemp(join(tmpdir(), "managed-production-server-"));
    const entry = join(data, "host.cjs");
    await build({
      entryPoints: [resolve("tests/fixtures/managed-runtime/e2e-host.ts")],
      outfile: entry,
      bundle: true,
      platform: "node",
      format: "cjs",
      logLevel: "silent",
    });
    let latest = "1.0.0";
    let tamper = false;
    let block = false;
    const signals: AbortSignal[] = [];
    service = loadManagedRuntimes({
      entry,
      data,
      fetch: async (url, init) => {
        if (block)
          return new Promise((_resolve, reject) => {
            const signal = init.signal!;
            signals.push(signal);
            signal.addEventListener("abort", () => reject(signal.reason), {
              once: true,
            });
          });
        if (url.endsWith("/stable")) return new Response(latest);
        return new Response(
          tamper
            ? Uint8Array.of(1, 2, 3, 4, 5)
            : url.includes("/claude/")
              ? fixtureBinary
              : await readFile(join(data, "fixture-codex.tar.gz")),
        );
      },
    });
    service.start();
    await vi.waitFor(
      () => {
        for (const id of ["claude", "codex"] as const)
          expect(service!.status()[id]).toMatchObject({
            current: { version: "1.0.0" },
            checking: false,
          });
      },
      { timeout: 5000 },
    );
    expect((await service.detect("codex"))?.path).toMatch(/\/bin\/codex$/);
    latest = "1.1.0";
    tamper = true;
    service.action({ type: "check-updates", runtime: "claude" });
    await vi.waitFor(() =>
      expect(service!.status().claude.update?.phase).toBe("failed"),
    );
    expect((await service.detect("claude"))?.version).toBe("1.0.0");
    tamper = false;
    service.action({ type: "check-updates", runtime: "claude" });
    await vi.waitFor(() =>
      expect(service!.status().claude.update?.phase).toBe("ready"),
    );
    service.action({ type: "apply-update", runtime: "claude" });
    await vi.waitFor(() =>
      expect(service!.status().claude.current?.version).toBe("1.1.0"),
    );
    const held = service.resolve("claude")!;
    block = true;
    service.action({ type: "check-updates", runtime: "claude" });
    await vi.waitFor(() => expect(signals).toHaveLength(1));
    const oldPid = service.pid()!;
    process.kill(oldPid, "SIGKILL");
    await vi.waitFor(() => expect(signals[0]!.aborted).toBe(true));
    expect((await service.detect("claude"))?.version).toBe("1.1.0");
    block = false;
    await vi.waitFor(
      () => {
        expect(service!.pid()).not.toBe(oldPid);
        expect(service!.status().claude).toMatchObject({
          current: { version: "1.1.0" },
          checking: false,
        });
        expect(service!.status().claude.checkError).toBeUndefined();
      },
      { timeout: 5000 },
    );
    expect(await readFile(held.path)).toEqual(Buffer.from(fixtureBinary));
    held.release();
  },
  15_000,
);
