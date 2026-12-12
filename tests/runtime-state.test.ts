import { afterEach, expect, it, vi } from "vitest";
import { runtimeStateSource } from "../src/renderer/runtime-state";
import type {
  RuntimeAccountsChanged,
  RuntimeState,
} from "../src/shared/runtimes";

const idle: RuntimeState = {
  accounts: [],
  defaults: {},
  detection: { claude: null, codex: null },
  login: null,
  checking: [],
};
afterEach(() => vi.useRealTimers());

it("uses events while idle, polls only an active sign-in and stops on error, completion or unmount", async () => {
  vi.useFakeTimers();
  let changed!: (event: RuntimeAccountsChanged) => void;
  const off = vi.fn();
  const runtimes = vi.fn(async () => idle);
  const source = runtimeStateSource({
    runtimes,
    onRuntimesChanged: (listener) => {
      changed = listener;
      return off;
    },
  });
  const listener = vi.fn();
  source.subscribe(listener);
  const stop = source.connect();
  await vi.advanceTimersByTimeAsync(0);
  expect(runtimes).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(10_000);
  expect(runtimes).toHaveBeenCalledTimes(1);
  runtimes.mockResolvedValue({
    ...idle,
    login: { runtime: "claude", phase: "signing-in" },
  });
  changed({ reasons: ["login"] });
  await vi.advanceTimersByTimeAsync(0);
  expect(source.get()?.login?.phase).toBe("signing-in");
  await vi.advanceTimersByTimeAsync(2500);
  expect(runtimes).toHaveBeenCalledTimes(3);
  // Repeated identical fallback snapshots must not re-render the shell.
  expect(listener).toHaveBeenCalledTimes(2);
  runtimes.mockResolvedValue({
    ...idle,
    login: { runtime: "claude", phase: "error", error: "Try again" },
  });
  changed({ reasons: ["login"] });
  await vi.advanceTimersByTimeAsync(0);
  await vi.advanceTimersByTimeAsync(10_000);
  expect(runtimes).toHaveBeenCalledTimes(4);
  runtimes.mockResolvedValue(idle);
  changed({ reasons: ["accounts"] });
  await vi.advanceTimersByTimeAsync(0);
  expect(source.get()?.login).toBeNull();
  stop();
  expect(off).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(10_000);
  expect(runtimes).toHaveBeenCalledTimes(5);
});

it("coalesces overlapping invalidations and discards a pending read after unmount", async () => {
  vi.useFakeTimers();
  let changed!: (event: RuntimeAccountsChanged) => void;
  let resolve!: (value: RuntimeState) => void;
  const runtimes = vi.fn(
    () =>
      new Promise<RuntimeState>((done) => {
        resolve = done;
      }),
  );
  const source = runtimeStateSource({
    runtimes,
    onRuntimesChanged: (listener) => {
      changed = listener;
      return () => {};
    },
  });
  const stop = source.connect();
  changed({ reasons: ["accounts"] });
  changed({ reasons: ["detection"] });
  expect(runtimes).toHaveBeenCalledTimes(1);
  resolve(idle);
  await vi.advanceTimersByTimeAsync(0);
  expect(runtimes).toHaveBeenCalledTimes(2);
  const previous = source.get();
  stop();
  resolve({ ...idle, checking: ["account"] });
  await vi.advanceTimersByTimeAsync(0);
  expect(source.get()).toBe(previous);
});
