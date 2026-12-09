import { homedir } from "node:os";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { expect, it, vi } from "vitest";
import { detectRuntime, searchPaths } from "../src/main/runtime-checks";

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
