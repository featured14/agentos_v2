import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { expect, it, vi } from "vitest";
import {
  detectRuntime,
  findNode,
  searchPaths,
} from "../src/main/runtime-checks";

const { spawn, signalGroup } = vi.hoisted(() => ({
  spawn: vi.fn(),
  signalGroup: vi.fn(),
}));
vi.mock("node:child_process", () => ({ spawn }));
vi.mock("../src/core/process-group", () => ({ signalGroup }));

it("kills the entire detached CLI process group on timeout, even if its wrapper exited", async () => {
  vi.useFakeTimers();
  try {
    const child = Object.assign(new EventEmitter(), {
      pid: 1234,
      stdout: new PassThrough(),
    });
    spawn.mockReturnValue(child);
    const path = "/test/bin/codex";
    const result = detectRuntime("codex", async () => path);
    await Promise.resolve();
    child.emit("exit", 0);
    // A descendant still has the stdout pipe, so close has not fired.
    await vi.advanceTimersByTimeAsync(3000);
    expect(await result).toMatchObject({ path, version: undefined });
    expect(spawn).toHaveBeenCalledWith(
      path,
      ["--version"],
      expect.objectContaining({
        detached: true,
        env: { PATH: searchPaths().join(":"), HOME: homedir() },
      }),
    );
    expect(signalGroup).toHaveBeenCalledWith(child.pid, "SIGKILL");
    expect(child.stdout.destroyed).toBe(true);
  } finally {
    vi.useRealTimers();
  }
});

it("reports an absent CLI without launching it", async () => {
  spawn.mockClear();
  expect(await detectRuntime("claude", async () => undefined)).toBeNull();
  expect(spawn).not.toHaveBeenCalled();
});

it("finds Node for the tool bridge on PATH, else the newest Node 22+ from a version manager", async () => {
  const home = await mkdtemp(join(tmpdir(), "agentos-node-"));
  try {
    const install = async (dir: string) => {
      await mkdir(dirname(join(home, dir)), { recursive: true });
      await writeFile(join(home, dir), "");
      await chmod(join(home, dir), 0o755);
      return join(home, dir);
    };
    const none = async () => undefined;
    expect(await findNode(home, none)).toBeUndefined();
    await install(".nvm/versions/node/v20.19.0/bin/node");
    await install(".nvm/versions/node/v22.9.0/bin/node");
    // Not executable: skipped.
    await mkdir(join(home, ".nvm/versions/node/v24.0.0/bin"), {
      recursive: true,
    });
    await writeFile(join(home, ".nvm/versions/node/v24.0.0/bin/node"), "");
    const newest = await install(
      ".local/share/fnm/node-versions/v22.12.0/installation/bin/node",
    );
    expect(await findNode(home, none)).toBe(newest);
    expect(await findNode(home, async () => "/usr/bin/node")).toBe(
      "/usr/bin/node",
    );
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});
