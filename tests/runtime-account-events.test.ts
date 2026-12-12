import { afterEach, expect, it, vi } from "vitest";
import { loadRuntimeAccounts } from "../src/main/runtime-account-events";
import type { Account, RuntimeAccountsChanged } from "../src/shared/runtimes";
import type { Checked, Login, RuntimeProvider } from "../src/runtimes/provider";

const checked: Checked = {
  status: "connected",
  identity: "fixture@example.test",
  plan: "Test",
  models: [],
};
function fixture(provider: Partial<RuntimeProvider> = {}) {
  const accounts = new Map<string, Account>();
  const runtime = loadRuntimeAccounts(
    {
      list: async () => ({ accounts: [...accounts.values()], defaults: {} }),
      write: vi.fn<Parameters<typeof loadRuntimeAccounts>[0]["write"]>(
        async (request) => {
          if (request.type === "runtime.save")
            accounts.set(request.account.id, request.account);
          if (request.type === "runtime.delete") accounts.delete(request.id);
          return true;
        },
      ),
    },
    {
      detect: async () => ({ path: "/fixture/cli", version: "1" }),
      check: async () => checked,
      signIn: async () => checked,
      clear: async () => {},
      ...provider,
    },
  );
  const events: RuntimeAccountsChanged[] = [];
  runtime.onChanged((event) => events.push(event));
  return { runtime, events };
}
afterEach(() => vi.useRealTimers());

it("pushes initial detection, sign-in phase changes and final account state without polling", async () => {
  vi.useFakeTimers();
  let login!: Login;
  let finish!: (value: Checked) => void;
  const f = fixture({
    signIn: (_profile, _bin, flow) => {
      login = flow;
      return new Promise((resolve) => {
        finish = resolve;
      });
    },
  });
  await f.runtime.checks[0]!.run();
  await vi.advanceTimersByTimeAsync(0);
  expect(f.events.at(-1)?.reasons).toContain("detection");
  await f.runtime.action({ type: "add", runtime: "claude", label: "Fixture" });
  await vi.advanceTimersByTimeAsync(0);
  expect((await f.runtime.state()).login?.phase).toBe("signing-in");
  login.waitForCode(async () => {});
  await vi.advanceTimersByTimeAsync(1);
  expect((await f.runtime.state()).login?.needsCode).toBe(true);
  expect(f.events.at(-1)?.reasons).toContain("login");
  login.verifying();
  await vi.advanceTimersByTimeAsync(1);
  expect((await f.runtime.state()).login?.phase).toBe("verifying");
  finish(checked);
  await vi.advanceTimersByTimeAsync(1);
  expect((await f.runtime.state()).login).toBeNull();
  expect((await f.runtime.state()).accounts[0]?.status).toBe("connected");
  expect(f.events.at(-1)?.reasons).toContain("accounts");
  await f.runtime.stop();
});

it("publishes checks, renames, defaults, removals and sign-in failures; deduplicates managed lease detections", async () => {
  vi.useFakeTimers();
  const f = fixture();
  await f.runtime.action({ type: "detect" });
  await f.runtime.action({ type: "add", runtime: "claude", label: "Fixture" });
  await vi.advanceTimersByTimeAsync(1);
  const account = (await f.runtime.state()).accounts[0]!;
  await f.runtime.action({ type: "rename", id: account.id, label: "Renamed" });
  await vi.advanceTimersByTimeAsync(1);
  expect((await f.runtime.state()).accounts[0]?.label).toBe("Renamed");
  expect(f.events.at(-1)?.reasons).toContain("accounts");
  await f.runtime.action({ type: "default", id: account.id });
  await f.runtime.action({ type: "recheck", id: account.id });
  await vi.advanceTimersByTimeAsync(1);
  expect(f.events.at(-1)?.reasons).toContain("probe");
  f.runtime.updateDetection("claude", { path: "/fixture/new", version: "2" });
  await vi.advanceTimersByTimeAsync(1);
  const count = f.events.length;
  for (let i = 0; i < 10; i++)
    f.runtime.updateDetection("claude", { path: "/fixture/new", version: "2" });
  await vi.advanceTimersByTimeAsync(1);
  expect(f.events).toHaveLength(count);
  await f.runtime.action({ type: "remove", id: account.id });
  await vi.advanceTimersByTimeAsync(1);
  expect((await f.runtime.state()).accounts).toEqual([]);
  await f.runtime.stop();
  const failed = fixture({
    signIn: async () => {
      throw new Error("fixture failure");
    },
  });
  await failed.runtime.action({ type: "detect" });
  await failed.runtime.action({
    type: "add",
    runtime: "codex",
    label: "Failing",
  });
  await vi.advanceTimersByTimeAsync(1);
  expect((await failed.runtime.state()).login?.phase).toBe("error");
  expect(failed.events.at(-1)?.reasons).toContain("accounts");
  await failed.runtime.stop();
});
