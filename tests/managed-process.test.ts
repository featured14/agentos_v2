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
